// Émission de billets offerts depuis le panel (modale « Émettre des billets »), monté sous /admin.
const express = require('express');
const errorLog = require('../utils/errorLog');
const router = express.Router();
const db = require('../app');
const isAdmin = require('../middlewares/isAdmin');
const currentEditionOnly = require('../middlewares/currentEditionOnly');
const editions = require('../utils/editions');
const auditLog = require('../utils/auditLog');
const pluriel = require('../utils/pluriel');

router.post('/billets/gratuit', isAdmin, currentEditionOnly, async (req, res) => {
    const { billetId, userEmail, quantity, beneficiaire, sponsorId, artisteId } = req.body;
    const qty = Math.min(50, Math.max(parseInt(quantity, 10) || 1, 1));
    const email = userEmail ? userEmail.trim().toLowerCase() : '';

    try {
        const edition = editions.current();
        const billetData = (await db.query(
            'SELECT * FROM billets WHERE id = $1 AND edition_id = $2', [parseInt(billetId, 10), edition.id]
        )).rows[0];
        if (!billetData) return res.status(400).send('Type de billet introuvable.');

        // Résolution de l'entité liée (sponsor / artiste) et numérotation auto
        let entityNom = null;
        let entityStartNum = 1;
        let linkedSponsorId = null;
        let linkedArtisteId = null;
        let extraData = {};

        if (billetData.type === 'sponsor' && sponsorId) {
            const sId = parseInt(sponsorId, 10);
            const sponsor = (await db.query(
                'SELECT name, logo_path FROM sponsors WHERE id = $1 AND active = true', [sId]
            )).rows[0];
            if (!sponsor) return res.status(400).send('Sponsor introuvable.');
            const { rows: c } = await db.query(
                'SELECT COUNT(*) AS total FROM billets_emis WHERE sponsor_id = $1', [sId]
            );
            entityNom = sponsor.name;
            entityStartNum = parseInt(c[0].total, 10) + 1;
            linkedSponsorId = sId;
            const DATA_DIR = process.env.DATA_DIR || require('path').join(__dirname, '../data');
            if (sponsor.logo_path && sponsor.logo_path.startsWith('/files/')) {
                extraData.sponsorLogoPath = require('path').join(DATA_DIR, sponsor.logo_path.replace('/files/', ''));
            }
        } else if (billetData.type === 'artiste' && artisteId) {
            const aId = parseInt(artisteId, 10);
            const artiste = (await db.query(
                'SELECT nom FROM artistes WHERE id = $1 AND edition_id = $2', [aId, edition.id]
            )).rows[0];
            if (!artiste) return res.status(400).send('Artiste introuvable.');
            const { rows: c } = await db.query(
                'SELECT COUNT(*) AS total FROM billets_emis WHERE artiste_id = $1', [aId]
            );
            entityNom = artiste.nom;
            entityStartNum = parseInt(c[0].total, 10) + 1;
            linkedArtisteId = aId;
        }

        // Compte utilisateur lié (pour les billets vente avec email)
        const accountRow = email
            ? (await db.query('SELECT id, username, full_name, email FROM users WHERE LOWER(email) = $1', [email])).rows[0]
            : null;

        // Validation nom pour les billets vente (les autres sont auto-nommés)
        if (!entityNom) {
            const nomTest = beneficiaire && beneficiaire.trim()
                ? beneficiaire.trim()
                : (accountRow ? (accountRow.full_name || accountRow.username) : null);
            if (!nomTest) return res.status(400).send('Nom du bénéficiaire requis.');
        }

        const ticketDir = require('path').join(process.env.DATA_DIR || require('path').join(__dirname, '../data'), 'tickets');
        if (!require('fs').existsSync(ticketDir)) {
            require('fs').mkdirSync(ticketDir, { recursive: true });
        }

        const { uploadPDF } = require('../utils/uploadPDF');
        const generatedCodes = [];
        const localPaths = [];
        let lastNom = '';

        for (let i = 0; i < qty; i++) {
            // Nom du billet : auto-numéroté pour sponsor/artiste, saisi pour vente
            const nomPourBillet = entityNom
                ? `${entityNom} - Billet ${entityStartNum + i}`
                : (beneficiaire && beneficiaire.trim()
                    ? beneficiaire.trim()
                    : (accountRow.full_name || accountRow.username));
            lastNom = nomPourBillet;

            const userData = {
                id: accountRow ? accountRow.id : null,
                username: nomPourBillet,
                email: accountRow ? accountRow.email : (email || null)
            };

            const codeUnique = require('crypto').randomBytes(8).toString('hex');
            const localPath = require('path').join(ticketDir, `billet_${billetData.id}_${codeUnique}.pdf`);
            await require('../utils/generateTicket')(billetData, userData, localPath, codeUnique, extraData);
            const fileUrl = await uploadPDF(localPath);
            localPaths.push(localPath);
            generatedCodes.push(codeUnique);

            await db.query(
                `INSERT INTO billets_emis
                 (billet_id, user_id, code_unique, pdf_path, utilise, stripe_session_id,
                  beneficiaire, generated_by, sponsor_id, artiste_id, email)
                 VALUES ($1, $2, $3, $4, false, NULL, $5, $6, $7, $8, $9)`,
                [billetData.id, userData.id || null, codeUnique, fileUrl,
                 nomPourBillet, req.session.username || null,
                 linkedSponsorId, linkedArtisteId, email || null]
            );

            if (userData.id) {
                await db.query(
                    `INSERT INTO billets_utilisateurs (billet_id, user_id, qr_code, status, ticket_envoye, utilise)
                     VALUES ($1, $2, $3, 'paid', true, false)`,
                    [billetData.id, userData.id, codeUnique]
                );
            }
        }

        auditLog.record('billets_emis', req.session.userId, req.session.username,
            `${pluriel(qty, 'billet')} « ${billetData.nom} » pour ${entityNom || lastNom}${email ? ` (${email})` : ''}`);

        // Pas d'email → codes en session pour téléchargement direct
        if (!email) {
            req.session.downloadCodes = generatedCodes.map((c, i) => ({ code: c, num: entityStartNum + i }));
            return res.redirect('/admin#section-types-billets');
        }

        // Avec email → envoyer par mail
        const fromUrl = '/admin?success=billets_gratuits_envoyes#section-types-billets';
        const fromErr = '/admin?success=billets_gratuits_envoyes&email_error=1#section-types-billets';
        try {
            const html = require('../utils/ticketEmailHtml')({
                qty,
                nomBeneficiaire: entityNom || lastNom,
                billetNom: billetData.nom,
                gratuit: true
            });
            await require('../utils/sendEmail')(
                email,
                `Tes billets — ${edition.nom}`,
                qty > 1 ? `Tes ${qty} billets sont en pièce jointe.` : 'Ton billet est en pièce jointe.',
                localPaths,
                html
            );
            res.redirect(fromUrl);
        } catch (emailError) {
            console.error('❌ Erreur envoi email (billets créés quand même):', emailError);
            res.redirect(fromErr);
        }
    } catch (error) {
        console.error('❌ Erreur génération billets gratuits:', error);
        errorLog.record('internal', `Erreur génération billets gratuits — ${error.message || error}`, req.originalUrl);
        res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
    }
});

module.exports = router;
