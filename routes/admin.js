const express = require('express');
const router = express.Router();
const path = require('path');
const fs   = require('fs');
const db = require('../app');
const multer = require('multer');
const isAdmin = require('../middlewares/isAdmin');
const settings = require('../config/settings');
const activeUsers    = require('../utils/activeUsers');
const threatDetector = require('../utils/threatDetector');
const banList        = require('../utils/banList');
const whiteList      = require('../utils/whiteList');
const panicMode      = require('../utils/panicMode');
const errorLog       = require('../utils/errorLog');
const visitLog       = require('../utils/visitLog');
const auditLog       = require('../utils/auditLog');
const scanFeed       = require('../utils/scanFeed');
const scanStats      = require('../utils/scanStats');
const systemHealth   = require('../utils/systemHealth');
const authLog        = require('../utils/authLog');
const sendEmail      = require('../utils/sendEmail');
const editions       = require('../utils/editions');
const sessionRoles   = require('../utils/sessionRoles');
const { sendCsv }    = require('../utils/csvSafe');
const { PAYANT, NET } = require('../utils/ventes');
const { local, localTz } = require('../utils/heureLocale');
const Users          = require('../models/Users');
const recentAuth     = require('../middlewares/recentAuth');
const twoFactor      = require('../utils/twoFactor');
const userSessions   = require('../utils/userSessions');
const authEmails     = require('../utils/authEmails');
const { sendRefundEmails } = require('../utils/refundEmail');
const pluriel        = require('../utils/pluriel');

const sharp = require('sharp');

const uploadTmp = multer({
    dest: path.join(require('os').tmpdir(), 'gf-autre'),
    limits: { fileSize: 5 * 1024 * 1024, files: 2 }
});

const UPLOAD_ERRORS = {
    LIMIT_FILE_SIZE: 'Image trop lourde : 5 Mo maximum.',
    LIMIT_FILE_COUNT: 'Deux images au maximum : fond et logo.',
    LIMIT_UNEXPECTED_FILE: 'Deux images au maximum : fond et logo.'
};

// Les erreurs de multer partiraient vers le gestionnaire HTML : le formulaire attend { error }
const uploadAutre = (req, res, next) => uploadTmp.fields([{ name: 'bgImage', maxCount: 1 }, { name: 'logoImage', maxCount: 1 }])(req, res, err => {
    if (!err) return next();
    res.json({ error: UPLOAD_ERRORS[err.code] || 'Envoi des images impossible.' });
});

// Le type annoncé par le navigateur ne prouve rien : sharp lit le contenu
const isImageFile = async file => {
    try {
        const { format } = await sharp(file.path).metadata();
        return ['png', 'jpeg', 'webp'].includes(format);
    } catch (_) {
        return false;
    }
};

const PAGE_SIZE = 50;

const parsePage = value => Math.max(1, parseInt(value, 10) || 1);
const likePattern = term => '%' + String(term).replace(/[\\%_]/g, '\\$&') + '%';
const pageMeta = (total, page) => ({ total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) });

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);

const currentEditionOnly = require('../middlewares/currentEditionOnly');

// currentEditionOnly vérifie l'édition sélectionnée ; l'identifiant reçu peut viser une archive
const EDITION_OF = {
    billet: { sql: 'SELECT edition_id FROM billets WHERE id = $1', absent: 'Type de billet introuvable.' },
    promo: { sql: 'SELECT edition_id FROM promo_codes WHERE id = $1', absent: 'Code promo introuvable.' },
    billetEmis: {
        sql: 'SELECT b.edition_id FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE be.id = $1',
        absent: 'Billet introuvable.'
    }
};

async function guardCurrent(req, res, kind, rawId) {
    const id = Number(rawId);
    const row = Number.isInteger(id) ? (await db.query(EDITION_OF[kind].sql, [id])).rows[0] : null;
    if (!row) {
        currentEditionOnly.refuse(req, res, 404, EDITION_OF[kind].absent);
        return false;
    }
    if (row.edition_id !== editions.current().id) {
        currentEditionOnly.refuse(req, res, 409, 'Cet élément appartient à une édition archivée : il est en lecture seule.');
        return false;
    }
    return true;
}

// Une ligne par jour, y compris les jours sans vente : l'axe du graphique reste à l'échelle du temps.
// Sans `days`, la série couvre toute l'édition (fenêtre glissante vide une fois le festival passé).
const addDays = (iso, n) => {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const diffDays = (a, b) => Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 864e5);
const eventDay = edition => {
    if (!edition.date_event) return null;
    const d = new Date(edition.date_event);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Une seule requête pour l'édition et sa précédente : une Map jour → ventes par édition
async function dailySales(editionIds) {
    const { rows } = await db.query(`
        SELECT b.edition_id, ${local('be.created_at')}::date::text AS jour,
               COUNT(*) FILTER (WHERE be.rembourse_at IS NULL)::int AS billets,
               COUNT(DISTINCT be.stripe_session_id) FILTER (WHERE be.rembourse_at IS NULL)::int AS commandes,
               SUM(${NET})::float AS revenus
        FROM billets_emis be JOIN billets b ON b.id = be.billet_id
        WHERE b.edition_id = ANY($1::int[]) AND ${PAYANT}
        GROUP BY 1, 2 ORDER BY 1, 2
    `, [editionIds]);
    const parEdition = new Map(editionIds.map(id => [id, new Map()]));
    rows.forEach(({ edition_id, ...r }) => parEdition.get(edition_id).set(r.jour, r));
    return parEdition;
}

const seriesFor = (ventes, jours, fin) => {
    const pick = key => jours.map(j => (fin && j > fin ? null : (ventes.get(j) ? ventes.get(j)[key] : 0)));
    return { billets: pick('billets'), commandes: pick('commandes'), revenus: pick('revenus') };
};
const totalsFor = (ventes, from, to) => {
    const totals = { billets: 0, commandes: 0, revenus: 0 };
    for (const [jour, v] of ventes) {
        if (jour < from || jour > to) continue;
        totals.billets += v.billets;
        totals.commandes += v.commandes;
        totals.revenus += v.revenus;
    }
    return totals;
};
const dayRange = (from, to) => {
    const jours = [];
    for (let d = from; d <= to; d = addDays(d, 1)) jours.push(d);
    return jours;
};

// Ventes payantes d'une édition, alignées sur l'édition précédente par nombre de jours avant le festival
async function salesDashboard(days, edition) {
    const event = eventDay(edition);
    const precedente = event
        ? editions.list().filter(e => e.annee < edition.annee && e.date_event).sort((a, b) => b.annee - a.annee)[0]
        : null;
    const [{ rows: [{ today }] }, parEdition] = await Promise.all([
        db.query(`SELECT ${localTz('NOW()')}::date::text AS today`),
        dailySales(precedente ? [edition.id, precedente.id] : [edition.id])
    ]);
    const ventes = parEdition.get(edition.id);
    const venteJours = [...ventes.keys()];
    const avantFestival = edition.courante && (!event || today <= event);
    const fin = avantFestival ? today : (venteJours[venteJours.length - 1] || event || today);

    const ventesPrecedentes = precedente ? parEdition.get(precedente.id) : new Map();
    const decalage = precedente ? diffDays(eventDay(precedente), event) : 0;
    const alignes = [...ventesPrecedentes.keys()].map(j => addDays(j, -decalage));

    let debut, finFenetre = fin;
    if (days) {
        debut = addDays(fin, -(days - 1));
    } else {
        debut = [venteJours[0], alignes[0]].filter(Boolean).sort()[0];
        // Tant que le festival n'a pas eu lieu, la courbe de l'an dernier montre la suite des ventes
        if (avantFestival && alignes.length) {
            const dernier = alignes[alignes.length - 1];
            finFenetre = dernier > fin ? (event && dernier > event ? event : dernier) : fin;
        }
    }
    const jours = debut ? dayRange(debut, finFenetre) : [];

    return {
        jours,
        dateEvent: event,
        annee: edition.annee,
        current: seriesFor(ventes, jours, fin),
        compare: alignes.length ? {
            annee: precedente.annee,
            ...seriesFor(ventesPrecedentes, jours.map(j => addDays(j, decalage)))
        } : null,
        precedent: days ? totalsFor(ventes, addDays(debut, -days), addDays(debut, -1)) : null,
        periode: days || null,
        sept: {
            billets: totalsFor(ventes, addDays(fin, -6), fin).billets,
            precedent: totalsFor(ventes, addDays(fin, -13), addDays(fin, -7)).billets
        }
    };
}

const EMPTY_SALES = { jours: [], dateEvent: null, annee: null, current: { billets: [], commandes: [], revenus: [] }, compare: null, precedent: null, periode: null, sept: { billets: 0, precedent: 0 }, parType: [] };

const editionRows = () => editions.list().map(e => ({
    ...e,
    date_fmt: e.date_event ? new Date(e.date_event).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' }) : null,
    date_input: e.date_event ? new Date(e.date_event.getTime() - e.date_event.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : ''
}));

const parTypeQuery = editionId => db.query(
    `SELECT b.nom, b.stock,
            COUNT(be.id) FILTER (WHERE be.rembourse_at IS NULL)::int AS emis,
            COALESCE(SUM(${NET}) FILTER (WHERE ${PAYANT}), 0)::float AS revenus
     FROM billets b LEFT JOIN billets_emis be ON be.billet_id = b.id
     WHERE b.edition_id = $1
     GROUP BY b.id
     HAVING b.actif OR COUNT(be.id) FILTER (WHERE be.rembourse_at IS NULL) > 0
     ORDER BY emis DESC, b.ordre ASC`,
    [editionId]
);

// Zones [data-live-region] de admin.hbs et données dont chacune a besoin. live-form.js envoie
// X-Live-Regions : la page n'est alors calculée que pour ces zones, les autres restent vides
// puisque le client les ignore. Une zone absente de cette table relance le calcul complet.
const LIVE_REGION_DATA = {
    'stats': ['stats'],
    'types-table': ['types'],
    'gratuit-options': ['types'],
    'billet-filter': ['types'],
    'promo-types': ['types'],
    'promos-table': ['promos'],
    'site-state': ['settings'],
    'gratuit-sponsors': ['sponsors'],
    'gratuit-artistes': ['artistes'],
    'downloads': [],
    'none': []
};
const liveDataNeeds = req => {
    const header = req.get('X-Live-Regions');
    if (!header || req.get('X-Requested-With') !== 'gfApi') return null;
    const regions = header.split(',').map(s => s.trim()).filter(Boolean);
    if (!regions.length || regions.some(r => !Object.prototype.hasOwnProperty.call(LIVE_REGION_DATA, r))) return null;
    return new Set(regions.flatMap(r => LIVE_REGION_DATA[r]));
};
const emptyRows = { rows: [] };

router.get('/', isAdmin, async (req, res) => {
    const edition = editions.selected(req);
    const live = liveDataNeeds(req);
    const need = key => !live || live.has(key);
    try {
        // Billets et comptes sont paginés via /admin/api/* : cette page ne porte que des agrégats
        const [
            statsResult, usersResult, sales, billetsTypesResult,
            sponsorsListResult, artistesListResult, promosResult,
            restrictedMode, billetsBannerFrRaw, billetsBannerEnRaw, galleryYears
        ] = await Promise.all([
            !need('stats') ? { rows: [{ total: 0, utilises: 0, emails_echec: 0 }] } : db.query(
                `SELECT COUNT(*) FILTER (WHERE be.rembourse_at IS NULL) AS total,
                        COUNT(*) FILTER (WHERE be.rembourse_at IS NULL AND be.utilise) AS utilises,
                        COUNT(*) FILTER (WHERE be.email_envoye = false AND be.rembourse_at IS NULL) AS emails_echec
                 FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE b.edition_id = $1`,
                [edition.id]
            ),
            need('stats') ? db.query(`SELECT COUNT(*) AS total FROM users`) : { rows: [{ total: 0 }] },
            live ? EMPTY_SALES : salesDashboard(null, edition),
            // Même jointure que parTypeQuery : la répartition par type du tableau de bord en est déduite
            !need('types') ? emptyRows : db.query(`
                SELECT b.id, b.nom, b.prix, b.description, b.actif, b.photo_gallery, b.type, b.stock, b.ordre,
                       TO_CHAR(b.vente_debut, 'YYYY-MM-DD"T"HH24:MI') AS vente_debut_input,
                       TO_CHAR(b.vente_fin, 'YYYY-MM-DD"T"HH24:MI') AS vente_fin_input,
                       TO_CHAR(b.vente_debut, 'DD/MM/YY HH24:MI') AS vente_debut_fmt,
                       TO_CHAR(b.vente_fin, 'DD/MM/YY HH24:MI') AS vente_fin_fmt,
                       COUNT(be.id) FILTER (WHERE be.rembourse_at IS NULL)::int AS vendus,
                       COALESCE(SUM(${NET}) FILTER (WHERE ${PAYANT}), 0)::float AS revenus
                FROM billets b LEFT JOIN billets_emis be ON be.billet_id = b.id
                WHERE b.edition_id = $1
                GROUP BY b.id ORDER BY b.ordre ASC, b.id ASC
            `, [edition.id]),
            !need('sponsors') ? emptyRows : db.query(`SELECT id, name FROM sponsors WHERE active = true ORDER BY sort_order ASC, id ASC`),
            !need('artistes') ? emptyRows : db.query(`SELECT id, nom FROM artistes WHERE edition_id = $1 ORDER BY heure_passage ASC NULLS LAST, nom ASC`, [edition.id]),
            !need('promos') ? emptyRows : db.query(`
                SELECT p.id, p.code, p.discount_type, p.max_uses, p.uses_count, p.actif, p.billet_ids,
                       TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM p.discount_value::text)) AS discount_value,
                       TO_CHAR(p.expires_at, 'DD/MM/YYYY HH24:MI') AS expires_at_fmt,
                       TO_CHAR(p.expires_at, 'YYYY-MM-DD"T"HH24:MI') AS expires_at_input,
                       CASE
                           WHEN NOT p.actif THEN 'inactif'
                           WHEN p.expires_at IS NOT NULL AND p.expires_at <= NOW() THEN 'expire'
                           WHEN p.max_uses IS NOT NULL AND p.uses_count >= p.max_uses THEN 'epuise'
                           ELSE 'actif'
                       END AS statut,
                       (SELECT string_agg(b.nom, ', ') FROM billets b WHERE b.id = ANY(p.billet_ids)) AS billets_noms
                FROM promo_codes p WHERE p.edition_id = $1 ORDER BY p.created_at DESC
            `, [edition.id]),
            need('settings') ? settings.get('restricted_mode') : null,
            live ? null : settings.get('billets_banner_fr'),
            live ? null : settings.get('billets_banner_en'),
            Promise.resolve(editions.list().map(e => e.annee))
        ]);

        // Ordre de parTypeQuery : vendus décroissants, puis ordre d'affichage (tri stable sur ORDER BY b.ordre, b.id)
        const parType = live ? [] : billetsTypesResult.rows
            .filter(t => t.actif || t.vendus > 0)
            .sort((a, b) => b.vendus - a.vendus)
            .map(t => ({ nom: t.nom, stock: t.stock, emis: t.vendus, revenus: t.revenus }));

        const stats   = statsResult.rows[0];
        const total   = parseInt(stats.total, 10);
        const entres  = parseInt(stats.utilises, 10);
        const fmtInt = n => n.toLocaleString('fr-BE');

        let downloadCodes = null;
        if (req.session.downloadCodes) {
            downloadCodes = req.session.downloadCodes;
            delete req.session.downloadCodes;
        }

        res.render('admin.hbs', {
            total: fmtInt(total),
            totalNum: total,
            entresNum: entres,
            restantsNum: total - entres,
            usersNum: parseInt(usersResult.rows[0].total, 10),
            totalUtilises: fmtInt(entres),
            restants: fmtInt(total - entres),
            emailsEchec: parseInt(stats.emails_echec, 10),
            totalUsers: fmtInt(parseInt(usersResult.rows[0].total)),
            sales: { ...sales, parType },
            billetsTypes: billetsTypesResult.rows.map(t => ({ ...t, prixFmt: parseFloat(t.prix).toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })),
            sponsorsList: sponsorsListResult.rows,
            artistesList: artistesListResult.rows,
            promos: promosResult.rows,
            restrictedMode: restrictedMode === 'true',
            downloadCodes,
            billetsBannerFr: billetsBannerFrRaw || '',
            billetsBannerEn: billetsBannerEnRaw || '',
            adminUserId: req.session.userId,
            panelEditions: editionRows(),
            suggestedYear: Math.max(...editions.list().map(e => e.annee), new Date().getFullYear()) + 1,
            jourJ: editions.isEventDay(edition),
            galleryYears: [...new Set(galleryYears)],
            hideNav: true,
            pageTitle: 'Tableau de bord'
        });
    } catch (error) {
        console.error('❌ Erreur stats admin:', error);
        res.render('admin.hbs', {
            total: 0, totalUtilises: 0, restants: 0, emailsEchec: 0,
            totalUsers: 0,
            sales: EMPTY_SALES,
            billetsTypes: [], sponsorsList: [], artistesList: [], promos: [],
            restrictedMode: false, statsError: true, downloadCodes: null,
            billetsBannerFr: '', billetsBannerEn: '',
            adminUserId: req.session.userId,
            galleryYears: [], hideNav: true, pageTitle: 'Tableau de bord'
        });
    }
});

router.get('/api/sales', isAdmin, async (req, res) => {
    const days = parseInt(req.query.days, 10);
    const edition = editions.selected(req);
    try {
        const [series, parType] = await Promise.all([
            salesDashboard([7, 30, 90].includes(days) ? days : null, edition),
            parTypeQuery(edition.id)
        ]);
        res.json({ ...series, parType: parType.rows });
    } catch (error) {
        console.error('❌ Erreur série des ventes:', error);
        res.status(500).json({ error: 'Impossible de charger les ventes.' });
    }
});

// Filtres communs à la liste des billets et à son export
function billetsFilter(query, editionId) {
    const params = [editionId];
    const where = ['b.edition_id = $1'];
    const q = String(query.q || '').trim();
    if (q) {
        params.push(likePattern(q));
        const n = '$' + params.length;
        where.push(`(u.full_name ILIKE ${n} OR u.username ILIKE ${n} OR u.email ILIKE ${n} OR u.phone ILIKE ${n} OR be.email ILIKE ${n}
                     OR be.beneficiaire ILIKE ${n} OR be.generated_by ILIKE ${n} OR be.code_unique ILIKE ${n})`);
    }
    if (query.origine === 'stripe') where.push(PAYANT);
    if (query.origine === 'gratuit') where.push(`NOT ${PAYANT}`);
    if (query.statut === 'scanne') where.push('be.utilise = true AND be.rembourse_at IS NULL');
    if (query.statut === 'attente') where.push('be.utilise = false AND be.rembourse_at IS NULL');
    if (query.statut === 'rembourse') where.push('be.rembourse_at IS NOT NULL');
    if (query.email === 'echec') where.push('be.email_envoye = false AND be.rembourse_at IS NULL');
    const billetId = parseInt(query.billet, 10);
    if (billetId) { params.push(billetId); where.push(`b.id = $${params.length}`); }
    return {
        params,
        from: `FROM billets_emis be LEFT JOIN users u ON u.id = be.user_id JOIN billets b ON b.id = be.billet_id WHERE ${where.join(' AND ')}`
    };
}

const BILLET_COLUMNS = `be.id, be.user_id, COALESCE(be.beneficiaire, u.full_name, u.username, 'Billet gratuit') AS nom,
    u.username, COALESCE(be.email, u.email, '') AS email, u.phone, b.nom AS billet,
    be.code_unique, be.pdf_path IS NOT NULL AND be.pdf_path <> '' AS has_pdf, be.utilise,
    TO_CHAR(${local('be.utilise_date')}, 'DD/MM/YYYY HH24:MI') AS utilise_fmt,
    be.stripe_session_id, ${PAYANT} AS has_stripe,
    be.generated_by, be.email_envoye, be.promo_code, be.rembourse_at IS NOT NULL AS rembourse, be.rembourse_montant,
    TO_CHAR(${localTz('be.rembourse_at')}, 'DD/MM/YYYY HH24:MI') AS rembourse_fmt,
    CASE WHEN ${PAYANT} THEN COALESCE(be.price_paid, b.prix) ELSE 0 END AS prix_paye,
    TO_CHAR(${local('be.created_at')}, 'DD/MM/YYYY HH24:MI') AS date_achat`;

router.get('/api/billets', isAdmin, async (req, res) => {
    const page = parsePage(req.query.page);
    const { params, from } = billetsFilter(req.query, editions.selected(req).id);
    try {
        const [count, rows] = await Promise.all([
            db.query(`SELECT COUNT(*) AS total ${from}`, params),
            db.query(`SELECT ${BILLET_COLUMNS} ${from} ORDER BY be.created_at DESC, be.id DESC LIMIT ${PAGE_SIZE} OFFSET $${params.length + 1}`,
                [...params, (page - 1) * PAGE_SIZE])
        ]);
        res.json({ rows: rows.rows, ...pageMeta(parseInt(count.rows[0].total, 10), page) });
    } catch (error) {
        console.error('❌ Erreur liste billets:', error);
        res.status(500).json({ error: 'Impossible de charger les billets.' });
    }
});

router.get('/api/commandes', isAdmin, async (req, res) => {
    const page = parsePage(req.query.page);
    const params = [editions.selected(req).id];
    let search = '';
    const q = String(req.query.q || '').trim();
    if (q) {
        params.push(likePattern(q));
        search = `AND (u.full_name ILIKE $2 OR u.username ILIKE $2 OR u.email ILIKE $2 OR be.promo_code ILIKE $2)`;
    }
    const from = `FROM billets_emis be JOIN billets b ON b.id = be.billet_id LEFT JOIN users u ON u.id = be.user_id
                  WHERE b.edition_id = $1 AND be.stripe_session_id IS NOT NULL ${search}`;
    try {
        const [count, rows] = await Promise.all([
            db.query(`SELECT COUNT(DISTINCT be.stripe_session_id) AS total ${from}`, params),
            db.query(`
                SELECT be.stripe_session_id AS session, MIN(be.user_id) AS user_id,
                       COALESCE(MIN(u.full_name), MIN(u.username), MIN(be.beneficiaire), '—') AS client,
                       COALESCE(MIN(u.email), MIN(be.email), '') AS email,
                       COUNT(*)::int AS billets,
                       ROUND(SUM(COALESCE(be.price_paid, b.prix)), 2) AS total,
                       COUNT(be.rembourse_at)::int AS rembourses,
                       COALESCE(ROUND(SUM(be.rembourse_montant), 2), 0) AS rembourse_montant,
                       MIN(be.promo_code) AS promo,
                       TO_CHAR(MIN(${local('be.created_at')}), 'DD/MM/YYYY HH24:MI') AS date
                ${from}
                GROUP BY be.stripe_session_id
                ORDER BY MIN(be.created_at) DESC
                LIMIT ${PAGE_SIZE} OFFSET $${params.length + 1}
            `, [...params, (page - 1) * PAGE_SIZE])
        ]);
        res.json({ rows: rows.rows, ...pageMeta(parseInt(count.rows[0].total, 10), page) });
    } catch (error) {
        console.error('❌ Erreur liste commandes:', error);
        res.status(500).json({ error: 'Impossible de charger les commandes.' });
    }
});

// Fiche : un compte, ou un billet sans compte, et tout ce qui s'y rattache
router.get('/api/fiche', isAdmin, async (req, res) => {
    const userId = parseInt(req.query.user, 10);
    const billetId = parseInt(req.query.billet, 10);
    const session = String(req.query.session || '');
    const filter = userId ? ['be.user_id = $1', userId] : session ? ['be.stripe_session_id = $1', session] : ['be.id = $1', billetId];
    if (!filter[1]) return res.status(400).json({ error: 'Fiche inconnue.' });
    try {
        const { rows: tickets } = await db.query(
            `SELECT ${BILLET_COLUMNS}, e.nom AS edition
             FROM billets_emis be LEFT JOIN users u ON u.id = be.user_id
             JOIN billets b ON b.id = be.billet_id LEFT JOIN editions e ON e.id = b.edition_id
             WHERE ${filter[0]} ORDER BY be.created_at DESC, be.id DESC LIMIT 200`,
            [filter[1]]
        );
        const ownerId = userId || (tickets[0] && tickets[0].user_id);
        const { rows: users } = ownerId
            ? await db.query(
                `SELECT id, username, COALESCE(full_name, '') AS full_name, email, phone, role, newsletter, email_verified,
                        google_id IS NOT NULL AS google, totp_enabled FROM users WHERE id = $1`,
                [ownerId])
            : { rows: [] };
        res.json({ user: users[0] || null, tickets });
    } catch (error) {
        console.error('❌ Erreur fiche:', error);
        res.status(500).json({ error: 'Impossible de charger la fiche.' });
    }
});

function usersFilter(query) {
    const params = [];
    const where = [];
    const role = String(query.role || '');
    if (role === 'team') where.push(`role <> 'user'`);
    else if (['user', 'admin', 'tester', 'scanner', 'tresorier'].includes(role)) { params.push(role); where.push(`role = $${params.length}`); }
    if (query.newsletter === '1') where.push('newsletter = true AND email_verified = true');
    const q = String(query.q || '').trim();
    if (q) {
        params.push(likePattern(q));
        const n = '$' + params.length;
        where.push(`(full_name ILIKE ${n} OR username ILIKE ${n} OR email ILIKE ${n})`);
    }
    return { params, whereSql: where.length ? 'WHERE ' + where.join(' AND ') : '' };
}

router.get('/api/users', isAdmin, async (req, res) => {
    const page = parsePage(req.query.page);
    const { params, whereSql } = usersFilter(req.query);
    const editionId = editions.selected(req).id;
    try {
        const [count, rows] = await Promise.all([
            db.query(`SELECT COUNT(*) AS total FROM users ${whereSql}`, params),
            db.query(`
                SELECT users.id, COALESCE(full_name, '') AS full_name, username, email, role, newsletter, totp_enabled,
                       (SELECT COUNT(*)::int FROM billets_emis be JOIN billets b ON b.id = be.billet_id
                        WHERE be.user_id = users.id AND be.rembourse_at IS NULL AND b.edition_id = ${Number(editionId) || 0}) AS billets
                FROM users ${whereSql}
                ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'tresorier' THEN 1 WHEN 'tester' THEN 2 WHEN 'scanner' THEN 3 ELSE 4 END, users.id ASC
                LIMIT ${PAGE_SIZE} OFFSET $${params.length + 1}
            `, [...params, (page - 1) * PAGE_SIZE])
        ]);
        res.json({ rows: rows.rows, ...pageMeta(parseInt(count.rows[0].total, 10), page) });
    } catch (error) {
        console.error('❌ Erreur liste comptes:', error);
        res.status(500).json({ error: 'Impossible de charger les comptes.' });
    }
});

router.get('/courrier', isAdmin, (req, res) => {
    res.render('courrier', { layout: false });
});

router.post('/billets/autre/generate', isAdmin, currentEditionOnly,
  uploadAutre,
  async (req, res) => {
    const tmpFiles = [];
    try {
      const files = req.files || {};
      const bgFile   = files['bgImage']   ? files['bgImage'][0]   : null;
      const logoFile = files['logoImage'] ? files['logoImage'][0] : null;
      if (bgFile)   tmpFiles.push(bgFile.path);
      if (logoFile) tmpFiles.push(logoFile.path);
      if (bgFile && !(await isImageFile(bgFile))) return res.json({ error: 'Image de fond illisible : PNG, JPEG ou WebP uniquement.' });
      if (logoFile && !(await isImageFile(logoFile))) return res.json({ error: 'Logo illisible : PNG, JPEG ou WebP uniquement.' });

      const { billetId, billetTitre, beneficiaire, email, prix, stubColor, quantity, destEmail, message, bgOpacity } = req.body;
      if (!beneficiaire || !beneficiaire.trim()) return res.json({ error: 'Nom du bénéficiaire requis.' });

      const billetData = (await db.query('SELECT * FROM billets WHERE id = $1 AND edition_id = $2', [parseInt(billetId, 10), editions.current().id])).rows[0];
      if (!billetData) return res.json({ error: 'Type de billet introuvable dans l\'édition courante.' });

      const qty = Math.max(1, Math.min(50, parseInt(quantity, 10) || 1));

      const extraData = {
        billetTitre:     billetTitre || billetData.nom,
        stubColor:       stubColor   || '#FFDE00',
        customBgPath:    bgFile   ? bgFile.path   : null,
        customLogoPath:  logoFile ? logoFile.path : null,
        prixOverride:    prix !== undefined ? parseFloat(prix) : null,
        bgOpacity:       bgOpacity !== undefined ? parseFloat(bgOpacity) / 100 : 0.07,
      };

      const ticketDir = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'tickets');
      if (!fs.existsSync(ticketDir)) fs.mkdirSync(ticketDir, { recursive: true });

      const { uploadPDF } = require('../utils/uploadPDF');
      const generateTicket = require('../utils/generateTicket');
      const crypto = require('crypto');

      const codes     = [];
      const localPaths = [];

      const accountRow = destEmail
        ? (await db.query('SELECT id, username, email FROM users WHERE email = $1', [destEmail.trim()])).rows[0]
        : null;

      for (let i = 0; i < qty; i++) {
        const nom      = qty > 1 ? `${beneficiaire.trim()} - Billet ${i + 1}` : beneficiaire.trim();
        const userData = {
          id:       accountRow ? accountRow.id : null,
          username: nom,
          email:    accountRow ? accountRow.email : (destEmail || email || null)
        };
        const codeUnique = crypto.randomBytes(8).toString('hex');
        const localPath  = path.join(ticketDir, `autre_${codeUnique}.pdf`);
        await generateTicket(billetData, userData, localPath, codeUnique, extraData);
        const fileUrl = await uploadPDF(localPath);
        localPaths.push(localPath);
        codes.push(codeUnique);

        await db.query(
          `INSERT INTO billets_emis (billet_id, user_id, code_unique, pdf_path, utilise, stripe_session_id, beneficiaire, generated_by, email)
           VALUES ($1, $2, $3, $4, false, NULL, $5, $6, $7)`,
          [billetData.id, userData.id || null, codeUnique, fileUrl, nom, req.session.username || null, (destEmail || email || '').trim() || null]
        );
        // Le scanner exige cette ligne pour tout billet rattaché à un compte
        if (userData.id && i === 0) {
          await db.query(
            `INSERT INTO billets_utilisateurs (billet_id, user_id, qr_code, status)
             SELECT $1, $2, $3, 'paid'
             WHERE NOT EXISTS (SELECT 1 FROM billets_utilisateurs WHERE billet_id = $1 AND user_id = $2)`,
            [billetData.id, userData.id, codeUnique]
          );
          await db.query(`UPDATE billets_utilisateurs SET status = 'paid' WHERE billet_id = $1 AND user_id = $2`, [billetData.id, userData.id]);
        }
      }

      // Envoi email si destinataire fourni (silencieux si échec)
      let emailError = null;
      if (destEmail && destEmail.trim()) {
        try {
          const ticketEmailHtml = require('../utils/ticketEmailHtml');
          const html = ticketEmailHtml({ qty, nomBeneficiaire: beneficiaire.trim(), billetNom: billetTitre || billetData.nom, gratuit: true, customMessage: message || null });
          await sendEmail(destEmail.trim(), `Tes billets — ${editions.current().nom}`, 'Tes billets sont en pièce jointe.', localPaths, html);
        } catch (err) {
          console.error('❌ Échec envoi email billet autre (billet généré quand même):', err.message);
          emailError = 'Billet généré, mais l\'envoi de l\'email a échoué.';
        }
      }

      audit(req, 'billets_emis', `${pluriel(codes.length, 'billet')} « ${billetTitre || billetData.nom} » pour ${beneficiaire.trim()}`);
      return res.json({ downloadUrl: `/admin/download/${codes[0]}`, codes, emailError });

    } catch (err) {
      console.error('❌ Erreur génération billet autre:', err);
      errorLog.record('internal', `Erreur génération billet autre — ${err.message || err}`, req.originalUrl);
      res.json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    } finally {
      tmpFiles.forEach(f => { try { fs.unlinkSync(f); } catch(_) {} });
    }
  }
);

router.post('/users/:id/role', isAdmin, recentAuth, async (req, res) => {
    const { id } = req.params;
    const { role } = req.body;
    if (!['user', 'admin', 'scanner', 'tester', 'tresorier'].includes(role)) {
        return res.status(400).send('Rôle invalide.');
    }
    try {
        const target = (await db.query('SELECT username, role FROM users WHERE id = $1', [id])).rows[0];
        if (!target) return res.status(404).send('Compte introuvable.');
        const result = await Users.setRole(id, role);
        if (result === 'absent') return res.status(404).send('Compte introuvable.');
        if (result === 'dernier_admin') return res.status(409).send('Impossible de retirer le dernier administrateur.');
        sessionRoles.forget(id);
        auditLog.record('user_role_change', req.session.userId, req.session.username,
            `Rôle de ${target?.username || id} → ${role}`);
        res.redirect('/admin?success=role#section-users');
    } catch (error) {
        console.error('❌ Erreur changement rôle:', error);
        errorLog.record('internal', `Erreur changement rôle — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/users/:id/delete', isAdmin, recentAuth, async (req, res) => {
    const { id } = req.params;
    const currentUserId = req.session.userId;
    if (parseInt(id) === parseInt(currentUserId)) {
        return res.status(400).send('Le compte connecté ne peut pas être supprimé.');
    }
    try {
        const target = (await db.query('SELECT username, email FROM users WHERE id = $1', [id])).rows[0];
        // Les billets payés restent pour la comptabilité, détachés du compte ; les billets offerts partent avec lui
        await Users.deleteAccount(id);
        sessionRoles.forget(id);
        await userSessions.closeOthers(id, null);
        auditLog.record('user_delete', req.session.userId, req.session.username,
            `Compte supprimé : ${target?.username || id} (${target?.email || '?'})`);
        res.redirect('/admin?success=user_supprime#section-users');
    } catch (error) {
        console.error('❌ Erreur suppression compte:', error);
        errorLog.record('internal', `Erreur suppression compte — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Téléphone et codes de secours perdus : un autre administrateur retire la 2FA du compte,
// qui se reconnecte alors avec son seul mot de passe et la réactive.
router.post('/users/:id/2fa/reset', isAdmin, recentAuth, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (id === req.session.userId) return res.status(400).json({ error: 'La double authentification de son propre compte se gère depuis le profil.' });
    try {
        const { rows: [target] } = await db.query('SELECT username, full_name, email, totp_enabled FROM users WHERE id = $1', [id]);
        if (!target) return res.status(404).json({ error: 'Compte introuvable.' });
        if (!target.totp_enabled) return res.status(409).json({ error: 'La double authentification n\'est pas active sur ce compte.' });
        await twoFactor.clear(id);
        await userSessions.closeOthers(id, null);
        audit(req, '2fa_reset', `Double authentification retirée du compte ${target.username}`);
        if (target.email) authEmails.twoFactorReset(target, req.user.displayName || req.user.username);
        res.json({ ok: true });
    } catch (error) {
        console.error('❌ Erreur retrait 2FA:', error);
        res.status(500).json({ error: 'Impossible de retirer la double authentification.' });
    }
});

function billetFields(body) {
    const billetType = ['vente', 'sponsor', 'artiste', 'autre'].includes(body.type) ? body.type : 'vente';
    const stockParsed = parseInt(body.stock, 10);
    return {
        nom: body.nom,
        prix: Math.round(parseFloat(String(body.prix).replace(',', '.')) * 100) / 100,
        description: body.description || '',
        gallery: body.photo_gallery || null,
        type: billetType,
        stock: Number.isNaN(stockParsed) ? null : Math.max(0, stockParsed),
        debut: body.vente_debut || null,
        fin: body.vente_fin || null
    };
}

router.post('/billets/add', isAdmin, currentEditionOnly, async (req, res) => {
    const f = billetFields(req.body);
    if (!f.nom || !String(f.nom).trim() || !Number.isFinite(f.prix) || f.prix < 0) return res.status(400).send('Nom ou prix invalide.');
    try {
        await db.query(
            `INSERT INTO billets (nom, prix, description, actif, photo_gallery, type, stock, vente_debut, vente_fin, edition_id, ordre)
             VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9,
                     (SELECT COALESCE(MAX(ordre), 0) + 1 FROM billets WHERE edition_id = $9))`,
            [f.nom, f.prix, f.description, f.gallery, f.type, f.stock, f.debut, f.fin, editions.current().id]
        );
        audit(req, 'type_add', `${f.nom} — ${f.prix} €`);
        res.redirect('/admin?success=type_ajoute#section-types-billets');
    } catch (error) {
        console.error('❌ Erreur ajout type billet:', error);
        errorLog.record('internal', `Erreur ajout type billet — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/billets/:id/edit', isAdmin, currentEditionOnly, async (req, res) => {
    const f = billetFields(req.body);
    if (!f.nom || !String(f.nom).trim() || !Number.isFinite(f.prix) || f.prix < 0) return res.status(400).send('Nom ou prix invalide.');
    try {
        if (!(await guardCurrent(req, res, 'billet', req.params.id))) return;
        await db.query(
            `UPDATE billets SET nom = $1, prix = $2, description = $3, photo_gallery = $4, type = $5, stock = $6,
                    vente_debut = $7, vente_fin = $8 WHERE id = $9 AND edition_id = $10`,
            [f.nom, f.prix, f.description, f.gallery, f.type, f.stock, f.debut, f.fin, req.params.id, editions.current().id]
        );
        audit(req, 'type_edit', `${f.nom} — ${f.prix} €, stock ${f.stock === null ? 'illimité' : f.stock}`);
        res.redirect('/admin?success=type_modifie#section-types-billets');
    } catch (error) {
        console.error('❌ Erreur modification billet:', error);
        errorLog.record('internal', `Erreur modification billet — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/billets/:id/toggle', isAdmin, currentEditionOnly, async (req, res) => {
    try {
        if (!(await guardCurrent(req, res, 'billet', req.params.id))) return;
        const { rows } = await db.query(
            'UPDATE billets SET actif = NOT actif WHERE id = $1 AND edition_id = $2 RETURNING nom, actif',
            [req.params.id, editions.current().id]
        );
        if (rows[0]) audit(req, 'type_toggle', `${rows[0].nom} → ${rows[0].actif ? 'actif' : 'inactif'}`);
        res.redirect('/admin?success=type_toggle#section-types-billets');
    } catch (error) {
        console.error('❌ Erreur toggle billet:', error);
        errorLog.record('internal', `Erreur toggle billet — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Échange la place avec le type voisin dans l'ordre d'affichage
router.post('/billets/:id/move', isAdmin, currentEditionOnly, async (req, res) => {
    const step = req.body.step === 'up' ? -1 : 1;
    try {
        if (!(await guardCurrent(req, res, 'billet', req.params.id))) return;
        const edition = editions.current().id;
        const { rows } = await db.query('SELECT id, nom FROM billets WHERE edition_id = $1 ORDER BY ordre ASC, id ASC', [edition]);
        const ids = rows.map(r => r.id);
        const from = ids.indexOf(parseInt(req.params.id, 10));
        const to = from + step;
        if (from >= 0 && to >= 0 && to < ids.length) {
            [ids[from], ids[to]] = [ids[to], ids[from]];
            await Promise.all(ids.map((id, index) => db.query('UPDATE billets SET ordre = $2 WHERE id = $1 AND edition_id = $3', [id, index, edition])));
            audit(req, 'type_order', `${rows[from].nom} ${step < 0 ? 'avancé' : 'reculé'} dans l'ordre d'affichage`);
        }
        res.redirect('/admin?success=type_ordre#section-types-billets');
    } catch (error) {
        console.error('❌ Erreur ordre billets:', error);
        errorLog.record('internal', `Erreur ordre billets — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/billets/:id/delete', isAdmin, currentEditionOnly, async (req, res) => {
    try {
        if (!(await guardCurrent(req, res, 'billet', req.params.id))) return;
        const { rows: [vendus] } = await db.query('SELECT COUNT(*)::int AS n FROM billets_emis WHERE billet_id = $1', [req.params.id]);
        if (vendus.n > 0) {
            return res.status(409).send(`Ce type a ${vendus.n} ${Number(vendus.n) > 1 ? 'billets émis' : 'billet émis'}. Le désactiver au lieu de le supprimer.`);
        }
        const { rows } = await db.query('DELETE FROM billets WHERE id = $1 AND edition_id = $2 RETURNING nom', [req.params.id, editions.current().id]);
        if (rows[0]) audit(req, 'type_delete', rows[0].nom);
        res.redirect('/admin?success=type_supprime#section-types-billets');
    } catch (error) {
        console.error('❌ Erreur suppression billet:', error);
        errorLog.record('internal', `Erreur suppression billet — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

const dataDir = () => process.env.DATA_DIR || path.join(__dirname, '../data');
const pdfFsPath = pdfPath => (pdfPath.startsWith('/files/') ? path.join(dataDir(), pdfPath.replace('/files/', '')) : pdfPath);

// Envoie un billet par email et mémorise le résultat, affiché dans la liste
async function sendTicket(id) {
    const { rows } = await db.query(
        `SELECT be.pdf_path, COALESCE(be.email, u.email) AS email, COALESCE(be.beneficiaire, u.full_name, u.username) AS nom, b.nom AS billet
         FROM billets_emis be LEFT JOIN users u ON u.id = be.user_id JOIN billets b ON b.id = be.billet_id
         WHERE be.id = $1 AND be.rembourse_at IS NULL`,
        [id]
    );
    const billet = rows[0];
    if (!billet) return 'introuvable';
    if (!billet.email) return 'no_email';
    try {
        const ticketEmailHtml = require('../utils/ticketEmailHtml');
        await sendEmail(
            billet.email,
            `Ton billet — ${editions.current().nom}`,
            'Ton billet est en pièce jointe.',
            [pdfFsPath(billet.pdf_path)],
            ticketEmailHtml({ qty: 1, nomBeneficiaire: billet.nom, billetNom: billet.billet, gratuit: false })
        );
        await db.query('UPDATE billets_emis SET email_envoye = true WHERE id = $1', [id]);
        return 'ok';
    } catch (error) {
        console.error('❌ Erreur renvoi email billet:', error);
        await db.query('UPDATE billets_emis SET email_envoye = false WHERE id = $1', [id]).catch(() => {});
        return 'email_error';
    }
}

router.post('/billets/:id/resend', isAdmin, async (req, res) => {
    try {
        const result = await sendTicket(req.params.id);
        if (result === 'introuvable') return res.status(404).send('Billet introuvable ou remboursé.');
        if (result === 'no_email') return res.redirect('/admin?error=no_email#section-billets');
        if (result === 'email_error') return res.redirect('/admin?error=email_error#section-billets');
        audit(req, 'ticket_resend', `Billet #${req.params.id}`);
        res.redirect('/admin?success=email_renvoye#section-billets');
    } catch (error) {
        console.error('❌ Erreur renvoi email billet:', error);
        res.redirect('/admin?error=email_error#section-billets');
    }
});

// Envoi groupé : séquentiel pour ne pas saturer Brevo, plafonné à une page de liste
router.post('/billets/resend-bulk', isAdmin, async (req, res) => {
    const ids = [].concat(req.body.ids || []).map(Number).filter(Boolean).slice(0, 50);
    const summary = { ok: 0, no_email: 0, email_error: 0, introuvable: 0 };
    for (const id of ids) summary[await sendTicket(id)]++;
    audit(req, 'ticket_resend', `Renvoi groupé : ${pluriel(summary.ok, 'envoyé')}, ${pluriel(summary.email_error + summary.no_email, 'échec')}`);
    res.json(summary);
});

// Correction du nom ou transfert : le PDF est refait, puisqu'il porte le nom du bénéficiaire
router.post('/billets-emis/:id/edit', isAdmin, currentEditionOnly, async (req, res) => {
    const beneficiaire = String(req.body.beneficiaire || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!beneficiaire) return res.status(400).json({ error: 'Le nom du bénéficiaire est requis.' });
    try {
        const { rows } = await db.query(
            `SELECT be.*, row_to_json(b) AS type, b.edition_id, s.logo_path AS sponsor_logo FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id LEFT JOIN sponsors s ON s.id = be.sponsor_id WHERE be.id = $1`,
            [req.params.id]
        );
        const ticket = rows[0];
        if (!ticket) return res.status(404).json({ error: 'Billet introuvable.' });
        if (ticket.edition_id !== editions.current().id) return res.status(409).json({ error: 'Ce billet appartient à une édition archivée : il est en lecture seule.' });
        if (ticket.rembourse_at) return res.status(409).json({ error: 'Ce billet a été remboursé.' });

        const owner = email ? (await db.query('SELECT id FROM users WHERE LOWER(email) = $1', [email])).rows[0] : null;
        const userId = email ? (owner ? owner.id : null) : ticket.user_id;

        const extra = {};
        if (ticket.sponsor_logo && ticket.sponsor_logo.startsWith('/files/')) extra.sponsorLogoPath = pdfFsPath(ticket.sponsor_logo);
        await require('../utils/generateTicket')(
            ticket.type,
            { id: userId, username: beneficiaire, email: email || null },
            pdfFsPath(ticket.pdf_path),
            ticket.code_unique,
            extra
        );

        await db.query(
            `UPDATE billets_emis SET beneficiaire = $2, email = $3, user_id = $4, email_envoye = NULL
             WHERE id = $1 AND billet_id IN (SELECT id FROM billets WHERE edition_id = $5)`,
            [ticket.id, beneficiaire, email || ticket.email, userId, editions.current().id]
        );
        // Le scanner exige cette ligne pour tout billet rattaché à un compte
        if (userId && userId !== ticket.user_id) {
            await db.query(
                `INSERT INTO billets_utilisateurs (billet_id, user_id, qr_code, status)
                 SELECT $1, $2, $3, 'paid'
                 WHERE NOT EXISTS (SELECT 1 FROM billets_utilisateurs WHERE billet_id = $1 AND user_id = $2)`,
                [ticket.billet_id, userId, ticket.code_unique]
            );
        }
        audit(req, 'ticket_edit', `Billet #${ticket.id} → ${beneficiaire}${email ? ` (${email})` : ''}`);
        res.json({ ok: true });
    } catch (error) {
        console.error('❌ Erreur modification billet émis:', error);
        res.status(500).json({ error: 'Impossible de modifier ce billet.' });
    }
});

router.post('/billets-emis/:id/unscan', isAdmin, currentEditionOnly, async (req, res) => {
    try {
        if (!(await guardCurrent(req, res, 'billetEmis', req.params.id))) return;
        const { rowCount } = await db.query(
            `UPDATE billets_emis SET utilise = false, utilise_date = NULL
             WHERE id = $1 AND utilise = true AND billet_id IN (SELECT id FROM billets WHERE edition_id = $2)`,
            [req.params.id, editions.current().id]
        );
        if (!rowCount) return res.status(404).json({ error: 'Aucune entrée à annuler.' });
        audit(req, 'scan_undo', `Entrée annulée depuis le panel — billet #${req.params.id}`);
        res.json({ ok: true });
    } catch (error) {
        console.error('❌ Erreur annulation entrée:', error);
        errorLog.record('internal', `Erreur annulation entrée — ${error.message || error}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

// Supprimer un billet émis : réservé aux billets offerts, gratuits ou de test. Un billet payé,
// remboursé ou non, reste en base pour la comptabilité.
router.post('/billets-emis/:id/delete', isAdmin, recentAuth, currentEditionOnly, async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT be.id, be.code_unique, ${PAYANT} AS payant, be.rembourse_at IS NOT NULL AS rembourse, b.edition_id
             FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE be.id = $1`,
            [req.params.id]
        );
        const billet = rows[0];
        if (!billet) return res.status(404).send('Billet introuvable.');
        if (billet.edition_id !== editions.current().id) return res.status(409).send('Ce billet appartient à une édition archivée : il est en lecture seule.');
        if (billet.payant) return res.redirect(`/admin?error=${billet.rembourse ? 'billet_rembourse_garde' : 'billet_paye'}#section-billets`);
        const { rowCount } = await db.query(
            `DELETE FROM billets_emis be WHERE be.id = $1 AND NOT ${PAYANT}
             AND be.billet_id IN (SELECT id FROM billets WHERE edition_id = $2)`,
            [billet.id, editions.current().id]
        );
        if (!rowCount) return res.redirect('/admin?error=billet_paye#section-billets');
        audit(req, 'ticket_delete', `Billet #${billet.id} (…${billet.code_unique.slice(-6)}), offert ou gratuit`);
        res.redirect('/admin?success=billet_supprime#section-billets');
    } catch (err) {
        console.error('❌ Erreur suppression billet:', err);
        res.redirect('/admin?error=delete_error#section-billets');
    }
});

// Rembourser via Stripe : le billet reste en base, marqué remboursé et refusé au scan
router.post('/billets-emis/:id/refund', isAdmin, recentAuth, async (req, res) => {
    try {
        const { rows } = await db.query(
            'SELECT be.*, b.prix FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE be.id = $1',
            [req.params.id]
        );
        const billet = rows[0];
        if (!billet) return res.status(404).send('Billet introuvable.');
        if (billet.rembourse_at) return res.redirect('/admin?error=deja_rembourse#section-billets');
        if (!billet.stripe_session_id) return res.redirect('/admin?error=no_stripe_session#section-billets');

        // Montant à rembourser = price_paid si renseigné (peut valoir 0 avec une promo 100 %),
        // sinon prix du billet (en centimes)
        const paid = billet.price_paid != null ? parseFloat(billet.price_paid) : parseFloat(billet.prix);
        const amountCents = Math.round(paid * 100);

        // Le billet est d'abord marqué : deux demandes simultanées ne lancent qu'un remboursement
        const claim = await db.query(
            'UPDATE billets_emis SET rembourse_at = NOW(), rembourse_montant = $2 WHERE id = $1 AND rembourse_at IS NULL',
            [req.params.id, amountCents / 100]
        );
        if (!claim.rowCount) return res.redirect('/admin?error=deja_rembourse#section-billets');
        const release = () => db.query('UPDATE billets_emis SET rembourse_at = NULL, rembourse_montant = NULL WHERE id = $1', [req.params.id]);

        // Rien n'a été payé (ou commande offerte) → pas d'appel Stripe
        let refundId = null;
        if (amountCents > 0 && !billet.stripe_session_id.startsWith('free_')) {
            try {
                const stripe = require('../config/stripe');
                const session = await stripe.checkout.sessions.retrieve(billet.stripe_session_id);
                const paymentIntent = session.payment_intent;
                if (!paymentIntent) {
                    await release();
                    return res.redirect('/admin?error=no_payment_intent#section-billets');
                }
                // La clé d'idempotence fait renvoyer à Stripe le même remboursement en cas de nouvel essai
                const refund = await stripe.refunds.create(
                    { payment_intent: paymentIntent, amount: amountCents },
                    { idempotencyKey: `remboursement-billet-${billet.id}` }
                );
                refundId = refund.id;
            } catch (stripeError) {
                await release();
                throw stripeError;
            }
        }
        await db.query('UPDATE billets_emis SET stripe_refund_id = $2 WHERE id = $1', [req.params.id, refundId]);
        audit(req, 'ticket_refund', `Billet #${req.params.id} remboursé — ${(amountCents / 100).toFixed(2)} €`);

        const mail = await sendRefundEmails([billet.id]);
        res.redirect(`/admin?success=${mail.failed ? 'billet_rembourse_sans_email' : 'billet_rembourse'}#section-billets`);
    } catch (err) {
        console.error('❌ Erreur remboursement Stripe:', err);
        errorLog.record('webhook', `Erreur remboursement Stripe — ${err.message}`, '/admin');
        res.redirect('/admin?error=refund_error#section-billets');
    }
});

// Rembourse en un seul remboursement Stripe tous les billets payés et non remboursés d'une commande.
// Les billets déjà remboursés un par un sont laissés de côté : seul le reste est reversé.
router.post('/commandes/:session/refund', isAdmin, recentAuth, async (req, res) => {
    const sessionId = String(req.params.session || '');
    if (!sessionId || sessionId.length > 255 || sessionId.startsWith('free_')) {
        return res.status(400).json({ error: 'Cette commande n\'a pas été payée via Stripe.' });
    }
    try {
        // Marquage en une seule requête conditionnelle : un remboursement simultané ne prend jamais le même billet
        const client = await db.connect();
        let claimed;
        try {
            await client.query('BEGIN');
            ({ rows: claimed } = await client.query(
                `UPDATE billets_emis be
                    SET rembourse_at = NOW(), rembourse_montant = ROUND(COALESCE(be.price_paid, b.prix)::numeric, 2)
                   FROM billets b
                  WHERE b.id = be.billet_id AND be.stripe_session_id = $1 AND be.rembourse_at IS NULL AND ${PAYANT}
                  RETURNING be.id, be.rembourse_montant`,
                [sessionId]
            ));
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        if (!claimed.length) {
            const { rows } = await db.query('SELECT 1 FROM billets_emis WHERE stripe_session_id = $1 LIMIT 1', [sessionId]);
            return rows.length
                ? res.status(409).json({ error: 'Cette commande est déjà entièrement remboursée.' })
                : res.status(404).json({ error: 'Commande introuvable.' });
        }

        const ids = claimed.map(t => t.id).sort((a, b) => a - b);
        const amountCents = claimed.reduce((sum, t) => sum + Math.round(parseFloat(t.rembourse_montant) * 100), 0);
        const release = () => db.query(
            'UPDATE billets_emis SET rembourse_at = NULL, rembourse_montant = NULL WHERE id = ANY($1::int[]) AND stripe_refund_id IS NULL',
            [ids]
        );

        let refundId = null;
        if (amountCents > 0) {
            try {
                const stripe = require('../config/stripe');
                const session = await stripe.checkout.sessions.retrieve(sessionId);
                if (!session.payment_intent) {
                    await release();
                    return res.status(409).json({ error: 'Paiement introuvable côté Stripe.' });
                }
                // Même commande et mêmes billets : même clé, donc jamais deux remboursements pour une seule demande
                const key = require('crypto').createHash('sha256').update(`${sessionId}:${ids.join(',')}`).digest('hex');
                const refund = await stripe.refunds.create(
                    { payment_intent: session.payment_intent, amount: amountCents },
                    { idempotencyKey: `remboursement-commande-${key}` }
                );
                refundId = refund.id;
            } catch (stripeError) {
                await release();
                console.error('❌ Erreur remboursement commande Stripe:', stripeError);
                errorLog.record('webhook', `Erreur remboursement commande Stripe — ${stripeError.message}`, '/admin');
                return res.status(502).json({ error: `Le remboursement Stripe a échoué : ${stripeError.message}` });
            }
        }
        // L'argent est rendu : une erreur d'écriture ici ne doit pas annoncer un échec du remboursement
        await db.query('UPDATE billets_emis SET stripe_refund_id = $2 WHERE id = ANY($1::int[])', [ids, refundId])
            .catch(err => errorLog.record('webhook', `Remboursement ${refundId} effectué, identifiant non enregistré sur les billets #${ids.join(', #')} — ${err.message}`, '/admin'));
        audit(req, 'ticket_refund',
            `Commande …${sessionId.slice(-8)} remboursée — ${ids.length} billet${ids.length > 1 ? 's' : ''} (#${ids.join(', #')}), ${(amountCents / 100).toFixed(2)} €`);

        const mail = await sendRefundEmails(ids);
        res.json({ ok: true, billets: ids.length, montant: amountCents / 100, emailEnvoye: !mail.failed });
    } catch (err) {
        console.error('❌ Erreur remboursement commande:', err);
        errorLog.record('webhook', `Erreur remboursement commande — ${err.message}`, '/admin');
        res.status(500).json({ error: 'Le remboursement a échoué.' });
    }
});

const remiseAudit = f => `−${f.value} ${f.type === 'percent' ? '%' : '€'}`;

function promoFields(body) {
    const type = body.discount_type;
    const value = parseFloat(body.discount_value);
    if (!['percent', 'fixed'].includes(type)) return { error: 'Type de remise invalide.' };
    if (!isFinite(value) || value <= 0) return { error: 'Valeur de remise invalide.' };
    if (type === 'percent' && value > 100) return { error: 'Une remise en % ne peut pas dépasser 100.' };
    if (body.expires_at && isNaN(new Date(body.expires_at).getTime())) return { error: 'Date d\'expiration invalide.' };
    const billetIds = [].concat(body.billet_ids || []).map(Number).filter(Boolean);
    return {
        type,
        value,
        maxUses: body.max_uses ? parseInt(body.max_uses, 10) : null,
        expires: body.expires_at || null,
        billetIds: billetIds.length ? billetIds : null
    };
}

const PROMO_INSERT = `INSERT INTO promo_codes (code, discount_type, discount_value, max_uses, expires_at, billet_ids, edition_id)
                      VALUES ($1, $2, $3, $4, $5, $6, $7)`;

router.post('/promos/add', isAdmin, currentEditionOnly, async (req, res) => {
    const f = promoFields(req.body);
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!code) return res.status(400).send('Le code est requis.');
    if (f.error) return res.status(400).send(f.error);
    try {
        await db.query(PROMO_INSERT, [code, f.type, f.value, f.maxUses, f.expires, f.billetIds, editions.current().id]);
        audit(req, 'promo_add', `Code ${code} — ${remiseAudit(f)}`);
        res.redirect('/admin?success=promo_ajoute#section-promos');
    } catch (error) {
        console.error('❌ Erreur ajout promo:', error);
        if (error.code === '23505') return res.status(409).send('Ce code existe déjà.');
        res.status(500).send('Création impossible.');
    }
});

// Génération par lot : un code à usage unique par personne (partenaires, presse…)
router.post('/promos/batch', isAdmin, currentEditionOnly, async (req, res) => {
    const f = promoFields(req.body);
    const prefix = String(req.body.prefix || 'GF').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'GF';
    const count = Math.min(200, Math.max(1, parseInt(req.body.count, 10) || 0));
    if (f.error) return res.status(400).send(f.error);
    try {
        for (let i = 0; i < count; i++) {
            const code = `${prefix}-${require('crypto').randomBytes(3).toString('hex').toUpperCase()}`;
            await db.query(PROMO_INSERT, [code, f.type, f.value, 1, f.expires, f.billetIds, editions.current().id]);
        }
        audit(req, 'promo_add', `Lot de ${count} codes ${prefix}-… (${remiseAudit(f)})`);
        res.redirect('/admin?success=promo_lot#section-promos');
    } catch (error) {
        console.error('❌ Erreur lot promo:', error);
        res.status(500).send('Génération interrompue. Réessayer.');
    }
});

router.post('/promos/:id/edit', isAdmin, currentEditionOnly, async (req, res) => {
    const f = promoFields(req.body);
    if (f.error) return res.status(400).send(f.error);
    try {
        if (!(await guardCurrent(req, res, 'promo', req.params.id))) return;
        const { rows } = await db.query(
            `UPDATE promo_codes SET discount_type = $2, discount_value = $3, max_uses = $4, expires_at = $5, billet_ids = $6
             WHERE id = $1 AND edition_id = $7 RETURNING code`,
            [req.params.id, f.type, f.value, f.maxUses, f.expires, f.billetIds, editions.current().id]
        );
        if (rows[0]) audit(req, 'promo_edit', `Code ${rows[0].code} — ${remiseAudit(f)}`);
        res.redirect('/admin?success=promo_modifie#section-promos');
    } catch (error) {
        console.error('❌ Erreur modification promo:', error);
        errorLog.record('internal', `Erreur modification promo — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/promos/:id/toggle', isAdmin, currentEditionOnly, async (req, res) => {
    try {
        if (!(await guardCurrent(req, res, 'promo', req.params.id))) return;
        const { rows } = await db.query(
            'UPDATE promo_codes SET actif = NOT actif WHERE id = $1 AND edition_id = $2 RETURNING code, actif',
            [req.params.id, editions.current().id]
        );
        if (rows[0]) audit(req, 'promo_toggle', `Code ${rows[0].code} → ${rows[0].actif ? 'actif' : 'inactif'}`);
        res.redirect('/admin?success=promo_toggle#section-promos');
    } catch (error) {
        console.error('❌ Erreur toggle promo:', error);
        errorLog.record('internal', `Erreur toggle promo — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/promos/:id/delete', isAdmin, currentEditionOnly, async (req, res) => {
    try {
        if (!(await guardCurrent(req, res, 'promo', req.params.id))) return;
        const { rows } = await db.query('DELETE FROM promo_codes WHERE id = $1 AND edition_id = $2 RETURNING code', [req.params.id, editions.current().id]);
        if (rows[0]) audit(req, 'promo_delete', `Code ${rows[0].code}`);
        res.redirect('/admin?success=promo_supprime#section-promos');
    } catch (error) {
        console.error('❌ Erreur suppression promo:', error);
        errorLog.record('internal', `Erreur suppression promo — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.post('/settings/billets-banner', isAdmin, async (req, res) => {
    const { banner_fr, banner_en } = req.body;
    await settings.set('billets_banner_fr', banner_fr || '');
    await settings.set('billets_banner_en', banner_en || '');
    audit(req, 'settings_banner', 'Bandeau de la billetterie modifié');
    res.redirect('/admin?success=banner#section-settings');
});

router.post('/settings/restricted-mode', isAdmin, async (req, res) => {
    const { value } = req.body;
    await settings.set('restricted_mode', value === 'true' ? 'true' : 'false');
    audit(req, 'site_state', value === 'true' ? 'Site passé en accès restreint' : 'Site rendu public');
    res.redirect('/admin?success=settings#section-settings');
});

router.get('/security', isAdmin, (req, res) => {
    res.render('security.hbs', { hideNav: true, pageTitle: 'Sécurité' });
});

// Santé des systèmes — dernier run en mémoire (aucun appel externe ici)
router.get('/system-health', isAdmin, (req, res) => {
    res.json(systemHealth.getState());
});

// Run manuel : exécute les 7 checks (Stripe + Brevo inclus, ~2 s)
router.post('/system-health/run', isAdmin, async (req, res) => {
    try {
        await systemHealth.run('manuel');
        res.json(systemHealth.getState());
    } catch (err) {
        console.error('❌ Erreur check systèmes:', err);
        errorLog.record('internal', `Erreur check systèmes — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

// Journal d'authentification : volumes 24 h, IPs en brute force, derniers événements
router.get('/auth-log', isAdmin, (req, res) => {
    res.json({ stats: authLog.stats(), entries: authLog.list(300) });
});

// Investigation IP : agrège tout ce que le serveur sait d'une adresse
router.get('/ip-intel/:ip', isAdmin, (req, res) => {
    const ip = req.params.ip.replace(/^::ffff:/, '');
    const banEntry = banList.list().find(b => b.ip === ip) || null;
    const threat   = threatDetector.list().find(t => t.ip === ip) || null;
    const online   = activeUsers.list().find(v => v.ip === ip) || null;
    const authEntries = authLog.forIp(ip);
    const h24 = Date.now() - 86400000;
    res.json({
        ip,
        banned: banEntry,
        whitelisted: whiteList.isWhitelisted(ip),
        threat,
        online,
        auth: {
            ok24:   authEntries.filter(e => e.event === 'login_ok'   && e.ts > h24).length,
            fail24: authEntries.filter(e => e.event === 'login_fail' && e.ts > h24).length,
            total:  authEntries.length,
            recent: authEntries.slice(0, 10)
        }
    });
});

// Verrouillage d'urgence : coupe le panel, le scanner, les liens de signature et le flux d'agenda (HTTP 423).
// Le déverrouillage passe uniquement par /panic avec la clé : un compte admin compromis
// ne peut pas désarmer depuis le panel.
router.post('/panic/activate', isAdmin, (req, res) => {
    panicMode.activate();
    audit(req, 'panic_activate', 'Verrouillage manuel depuis le Security Center');
    res.json({ ok: true });
});

const MAX_EXPORT = 10000;
const isoDate = ts => (ts ? new Date(ts).toISOString() : '');

// Journaux du Security Center : chaque export est tracé dans l'audit
const EXPORTS = {
    bans: () => ({ rows: banList.list(), fields: [
        { label: 'IP', value: 'ip' }, { label: 'Motif', value: 'reason' }, { label: 'Minutes restantes', value: 'remainingMin' }
    ] }),
    audit: () => ({ rows: auditLog.list(), fields: [
        { label: 'Date', value: r => isoDate(r.ts) }, { label: 'Action', value: 'action' },
        { label: 'Compte', value: 'adminUsername' }, { label: 'Détail', value: 'details' }
    ] }),
    errors: () => ({ rows: errorLog.list(), fields: [
        { label: 'Date', value: r => isoDate(r.ts) }, { label: 'Type', value: 'type' }, { label: 'Message', value: 'message' },
        { label: 'Page', value: 'page' }, { label: 'Résolue', value: r => (r.resolved ? 'oui' : 'non') }
    ] }),
    auth: () => ({ rows: authLog.list(MAX_EXPORT), fields: [
        { label: 'Date', value: r => isoDate(r.ts) }, { label: 'Événement', value: 'event' }, { label: 'IP', value: 'ip' },
        { label: 'Compte', value: 'username' }, { label: 'Détail', value: 'detail' }
    ] }),
};

// Une ligne par billet valide de l'édition courante : la personne qui entre, pas forcément l'acheteur
router.get('/export/entrees', isAdmin, recentAuth, async (req, res) => {
    try {
        const { rows } = await db.query(`
            SELECT b.nom AS type_billet,
                   b.type AS categorie,
                   COALESCE(be.beneficiaire, u.full_name, u.username, '') AS beneficiaire,
                   COALESCE(be.email, u.email, '') AS email,
                   CASE WHEN ${PAYANT} THEN COALESCE(be.price_paid, b.prix) ELSE 0 END AS prix_paye,
                   CASE WHEN be.user_id IS NULL THEN 'sans compte' ELSE 'compte' END AS source,
                   TO_CHAR(${local('be.created_at')}, 'DD/MM/YYYY HH24:MI') AS date_achat,
                   CASE WHEN be.utilise THEN 'oui' ELSE 'non' END AS entre,
                   TO_CHAR(${local('be.utilise_date')}, 'DD/MM/YYYY HH24:MI:SS') AS heure_arrivee
            FROM billets_emis be
            JOIN billets b ON b.id = be.billet_id
            LEFT JOIN users u ON u.id = be.user_id
            WHERE b.edition_id = $1 AND be.rembourse_at IS NULL
            ORDER BY be.utilise_date ASC NULLS LAST, be.created_at ASC
        `, [editions.current().id]);
        audit(req, 'export', `Export CSV « entrées » (${rows.length} lignes)`);
        sendCsv(res, 'entrees', [
            { label: 'Type de billet', value: 'type_billet' },
            { label: 'Catégorie', value: 'categorie' },
            { label: 'Bénéficiaire', value: 'beneficiaire' },
            { label: 'Email', value: 'email' },
            { label: 'Prix payé (€)', value: 'prix_paye' },
            { label: 'Source', value: 'source' },
            { label: "Date d'achat", value: 'date_achat' },
            { label: 'Entré', value: 'entre' },
            { label: "Heure d'arrivée", value: 'heure_arrivee' }
        ], rows);
    } catch (err) {
        console.error('❌ Erreur export entrées:', err);
        errorLog.record('internal', `Erreur export entrées — ${err.message || err}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Les journaux d'authentification et d'audit nomment des comptes, des emails et des IP liées
// à une personne : identité confirmée. Bannissements et erreurs restent techniques.
const EXPORTS_NOMINATIFS = new Set(['auth', 'audit']);
const recentAuthIfNominatif = (req, res, next) => (EXPORTS_NOMINATIFS.has(req.params.what) ? recentAuth(req, res, next) : next());

router.get('/export/:what', isAdmin, recentAuthIfNominatif, (req, res) => {
    const make = Object.hasOwn(EXPORTS, req.params.what) ? EXPORTS[req.params.what] : null;
    if (!make) return res.status(404).send('Export inconnu.');
    try {
        const { rows, fields } = make();
        audit(req, 'export', `Export CSV « ${req.params.what} » (${rows.length} lignes)`);
        sendCsv(res, req.params.what, fields, rows);
    } catch (err) {
        console.error('❌ Erreur export CSV:', err);
        errorLog.record('internal', `Erreur export CSV — ${err.message || err}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Dashboard Jour J — supervision des entrées en direct
router.get('/jourj', isAdmin, (req, res) => {
    res.render('jourj.hbs', { hideNav: true, pageTitle: 'Entrées en direct' });
});

// ?hours=24 : le Security Center n'affiche que les dernières 24 h (l'export reste complet)
router.get('/errors', isAdmin, (req, res) => {
    const hours = Math.min(parseInt(req.query.hours, 10) || 0, 24 * 30);
    const since = hours > 0 ? Date.now() - hours * 3600000 : 0;
    res.json(since ? errorLog.list().filter(e => e.ts > since) : errorLog.list());
});

router.post('/errors/resolve', isAdmin, (req, res) => {
    const ts = parseInt(req.body.ts, 10);
    if (!ts) return res.status(400).json({ error: 'Erreur introuvable.' });
    const entry = errorLog.list().find(e => e.ts === ts);
    errorLog.resolveError(ts);
    audit(req, 'error_resolve', `Erreur marquée résolue${entry ? ` : ${entry.type} — ${String(entry.message || '').slice(0, 120)}` : ` (${ts})`}`);
    res.json({ ok: true });
});

router.get('/visit-stats', isAdmin, (req, res) => {
    res.json(visitLog.getStats());
});

// SSE — alertes temps réel
router.get('/threat-stream', isAdmin, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    // no-transform : le middleware compression laisse ce flux intact, sinon les événements
    // resteraient dans le tampon gzip
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const write = chunk => {
        res.write(chunk);
        if (typeof res.flush === 'function') res.flush();
    };
    const send = (data) => write(`data: ${JSON.stringify(data)}\n\n`);
    const sendError = (entry) => write(`data: ${JSON.stringify({ type: 'app_error', entry })}\n\n`);
    const sendScan  = (entry) => write(`data: ${JSON.stringify({ type: 'scan_live', entry })}\n\n`);
    threatDetector.onAlert(send);
    errorLog.on(sendError);
    scanFeed.on(sendScan);

    // Le Security Center demande aussi la présence : elle n'est envoyée que si elle a changé
    let presenceTimer = null;
    if (req.query.presence === '1') {
        let last = '';
        const pushPresence = () => {
            const visitors = onlineVisitors();
            const signature = JSON.stringify(visitors.map(v => [v.ip, v.username, v.pages[0] && v.pages[0].path]));
            if (signature === last) return;
            last = signature;
            write(`data: ${JSON.stringify({ type: 'presence', visitors })}\n\n`);
        };
        pushPresence();
        presenceTimer = setInterval(pushPresence, 5000);
    }

    const keepAlive = setInterval(() => write(': ping\n\n'), 25000);
    req.on('close', () => {
        clearInterval(keepAlive);
        clearInterval(presenceTimer);
        threatDetector.offAlert(send);
        errorLog.off(sendError);
        scanFeed.off(sendScan);
    });
});

// Stats de scan pour le dashboard Jour J
router.get('/scan-stats', isAdmin, async (req, res) => {
    try {
        res.json(await scanStats.live(db));
    } catch (err) {
        console.error('❌ Erreur scan-stats:', err);
        errorLog.record('internal', `Erreur scan-stats — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

// Statistiques détaillées (KPIs, affluence horaire) du dashboard Jour J
router.get('/scan-stats/report', isAdmin, async (req, res) => {
    try {
        res.json(await scanStats.report(db));
    } catch (err) {
        console.error('❌ Erreur scan-stats report:', err);
        errorLog.record('internal', `Erreur scan-stats report — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

// Journal d'audit des actions admin
router.get('/audit-log', isAdmin, (req, res) => {
    res.json(auditLog.list());
});

router.post('/ban', isAdmin, (req, res) => {
    const { ip, duration, reason } = req.body;
    if (!ip) return res.status(400).json({ error: 'Adresse IP manquante.' });
    const durations = { '15m': 15*60000, '1h': 60*60000, '6h': 6*60*60000, '24h': 24*60*60000, 'perm': null };
    const ms = durations[duration] !== undefined ? durations[duration] : 60*60000;
    banList.ban(ip, ms, reason || 'Manuel');
    audit(req, 'ip_ban', `${ip} — ${duration || '1h'} — ${reason || 'Manuel'}`);
    activeUsers.remove(ip);
    res.json({ ok: true });
});

router.post('/unban/:ip', isAdmin, (req, res) => {
    banList.unban(req.params.ip);
    audit(req, 'ip_unban', req.params.ip);
    res.json({ ok: true });
});

router.get('/bans', isAdmin, (req, res) => {
    res.json(banList.list());
});

router.get('/threats', isAdmin, (req, res) => {
    const now = Date.now();
    const list = threatDetector.list().map(({ ip, entry, types }) => ({
        ip: ip.replace(/^::ffff:/, ''),
        types,
        signals: entry.signals.slice(-10).reverse().map(s => ({
            type: s.type,
            detail: s.detail,
            ago: Math.round((now - s.ts) / 1000)
        })),
        firstSeen: Math.round((now - entry.firstSeen) / 60000)
    }));
    res.json(list);
});

function onlineVisitors() {
    const now = Date.now();
    return activeUsers.list().map(v => ({
        ip: v.ip.replace(/^::ffff:/, ''),
        username: v.user ? v.user.username : null,
        role: v.user ? v.user.role : null,
        lastSeen: Math.round((now - v.lastSeen) / 1000),
        pages: (v.pages || []).map(p => ({
            path: p.path,
            ago: Math.round((now - p.ts) / 1000)
        })).reverse()
    }));
}

router.get('/online-users', isAdmin, (req, res) => res.json(onlineVisitors()));

router.get('/download/:code', isAdmin, async (req, res) => {
    try {
        const { rows } = await db.query('SELECT pdf_path FROM billets_emis WHERE code_unique = $1', [req.params.code]);
        if (!rows[0]) return res.status(404).send('Billet introuvable.');
        const pdfPath = rows[0].pdf_path;
        if (!pdfPath || !pdfPath.startsWith('/files/tickets/') || !/^\/files\/tickets\/[\w.\-]+\.pdf$/.test(pdfPath)) {
            return res.status(400).send('Chemin de fichier invalide.');
        }
        return res.redirect(pdfPath);
    } catch (err) {
        console.error('❌ Erreur téléchargement admin:', err);
        errorLog.record('internal', `Erreur téléchargement admin — ${err.message || err}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.get('/check-email', isAdmin, async (req, res) => {
    const { email } = req.query;
    if (!email) return res.json({ found: false });
    try {
        const { rows } = await db.query('SELECT id, username FROM users WHERE email = $1', [email.trim()]);
        if (rows[0]) return res.json({ found: true, username: rows[0].username });
        return res.json({ found: false });
    } catch (err) {
        return res.json({ found: false });
    }
});

router.get('/whitelist', isAdmin, (req, res) => {
    res.json(whiteList.list());
});

router.post('/whitelist/add', isAdmin, (req, res) => {
    const { ip } = req.body;
    if (!ip) return res.status(400).json({ error: 'Adresse IP manquante.' });
    whiteList.add(ip.trim());
    audit(req, 'whitelist_add', ip.trim());
    res.json({ ok: true });
});

router.post('/whitelist/remove/:ip', isAdmin, (req, res) => {
    whiteList.remove(req.params.ip);
    audit(req, 'whitelist_remove', req.params.ip);
    res.json({ ok: true });
});

// ── Modèles de billets « autre » (partagés entre admins) ──
// Limite étendue : les modèles embarquent des images en dataURL
const templatesJson = express.json({ limit: '10mb' });

router.get('/ticket-templates', isAdmin, async (req, res) => {
    try {
        const { rows } = await db.query('SELECT id, name, data FROM ticket_templates ORDER BY name ASC');
        res.json(rows);
    } catch (err) {
        console.error('❌ Erreur liste modèles billets:', err);
        errorLog.record('internal', `Erreur liste modèles billets — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

router.post('/ticket-templates', isAdmin, templatesJson, async (req, res) => {
    const { id, name, data } = req.body || {};
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nom du modèle requis.' });
    try {
        if (id) {
            const { rows } = await db.query(
                'UPDATE ticket_templates SET name = $1, data = $2, updated_at = NOW() WHERE id = $3 RETURNING id',
                [name.trim(), data || {}, parseInt(id, 10)]
            );
            if (!rows[0]) return res.status(404).json({ error: 'Modèle introuvable.' });
            audit(req, 'template_edit', `Modèle de billet « ${name.trim()} » modifié`);
            return res.json({ ok: true, id: rows[0].id });
        }
        const { rows } = await db.query(
            'INSERT INTO ticket_templates (name, data) VALUES ($1, $2) RETURNING id',
            [name.trim(), data || {}]
        );
        audit(req, 'template_add', `Modèle de billet « ${name.trim()} » créé`);
        res.json({ ok: true, id: rows[0].id });
    } catch (err) {
        console.error('❌ Erreur sauvegarde modèle billet:', err);
        errorLog.record('internal', `Erreur sauvegarde modèle billet — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

router.delete('/ticket-templates/:id', isAdmin, async (req, res) => {
    try {
        const { rows } = await db.query('DELETE FROM ticket_templates WHERE id = $1 RETURNING name', [parseInt(req.params.id, 10)]);
        if (rows[0]) audit(req, 'template_delete', `Modèle de billet « ${rows[0].name} » supprimé`);
        res.json({ ok: true });
    } catch (err) {
        console.error('❌ Erreur suppression modèle billet:', err);
        errorLog.record('internal', `Erreur suppression modèle billet — ${err.message || err}`, req.originalUrl);
        res.status(500).json({ error: 'Action impossible. Le détail figure dans le journal des erreurs.' });
    }
});

// Exports des listes : mêmes filtres que l'écran
router.get('/export', isAdmin, recentAuth, async (req, res) => {
    const { params, from } = billetsFilter(req.query, editions.selected(req).id);
    try {
        const { rows } = await db.query(`SELECT ${BILLET_COLUMNS} ${from} ORDER BY be.created_at DESC LIMIT ${MAX_EXPORT}`, params);
        audit(req, 'export', `Export CSV « billets » (${rows.length} lignes)`);
        sendCsv(res, 'billets', [
            { label: 'Nom', value: 'nom' },
            { label: 'Pseudo', value: 'username' },
            { label: 'Email', value: 'email' },
            { label: 'Téléphone', value: 'phone' },
            { label: 'Billet', value: 'billet' },
            { label: 'Prix payé (€)', value: 'prix_paye' },
            { label: 'Code promo', value: 'promo_code' },
            { label: "Date d'achat", value: 'date_achat' },
            { label: 'Entré le', value: 'utilise_fmt' },
            { label: 'Remboursé le', value: 'rembourse_fmt' },
            { label: 'Montant remboursé (€)', value: 'rembourse_montant' },
            { label: 'Référence paiement', value: 'stripe_session_id' }
        ], rows);
    } catch (error) {
        console.error('❌ Erreur export CSV:', error);
        errorLog.record('internal', `Erreur export CSV — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.get('/export-comptes', isAdmin, recentAuth, async (req, res) => {
    const { params, whereSql } = usersFilter(req.query);
    try {
        const { rows } = await db.query(
            `SELECT COALESCE(full_name, '') AS full_name, username, email, phone, role,
                    CASE WHEN newsletter THEN 'oui' ELSE 'non' END AS newsletter
             FROM users ${whereSql} ORDER BY id LIMIT ${MAX_EXPORT}`,
            params
        );
        audit(req, 'export', `Export CSV « comptes »${req.query.newsletter ? ' abonnés newsletter' : ''} (${rows.length} lignes)`);
        sendCsv(res, req.query.newsletter ? 'newsletter' : 'comptes', [
            { label: 'Nom', value: 'full_name' },
            { label: 'Pseudo', value: 'username' },
            { label: 'Email', value: 'email' },
            { label: 'Téléphone', value: 'phone' },
            { label: 'Rôle', value: 'role' },
            { label: 'Newsletter', value: 'newsletter' }
        ], rows);
    } catch (error) {
        console.error('❌ Erreur export comptes:', error);
        errorLog.record('internal', `Erreur export comptes — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

router.get('/export-promos', isAdmin, recentAuth, async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT code, discount_type, discount_value, max_uses, uses_count, TO_CHAR(expires_at, 'DD/MM/YYYY HH24:MI') AS expiration
             FROM promo_codes WHERE edition_id = $1 ORDER BY created_at DESC`,
            [editions.selected(req).id]
        );
        audit(req, 'export', `Export CSV « codes promo » (${rows.length} lignes)`);
        sendCsv(res, 'codes_promo', [
            { label: 'Code', value: 'code' },
            { label: 'Type', value: r => (r.discount_type === 'percent' ? 'pourcentage' : 'montant fixe') },
            { label: 'Valeur', value: 'discount_value' },
            { label: 'Utilisations maximum', value: 'max_uses' },
            { label: 'Utilisations', value: 'uses_count' },
            { label: 'Expiration', value: 'expiration' }
        ], rows);
    } catch (error) {
        console.error('❌ Erreur export promos:', error);
        errorLog.record('internal', `Erreur export promos — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

module.exports = router;
