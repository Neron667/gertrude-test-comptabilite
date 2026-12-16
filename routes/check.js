const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const db = require('../app.js');
const isScannerOrAdmin = require('../middlewares/isScannerOrAdmin');
const scanFeed = require('../utils/scanFeed');
const scanStats = require('../utils/scanStats');
const editions = require('../utils/editions');
const auditLog = require('../utils/auditLog');
const crypto = require('crypto');
const path = require('path');

router.get('/', isScannerOrAdmin, (req, res) => {
    const user = req.user;
    res.render('check.hbs', { user, role: user ? user.role : null, hideNav: true, frOnly: true, pageTitle: 'Contrôle d\'accès' });
});

// Saisie via formulaire classique (fallback sans JavaScript)
router.post('/', isScannerOrAdmin, async (req, res) => {
    const { code } = req.body;
    const user = req.user;

    if (!code || code.trim().length === 0) {
        return res.render('check.hbs', { user, result: 'Code vide. Scanner ou saisir un code.', resultClass: 'error', hideNav: true, frOnly: true, pageTitle: 'Contrôle d\'accès' });
    }

    const data = await verifyCode(code.trim(), req.session.username || null);
    return res.render('check.hbs', { user, result: data.result, resultClass: data.resultClass, hideNav: true, frOnly: true, pageTitle: 'Contrôle d\'accès' });
});

// API JSON — scanner temps réel, saisie manuelle et validation d'un résultat de recherche (par id)
router.post('/api', isScannerOrAdmin, async (req, res) => {
    const { code } = req.body;
    if (req.body.id !== undefined) {
        const id = parseTicketId(req.body.id);
        if (!id) return res.json({ status: 'invalid', result: 'Billet introuvable.', resultClass: 'error' });
        return res.json(await verifyTicket({ id }, req.session.username || null));
    }
    if (!code || typeof code !== 'string' || code.trim().length === 0) {
        return res.json({ status: 'invalid', result: 'Code vide.', resultClass: 'error' });
    }
    const data = await verifyCode(code.trim(), req.session.username || null);
    res.json(data);
});

// Service worker du mode hors ligne : servi sous /check pour que sa portée couvre le scanner
router.get('/sw.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    // Le script est dans /check/ mais doit aussi contrôler la page /check elle-même
    res.setHeader('Service-Worker-Allowed', '/check');
    res.type('application/javascript');
    res.sendFile(path.join(__dirname, '../public/javascripts/check-sw.js'));
});

// Liste embarquée sur l'appareil : le code n'y figure qu'en empreinte
router.get('/offline-data', isScannerOrAdmin, async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT be.code_unique, be.utilise, b.nom AS billet,
                    COALESCE(be.beneficiaire, u.full_name, u.username) AS nom
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             LEFT JOIN users u ON u.id = be.user_id
             WHERE be.rembourse_at IS NULL AND b.edition_id = $1
               AND (be.user_id IS NULL OR EXISTS (
                   SELECT 1 FROM billets_utilisateurs bu
                   WHERE bu.billet_id = be.billet_id AND bu.user_id = be.user_id AND bu.status = 'paid'))`,
            [editions.current().id]
        );
        res.json({
            at: Date.now(),
            tickets: rows.map(r => ({
                h: crypto.createHash('sha256').update(r.code_unique).digest('hex'),
                n: r.nom,
                b: r.billet,
                u: r.utilise
            }))
        });
    } catch (error) {
        console.error('❌ Erreur données hors ligne:', error);
        res.status(500).json({ error: 'Liste hors ligne indisponible.' });
    }
});

// Rejoue les scans faits hors ligne, à leur heure réelle
router.post('/sync', isScannerOrAdmin, async (req, res) => {
    const scans = Array.isArray(req.body.scans) ? req.body.scans.slice(0, 2000) : [];
    const results = [];
    for (const scan of scans) {
        if (!scan || typeof scan.code !== 'string') continue;
        const at = Number(scan.at);
        const fiable = at > Date.now() - 3 * 864e5 && at <= Date.now() + 60000;
        const data = await verifyCode(scan.code.trim(), req.session.username || null, fiable ? new Date(at) : null);
        results.push({ code: scan.code, status: data.status, ticket: data.ticket || null });
    }
    res.json({ results });
});

// Annule une entrée validée par erreur : le billet redevient scannable
router.post('/undo', isScannerOrAdmin, async (req, res) => {
    const id = req.body.id !== undefined ? parseTicketId(req.body.id) : null;
    const code = id ? '' : String(req.body.code || '').trim();
    if (!id && !code) return res.status(400).json({ error: 'Code manquant.' });
    try {
        const { rowCount } = await db.query(
            `UPDATE billets_emis SET utilise = false, utilise_date = NULL WHERE ${id ? 'id' : 'code_unique'} = $1 AND utilise = true`,
            [id || code]
        );
        if (!rowCount) return res.status(404).json({ error: 'Aucune entrée à annuler pour ce billet.' });
        auditLog.record('scan_undo', req.session.userId, req.session.username, id ? `Entrée annulée — billet #${id}` : `Entrée annulée — code …${code.slice(-6)}`);
        res.json({ ok: true });
    } catch (error) {
        console.error('❌ Erreur annulation scan:', error);
        res.status(500).json({ error: 'Erreur serveur.' });
    }
});

// Chaque frappe lance une recherche, mais un compte scanner ne doit pas pouvoir parcourir la liste entière
const searchLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req => req.session && req.session.userId ? 'u' + req.session.userId : rateLimit.ipKeyGenerator(req.ip),
    handler: (_req, res) => res.status(429).json({ error: 'Trop de recherches. Réessayer dans une minute.' })
});

// Recherche par nom à l'entrée, quand le QR est illisible ou le billet introuvable.
// Jamais le code ni l'email : la validation se fait ensuite par id.
router.get('/search', isScannerOrAdmin, searchLimiter, async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 3) return res.json({ results: [] });
    try {
        const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
        const { rows } = await db.query(
            `SELECT be.id, be.utilise, b.nom AS billet,
                    COALESCE(be.beneficiaire, u.full_name, u.username) AS nom
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             LEFT JOIN users u ON u.id = be.user_id
             WHERE be.rembourse_at IS NULL AND b.edition_id = $2
               AND (be.beneficiaire ILIKE $1 OR u.full_name ILIKE $1 OR u.username ILIKE $1)
             ORDER BY nom LIMIT 12`,
            [pattern, editions.current().id]
        );
        res.json({ results: rows });
    } catch (error) {
        console.error('❌ Erreur recherche scanner:', error);
        res.status(500).json({ error: 'Erreur serveur.' });
    }
});

router.get('/stats', isScannerOrAdmin, async (req, res) => {
    try {
        res.json(await scanStats.counts(db));
    } catch (error) {
        console.error('❌ Erreur stats scanner:', error);
        res.status(500).json({ error: 'Statistiques indisponibles.' });
    }
});

function parseTicketId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function verifyCode(code, scannedBy, scannedAtOverride = null) {
    return verifyTicket({ code }, scannedBy, scannedAtOverride);
}

// Mêmes règles pour un code scanné et un billet choisi dans la recherche. Le code complet
// n'est renvoyé que s'il a été fourni : un billet validé par id ne le révèle pas.
async function verifyTicket(target, scannedBy, scannedAtOverride = null) {
    const byId = target.id !== undefined;
    try {
        const { rows } = await db.query(
            `SELECT be.*, b.nom AS billet_nom, b.edition_id,
                    COALESCE(be.beneficiaire, u.full_name, u.username) AS nom_affiche
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             LEFT JOIN users u ON u.id = be.user_id
             WHERE ${byId ? 'be.id' : 'be.code_unique'} = $1`,
            [byId ? target.id : target.code]
        );

        if (rows.length === 0) {
            if (byId) return { status: 'invalid', result: 'Billet introuvable.', resultClass: 'error' };
            // Code inconnu — signalé au dashboard Jour J (tentative de fraude possible)
            scanFeed.record({ status: 'invalid', nom: null, billet: null, code: target.code.slice(0, 16), scannedBy });
            return { status: 'invalid', result: 'Billet invalide — code inconnu.', resultClass: 'error' };
        }

        const billet = rows[0];
        const code = billet.code_unique;
        const codeShort = code.slice(-6);
        const ticketInfo = byId
            ? { billet: billet.billet_nom, beneficiaire: billet.nom_affiche || null, code: codeShort, id: billet.id }
            : { billet: billet.billet_nom, beneficiaire: billet.nom_affiche || null, code: codeShort, fullCode: code, id: billet.id };

        if (billet.rembourse_at) {
            scanFeed.record({ status: 'invalid', nom: billet.nom_affiche || null, billet: billet.billet_nom, code: codeShort, scannedBy });
            return { status: 'invalid', result: 'Billet remboursé — entrée refusée.', resultClass: 'error', ticket: ticketInfo };
        }
        if (billet.edition_id !== editions.current().id) {
            scanFeed.record({ status: 'invalid', nom: billet.nom_affiche || null, billet: billet.billet_nom, code: codeShort, scannedBy });
            return { status: 'invalid', result: 'Billet d\'une édition précédente — entrée refusée.', resultClass: 'error', ticket: ticketInfo };
        }

        // Billets liés à un compte : vérifier le paiement. Les billets « guest » (user_id NULL)
        // n'ont pas d'entrée dans billets_utilisateurs et sont validés sans cette étape.
        if (billet.user_id !== null) {
            const { rows: billetUtil } = await db.query(
                'SELECT status FROM billets_utilisateurs WHERE billet_id = $1 AND user_id = $2',
                [billet.billet_id, billet.user_id]
            );
            if (billetUtil.length === 0) {
                return { status: 'invalid', result: 'Billet invalide — correspondance introuvable.', resultClass: 'error', ticket: ticketInfo };
            }
            if (billetUtil[0].status !== 'paid') {
                return { status: 'unpaid', result: 'Billet non payé ou annulé.', resultClass: 'error', ticket: ticketInfo };
            }
        }

        // Validation ATOMIQUE — le filtre `utilise = false` dans le UPDATE garantit qu'un seul
        // scan peut valider le billet, même si deux requêtes arrivent simultanément (double-tap,
        // deux portiques). rowCount = 0 signifie qu'il était déjà validé : pas de fenêtre de course.
        const upd = await db.query(
            `UPDATE billets_emis SET utilise = true, utilise_date = COALESCE($2, NOW())
             WHERE code_unique = $1 AND utilise = false
             RETURNING utilise_date`,
            [code, scannedAtOverride]
        );

        if (upd.rowCount === 0) {
            const { rows: prev } = await db.query(
                'SELECT utilise_date FROM billets_emis WHERE code_unique = $1',
                [code]
            );
            const firstScan = prev[0] ? prev[0].utilise_date : billet.utilise_date;
            const dateStr = firstScan ? new Date(firstScan).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels' }) : '?';
            // Double scan — alerte temps réel côté admin (billet re-présenté = fraude possible)
            scanFeed.record({
                status: 'double',
                nom: billet.nom_affiche || null,
                billet: billet.billet_nom,
                code: codeShort,
                firstScan,
                scannedBy
            });
            return {
                status: 'used',
                result: `Déjà entré — ${dateStr}`,
                resultClass: 'warning',
                ticket: ticketInfo,
                firstScan
            };
        }

        const nom = billet.nom_affiche || null;
        const scannedAt = upd.rows[0].utilise_date;
        scanFeed.record({ status: 'ok', nom, billet: billet.billet_nom, code: codeShort, scannedBy });
        const msg = nom ? `Entré — ${nom}` : 'Entré';
        return {
            status: 'valid',
            result: msg,
            resultClass: 'success',
            ticket: ticketInfo,
            scannedAt
        };

    } catch (error) {
        console.error('❌ Erreur vérification billet:', error);
        return { status: 'error', result: 'Erreur serveur.', resultClass: 'error' };
    }
}


module.exports = router;
