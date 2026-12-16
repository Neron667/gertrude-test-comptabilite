// Gestion du panel : éditions, finances, galerie, équipe, profil et recherche.
const express = require('express');
const errorLog = require('../utils/errorLog');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const db = require('../app');
const isAdmin = require('../middlewares/isAdmin');
const isFinance = require('../middlewares/isFinance');
const auditLog = require('../utils/auditLog');
const editions = require('../utils/editions');
const campaigns = require('../utils/campaigns');
const galleryStore = require('../utils/galleryStore');
const sendEmail = require('../utils/sendEmail');
const { normalizeIban, isValidIban, formatIban, maskIban } = require('../utils/iban');
const settings = require('../config/settings');
const { analyzeEdition } = require('../utils/editionAnalysis');
const { buildWorkbook } = require('../utils/editionWorkbook');
const { bilanEdition, ventesLignes } = require('../utils/bilanEdition');
const { buildBilanWorkbook } = require('../utils/bilanWorkbook');

const { sendCsv } = require('../utils/csvSafe');
const { PAYANT } = require('../utils/ventes');
const twoFactor = require('../utils/twoFactor');
const recentAuth = require('../middlewares/recentAuth');
const authEmails = require('../utils/authEmails');
const sessionRoles = require('../utils/sessionRoles');
const Users = require('../models/Users');

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const likePattern = term => '%' + String(term).replace(/[\\%_]/g, '\\$&') + '%';

// ── Éditions ──
router.post('/editions/select', (req, res, next) => {
    if (!req.user || !(req.user.is_admin || req.user.is_treasurer)) return isAdmin(req, res, next);
    const wanted = parseInt(req.body.id, 10);
    if (editions.list().some(e => e.id === wanted)) req.session.adminEditionId = wanted;
    const back = String(req.body.back || '');
    res.redirect(303, /^\/(?![\/\\])[^\\\x00-\x1f]*$/.test(back) ? back : '/admin');
});

// Par défaut sans nom ni contact : le comportement s'analyse sans données nominatives.
router.get('/editions/:id(\\d+)/export', isAdmin, async (req, res, next) => {
    try {
        const analysis = await analyzeEdition(db, req.params.id);
        if (!analysis) return next();
        const withPersonalData = req.query.contenu === 'complet';
        // Noms, emails et téléphones : identité prouvée récemment exigée
        if (withPersonalData && !recentAuth.isRecent(req)) return recentAuth(req, res, next);
        const slug = analysis.edition.nom.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
        const fileName = `${slug}-${withPersonalData ? 'donnees-nominatives' : 'analyse'}.xlsx`;
        audit(req, 'edition_export', `${analysis.edition.nom}, ${withPersonalData ? 'données nominatives' : 'analyse pseudonymisée'}, ${analysis.core.tickets.length} billets`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        await buildWorkbook(analysis, { withPersonalData }).xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('❌ Export édition:', error);
        if (res.headersSent) return res.destroy();
        next(error);
    }
});

function editionFields(body) {
    const annee = parseInt(body.annee, 10);
    const nom = String(body.nom || '').trim();
    if (!nom || !annee) return { error: 'Le nom et l\'année sont requis.' };
    return { nom, annee, date: body.date_event || null, lieu: String(body.lieu || '').trim() || null };
}

router.post('/editions/:id(\\d+)/edit', isAdmin, async (req, res) => {
    const f = editionFields(req.body);
    if (f.error) return res.status(400).send(f.error);
    try {
        await db.query('UPDATE editions SET nom = $2, annee = $3, date_event = $4, lieu = $5 WHERE id = $1', [req.params.id, f.nom, f.annee, f.date, f.lieu]);
        await editions.refresh();
        audit(req, 'edition_edit', f.nom);
        res.redirect('/admin?success=edition_modifiee#section-settings');
    } catch (error) {
        console.error('❌ Erreur édition:', error);
        errorLog.record('internal', `Erreur édition — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Prépare l'édition suivante : comptes, sponsors et contacts sont conservés, les types de billets
// sont recopiés désactivés, et la billetterie comme le scanner basculent sur la nouvelle édition.
router.post('/editions/next', isAdmin, async (req, res) => {
    const f = editionFields(req.body);
    if (f.error) return res.status(400).send(f.error);
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const previous = editions.current();
        await client.query('UPDATE editions SET courante = false WHERE courante');
        const { rows: [created] } = await client.query(
            'INSERT INTO editions (nom, annee, date_event, lieu, courante) VALUES ($1, $2, $3, $4, true) RETURNING id',
            [f.nom, f.annee, f.date, f.lieu]
        );
        if (req.body.copier_types && previous.id) {
            await client.query(
                `INSERT INTO billets (nom, prix, description, actif, photo_gallery, type, stock, ordre, edition_id)
                 SELECT nom, prix, description, false, photo_gallery, type, stock, ordre, $1 FROM billets WHERE edition_id = $2`,
                [created.id, previous.id]
            );
        }
        // Les partenaires acquis (accord ou payé) sont reconduits « À contacter » ; leur suivi passé reste sur l'ancienne édition
        let sponsorsReconduits = 0;
        if (previous.id) {
            const reconduits = await client.query(
                `WITH reconduits AS (
                     INSERT INTO sponsor_editions (fiche_id, edition_id, statut)
                     SELECT fiche_id, $1, 'a_contacter' FROM sponsor_editions WHERE edition_id = $2 AND statut IN ('accord', 'paye')
                     ON CONFLICT (fiche_id, edition_id) DO NOTHING
                     RETURNING fiche_id
                 )
                 INSERT INTO sponsor_activites (fiche_id, type, auteur_id, auteur_nom, detail)
                 SELECT fiche_id, 'modification', $3, $4, $5 FROM reconduits`,
                [created.id, previous.id, req.user.id, req.user.displayName || req.user.username, `Reconduit dans l'édition ${f.nom}, à contacter`]
            );
            sponsorsReconduits = reconduits.rowCount;
        }
        await client.query('COMMIT');
        await editions.refresh();
        delete req.session.adminEditionId;
        audit(req, 'edition_next', `${previous.nom} → ${f.nom}, ${sponsorsReconduits} sponsor${sponsorsReconduits > 1 ? 's' : ''} reconduit${sponsorsReconduits > 1 ? 's' : ''}`);
        res.redirect('/admin?success=edition_creee#section-settings');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('❌ Erreur nouvelle édition:', error);
        res.status(500).send('Impossible de créer l\'édition. Rien n\'a été modifié.');
    } finally {
        client.release();
    }
});

// Revenir en arrière reste possible : la courante est un simple drapeau
router.post('/editions/:id(\\d+)/courante', isAdmin, async (req, res) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('UPDATE editions SET courante = false WHERE courante');
        const { rowCount } = await client.query('UPDATE editions SET courante = true WHERE id = $1', [req.params.id]);
        if (!rowCount) throw new Error('édition inconnue');
        await client.query('COMMIT');
        await editions.refresh();
        delete req.session.adminEditionId;
        audit(req, 'edition_courante', editions.current().nom);
        res.redirect('/admin?success=edition_courante#section-settings');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('❌ Erreur édition courante:', error);
        res.status(500).send('Impossible de changer l\'édition courante.');
    } finally {
        client.release();
    }
});

// ── Finances ──
const money = n => Number(n).toLocaleString('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function financeData(editionId) {
    const [totaux, parType, parPromo] = await Promise.all([
        db.query(
            `SELECT COUNT(*) FILTER (WHERE ${PAYANT})::int AS billets,
                    COALESCE(SUM(COALESCE(be.price_paid, b.prix)) FILTER (WHERE ${PAYANT}), 0)::float AS brut,
                    COUNT(be.rembourse_at) FILTER (WHERE ${PAYANT})::int AS rembourses,
                    COALESCE(SUM(be.rembourse_montant) FILTER (WHERE ${PAYANT}), 0)::float AS rembourse,
                    COUNT(DISTINCT be.stripe_session_id) FILTER (WHERE ${PAYANT})::int AS commandes,
                    COUNT(*) FILTER (WHERE NOT ${PAYANT})::int AS offerts
             FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE b.edition_id = $1`,
            [editionId]
        ),
        db.query(
            `SELECT b.nom,
                    COUNT(*) FILTER (WHERE ${PAYANT})::int AS billets,
                    COALESCE(SUM(COALESCE(be.price_paid, b.prix)) FILTER (WHERE ${PAYANT}), 0)::float AS brut,
                    COALESCE(SUM(be.rembourse_montant) FILTER (WHERE ${PAYANT}), 0)::float AS rembourse,
                    COUNT(*) FILTER (WHERE NOT ${PAYANT})::int AS offerts
             FROM billets_emis be JOIN billets b ON b.id = be.billet_id
             WHERE b.edition_id = $1 GROUP BY b.nom ORDER BY brut DESC`,
            [editionId]
        ),
        db.query(
            `SELECT be.promo_code AS code, COUNT(*)::int AS billets,
                    COALESCE(SUM(COALESCE(be.price_paid, b.prix)) FILTER (WHERE ${PAYANT}), 0)::float AS encaisse,
                    COALESCE(SUM(b.prix - COALESCE(be.price_paid, b.prix)), 0)::float AS remise
             FROM billets_emis be JOIN billets b ON b.id = be.billet_id
             WHERE b.edition_id = $1 AND be.promo_code IS NOT NULL AND be.promo_code <> ''
             GROUP BY be.promo_code ORDER BY billets DESC`,
            [editionId]
        )
    ]);
    const t = totaux.rows[0];
    return {
        ...t,
        commandesFmt: t.commandes.toLocaleString('fr-BE'),
        billetsFmt: t.billets.toLocaleString('fr-BE'),
        net: t.brut - t.rembourse,
        brutFmt: money(t.brut),
        rembourseFmt: money(t.rembourse),
        netFmt: money(t.brut - t.rembourse),
        parType: parType.rows.map(r => ({ ...r, brutFmt: money(r.brut), rembourseFmt: money(r.rembourse), netFmt: money(r.brut - r.rembourse) })),
        parPromo: parPromo.rows.map(r => ({ ...r, encaisseFmt: money(r.encaisse), remiseFmt: money(r.remise) }))
    };
}

// Compte de résultat affiché : chaque montant est aussi formaté pour la vue
function presentBilan(bilan) {
    const fmt = values => ({ ...values, realiseFmt: money(values.realise), aVenirFmt: money(values.aVenir), previsionFmt: money(values.realise + values.aVenir) });
    const negative = values => ({ realise: -values.realise, aVenir: -values.aVenir });
    return {
        ...bilan,
        billetterie: fmt(bilan.lignes.billetterie),
        sponsors: fmt(bilan.lignes.sponsors),
        paiements: fmt(bilan.lignes.paiements),
        depenses: fmt(negative(bilan.lignes.depenses)),
        recettes: fmt(bilan.recettes),
        solde: { ...fmt(bilan.solde), negatif: bilan.solde.realise < 0, previsionNegative: bilan.solde.prevision < 0 },
        depensesRembourseesFmt: money(bilan.lignes.depenses.realise)
    };
}

router.get('/finances', isFinance, async (req, res) => {
    try {
        const editionId = editions.selected(req).id;
        const [billetterie, bilan] = await Promise.all([financeData(editionId), bilanEdition(db, editionId)]);
        res.render('finances.hbs', { hideNav: true, pageTitle: 'Finances', ...billetterie, bilan: presentBilan(bilan) });
    } catch (error) {
        console.error('❌ Erreur finances:', error);
        res.status(500).render('error.hbs', { errorCode: '500', errorTitle: 'Erreur', errorMessage: 'Impossible de charger les finances.' });
    }
});

// Classeur complet de l'édition : bilan, billetterie, sponsors, demandes de paiement et notes de frais
router.get('/finances/bilan', isFinance, async (req, res) => {
    const edition = editions.selected(req);
    try {
        const [bilan, ventes, billetterie] = await Promise.all([bilanEdition(db, edition.id), ventesLignes(db, edition.id), financeData(edition.id)]);
        const workbook = buildBilanWorkbook({ edition, bilan, ventes, parType: billetterie.parType });
        audit(req, 'export', `Bilan « ${edition.nom} » (${ventes.length} ventes, ${bilan.details.sponsors.length} sponsors, ${bilan.details.paiements.length} demandes de paiement, ${bilan.details.depenses.length} notes de frais)`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="gertrude_bilan_${edition.annee}.xlsx"`);
        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('❌ Erreur bilan:', error);
        errorLog.record('internal', `Erreur bilan — ${error.message || error}`, req.originalUrl);
        if (res.headersSent) return res.destroy();
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// Les mêmes ventes que l'onglet Billetterie du bilan, au format d'import d'un logiciel comptable
router.get('/finances/export', isFinance, async (req, res) => {
    const edition = editions.selected(req);
    try {
        const rows = await ventesLignes(db, edition.id);
        audit(req, 'export', `Export comptable « ${edition.nom} » (${rows.length} lignes)`);
        sendCsv(res, `gertrude_comptabilite_${edition.annee}.csv`, [
            { label: 'Date', value: 'date' },
            { label: 'Référence paiement', value: 'reference' },
            { label: 'Billet', value: 'billet' },
            { label: 'Montant encaissé (€)', value: 'montant' },
            { label: 'Code promo', value: 'promo' },
            { label: 'Remboursé (€)', value: 'rembourse' },
            { label: 'Remboursé le', value: 'rembourse_le' },
            { label: 'Référence remboursement', value: 'reference_remboursement' }
        ], rows);
    } catch (error) {
        console.error('❌ Erreur export comptable:', error);
        errorLog.record('internal', `Erreur export comptable — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

// ── Galerie ──
const galleryUpload = multer({
    dest: path.join(os.tmpdir(), 'gf-galerie'),
    limits: { fileSize: 30 * 1024 * 1024, files: 40 },
    fileFilter: (_req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype))
});

router.get('/api/galerie', isAdmin, (req, res) => {
    const year = parseInt(req.query.annee, 10);
    if (!year) return res.status(400).json({ error: 'Année manquante.' });
    const manifest = galleryStore.read(year);
    res.json({
        annee: year,
        photos: manifest.photos.map(p => ({ name: p.name, url: `/files/galerie/${year}/${manifest.widths[0]}/${encodeURIComponent(p.name)}` }))
    });
});

router.post('/galerie/:annee(\\d{4})/photos', isAdmin, galleryUpload.array('photos', 40), async (req, res) => {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'Aucune image valide (JPEG, PNG ou WebP).' });
    let ajoutees = 0;
    const echecs = [];
    for (const file of files) {
        try {
            await galleryStore.addPhoto(req.params.annee, file.path, file.originalname);
            ajoutees++;
        } catch {
            echecs.push(file.originalname);
        } finally {
            fs.rm(file.path, { force: true }, () => {});
        }
    }
    audit(req, 'galerie_add', `${ajoutees} photo${ajoutees > 1 ? 's' : ''} ajoutée${ajoutees > 1 ? 's' : ''} à ${req.params.annee}`);
    res.json({ ok: true, ajoutees, echecs });
});

router.delete('/galerie/:annee(\\d{4})/photos/:name', isAdmin, (req, res) => {
    if (!galleryStore.removePhoto(req.params.annee, req.params.name)) return res.status(404).json({ error: 'Photo introuvable.' });
    audit(req, 'galerie_delete', `${req.params.name} (${req.params.annee})`);
    res.json({ ok: true });
});

// ── Équipe ──
const TEAM_ROLES = ['admin', 'tresorier', 'scanner', 'tester'];

router.post('/equipe/inviter', isAdmin, recentAuth, async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const role = req.body.role;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Adresse email invalide.' });
    if (!TEAM_ROLES.includes(role)) return res.status(400).json({ error: 'Rôle inconnu.' });
    try {
        const { rows: [existing] } = await db.query('SELECT id, username, full_name, email FROM users WHERE LOWER(email) = $1', [email]);
        if (existing) {
            const result = await Users.setRole(existing.id, role);
            if (result === 'dernier_admin') return res.status(409).json({ error: 'Impossible de retirer le dernier administrateur.' });
            if (result === 'absent') return res.status(404).json({ error: 'Compte introuvable.' });
            sessionRoles.forget(existing.id);
            audit(req, 'user_role_change', `Invitation : ${existing.username} → ${role}`);
            // La personne est prévenue : un rôle ne s'ajoute pas à son insu
            const ROLE_LABELS = { admin: 'Administrateur', tresorier: 'Trésorier', scanner: 'Scanner', tester: 'Testeur' };
            authEmails.roleGranted(existing, ROLE_LABELS[role], req.user.displayName || req.user.username);
            return res.json({ ok: true, existing: true });
        }
        const token = crypto.randomBytes(32).toString('hex');
        await db.query(
            `INSERT INTO invitations (email, role, token_hash, created_by, expires_at) VALUES ($1, $2, $3, $4, NOW() + INTERVAL '7 days')`,
            [email, role, crypto.createHash('sha256').update(token).digest('hex'), req.session.username]
        );
        const url = `${baseUrl()}/auth/register?invite=${token}&email=${encodeURIComponent(email)}`;
        audit(req, 'user_invite', `${email} → ${role}`);
        try {
            await sendEmail(email, 'Rejoins l\'équipe du Gertrude Festival', `Crée ton compte pour rejoindre l'équipe : ${url}`, [],
                campaigns.renderHtml({ sujet: 'Rejoins l\'équipe', message: `L'équipe du Gertrude Festival t'invite à la rejoindre.\n\nCrée ton compte avec ce lien, valable 7 jours :\n${url}`, baseUrl: baseUrl() }));
            res.json({ ok: true });
        } catch {
            // L'email a échoué, mais l'invitation existe : le lien peut être transmis à la main
            res.json({ ok: true, emailError: true, url });
        }
    } catch (error) {
        console.error('❌ Erreur invitation:', error);
        res.status(500).json({ error: 'Impossible de créer l\'invitation.' });
    }
});

// ── Coordonnées bancaires de l'ASBL, proposées par défaut dans les demandes de paiement ──
router.get('/api/asbl-compte', isAdmin, async (req, res) => {
    const [iban, beneficiaire] = await Promise.all([settings.get('asbl_iban'), settings.get('asbl_beneficiaire')]);
    res.json({ iban: formatIban(iban), beneficiaire: beneficiaire || '' });
});

router.post('/settings/asbl-compte', isAdmin, recentAuth, async (req, res) => {
    const iban = normalizeIban(req.body.iban);
    const beneficiaire = String(req.body.beneficiaire || '').trim().slice(0, 200);
    if (!beneficiaire) return res.status(400).json({ error: 'Bénéficiaire obligatoire.' });
    if (!isValidIban(iban)) return res.status(400).json({ error: 'IBAN invalide.' });
    try {
        const [oldIban, oldBeneficiaire] = await Promise.all([settings.get('asbl_iban'), settings.get('asbl_beneficiaire')]);
        if (iban === normalizeIban(oldIban) && beneficiaire === (oldBeneficiaire || '')) return res.json({ ok: true, unchanged: true });
        await settings.set('asbl_iban', iban);
        await settings.set('asbl_beneficiaire', beneficiaire);
        audit(req, 'asbl_iban', `IBAN ${maskIban(normalizeIban(oldIban))} → ${maskIban(iban)}, bénéficiaire ${oldBeneficiaire || 'aucun'} → ${beneficiaire}`);
        res.json({ ok: true, iban: formatIban(iban), beneficiaire });
    } catch (error) {
        console.error('❌ Erreur IBAN de l\'ASBL:', error);
        res.status(500).json({ error: 'Enregistrement impossible.' });
    }
});

// ── Profil et double authentification ──
const canUseProfile = (req, res, next) => isFinance(req, res, next);

router.get('/profil', canUseProfile, async (req, res) => {
    const { rows: [user] } = await db.query('SELECT username, email, COALESCE(full_name, \'\') AS full_name, totp_enabled, COALESCE(array_length(totp_recovery, 1), 0) AS recovery FROM users WHERE id = $1', [req.session.userId]);
    const { rows: [account] } = await db.query('SELECT iban, iban_titulaire FROM users WHERE id = $1', [req.session.userId]);
    res.render('profil.hbs', {
        hideNav: true,
        pageTitle: 'Mon profil',
        profil: user,
        compteIban: formatIban(account.iban),
        compteTitulaire: account.iban_titulaire || req.user.displayName || ''
    });
});

const twoFactorMessage = error => ({
    expired: 'Activation expirée. Recommencer.',
    code: 'Code incorrect. Vérifier l\'heure du téléphone.',
    already: 'La double authentification est déjà active. La désactiver avant d\'en configurer une nouvelle.',
    password: 'Mot de passe incorrect.'
}[error.message] || 'Erreur interne.');

router.post('/profil/2fa/start', canUseProfile, async (req, res) => {
    res.json(await twoFactor.start(req.session));
});

router.post('/profil/2fa/confirm', canUseProfile, async (req, res) => {
    try {
        const codes = await twoFactor.confirm(req.session, req.body.code);
        audit(req, '2fa_on', 'Double authentification activée');
        res.json({ ok: true, codes });
    } catch (error) {
        if (!(error instanceof twoFactor.TwoFactorError)) throw error;
        res.status(400).json({ error: twoFactorMessage(error) });
    }
});

router.post('/profil/2fa/disable', canUseProfile, async (req, res) => {
    try {
        await twoFactor.disable(req.session.userId, req.body.code, req.body.password);
        audit(req, '2fa_off', 'Double authentification désactivée');
        res.json({ ok: true });
    } catch (error) {
        if (!(error instanceof twoFactor.TwoFactorError)) throw error;
        res.status(400).json({ error: twoFactorMessage(error) });
    }
});

// ── Notifications ──
router.get('/api/notifications', isFinance, async (req, res) => {
    try {
        res.json(await require('../utils/panelNotifications').forUser(req.user));
    } catch (error) {
        console.error('❌ Erreur notifications:', error);
        res.status(500).json({ error: 'Notifications indisponibles.' });
    }
});

// ── Recherche globale (Ctrl+K) ──
router.get('/api/search', isAdmin, async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json({ results: [] });
    const pattern = likePattern(q);
    const edition = editions.selected(req).id;
    try {
        const [comptes, billets, promos, artistes, fiches] = await Promise.all([
            db.query(`SELECT id, COALESCE(NULLIF(full_name, ''), username) AS label, email FROM users
                      WHERE full_name ILIKE $1 OR username ILIKE $1 OR email ILIKE $1 ORDER BY id LIMIT 5`, [pattern]),
            db.query(`SELECT be.id, be.user_id, be.code_unique, COALESCE(be.beneficiaire, u.full_name, u.username, 'Billet') AS label, b.nom AS billet
                      FROM billets_emis be JOIN billets b ON b.id = be.billet_id LEFT JOIN users u ON u.id = be.user_id
                      WHERE b.edition_id = $2 AND (be.code_unique ILIKE $1 OR be.beneficiaire ILIKE $1 OR be.email ILIKE $1)
                      ORDER BY be.id DESC LIMIT 5`, [pattern, edition]),
            db.query(`SELECT code FROM promo_codes WHERE edition_id = $2 AND code ILIKE $1 ORDER BY id DESC LIMIT 4`, [pattern, edition]),
            db.query(`SELECT nom FROM artistes WHERE edition_id = $2 AND nom ILIKE $1 ORDER BY nom LIMIT 4`, [pattern, edition]),
            db.query(`SELECT id, nom, contact_nom FROM sponsor_fiches
                      WHERE nom ILIKE $1 OR contact_nom ILIKE $1 OR contact_email ILIKE $1 ORDER BY nom LIMIT 4`, [pattern])
        ]);
        res.json({
            results: [
                ...comptes.rows.map(r => ({ group: 'Comptes', label: r.label, hint: r.email, fiche: `user=${r.id}` })),
                ...billets.rows.map(r => ({ group: 'Billets', label: r.label, hint: `${r.billet} · ${r.code_unique}`, fiche: `billet=${r.id}` })),
                ...promos.rows.map(r => ({ group: 'Codes promo', label: r.code, url: '/admin#section-promos' })),
                ...artistes.rows.map(r => ({ group: 'Lineup', label: r.nom, url: '/admin#section-lineup' })),
                ...fiches.rows.map(r => ({ group: 'Sponsors', label: r.nom, hint: r.contact_nom || undefined, url: `/admin/sponsors/${r.id}` }))
            ]
        });
    } catch (error) {
        console.error('❌ Erreur recherche:', error);
        res.status(500).json({ error: 'Recherche indisponible.' });
    }
});

module.exports = router;
