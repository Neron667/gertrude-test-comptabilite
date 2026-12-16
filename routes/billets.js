const express = require('express');
const router = express.Router();
const Billets = require('../models/Billets');
const db = require('../app');
const settings = require('../config/settings');
const stripe = require('../config/stripe');

router.get('/', async (req, res) => {
    try {
        const billetsTable = await Billets.list();
        // req.user vient du middleware global (initiale, is_admin… inclus)
        const user = req.user;

        let mesBillets = [];
        if (req.session.userId) {
            const { rows } = await db.query(
                `SELECT be.code_unique, be.utilise, be.created_at, b.nom, b.prix
                 FROM billets_emis be
                 JOIN billets b ON b.id = be.billet_id
                 WHERE be.user_id = $1 AND be.rembourse_at IS NULL
                 ORDER BY be.created_at DESC`,
                [req.session.userId]
            );
            mesBillets = rows;
        }

        let message = null;
        let messageClass = null;

        if (req.query.success && req.session.cart) {
            req.session.cart = [];
        }

        const trPay = res.locals.tr.pay;
        if (req.query.success) {
            message = trPay.success;
            messageClass = 'success';
        } else if (req.query.canceled) {
            message = trPay.canceled;
            messageClass = 'danger';
        } else if (req.query.error === 'panier_modifie') {
            message = trPay.cart_changed;
            messageClass = 'warning';
        } else if (req.query.error === 'stock_insuffisant') {
            message = trPay.no_stock;
            messageClass = 'warning';
        } else if (req.query.error) {
            message = trPay.error;
            messageClass = 'danger';
        }

        const lang = req.session.lang || 'fr';
        const billetsBanner = await settings.get(`billets_banner_${lang}`);

        res.render('billets.hbs', {
            billetsTable,
            mesBillets,
            user,
            role: user ? user.role : null,
            message,
            messageClass,
            billetsBanner
        });

    } catch (error) {
        console.error('❌ Erreur récupération billets:', error);
        res.status(500).send('Erreur interne du serveur');
    }
});

// Page de confirmation post-paiement. Pas de login exigé : le cookie de session
// (sameSite strict) n'est pas envoyé sur la navigation venant de Stripe — c'est
// l'id de session Checkout (imprévisible) qui sert de preuve, vérifié auprès de Stripe.
router.get('/merci', async (req, res) => {
    const sessionId = req.query.session_id;
    if (!sessionId || !/^(cs|free)_[A-Za-z0-9_]+$/.test(sessionId)) {
        return res.redirect('/billets');
    }

    // Commande offerte (code promo couvrant tout) : pas de session Stripe,
    // les billets sont déjà en DB — on reconstruit le récapitulatif depuis là.
    // La redirection vient de notre propre POST, le cookie de session est présent.
    if (sessionId.startsWith('free_')) {
        if (!req.session.userId) return res.redirect('/billets');
        try {
            const { rows } = await db.query(
                `SELECT b.nom, b.prix, COUNT(*)::int AS qty
                 FROM billets_emis be
                 JOIN billets b ON b.id = be.billet_id
                 WHERE be.stripe_session_id = $1 AND be.user_id = $2
                 GROUP BY b.id
                 ORDER BY b.prix`,
                [sessionId, req.session.userId]
            );
            if (!rows.length) return res.redirect('/billets');

            let totalCatalogue = 0;
            const items = rows.map(r => {
                const sousTotal = Number(r.prix) * r.qty;
                totalCatalogue += sousTotal;
                return { nom: r.nom, qty: r.qty, sousTotal: sousTotal.toFixed(2) };
            });

            const promoCode = req.session.lastPromoCode || null;
            delete req.session.lastPromoCode;
            const userRow = (await db.query(
                'SELECT email FROM users WHERE id = $1', [req.session.userId]
            )).rows[0];

            return res.render('merci.hbs', {
                user: req.user,
                items,
                totalPaye: '0.00',
                reduction: totalCatalogue > 0 ? totalCatalogue.toFixed(2) : null,
                promoCode,
                email: userRow ? userRow.email : null,
                orderRef: sessionId.slice(-8).toUpperCase(),
                sessionId,
                noIndex: true,
                pageTitle: res.locals.lang === 'en' ? 'Thank you' : 'Merci',
                pageCanonical: '/billets'
            });
        } catch (err) {
            console.error('❌ Erreur page merci (commande offerte):', err.message);
            return res.redirect('/billets');
        }
    }

    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (!session || session.payment_status !== 'paid') {
            return res.redirect('/billets');
        }

        // Panier consommé (si le cookie de session est présent)
        req.session.cart = [];

        // Lignes de commande reconstruites depuis les métadonnées + la DB
        let items = [];
        let totalCatalogue = 0;
        try {
            const cartMeta = JSON.parse(session.metadata?.cart || '[]');
            const ids = cartMeta.map(i => i.billetId);
            if (ids.length) {
                const { rows } = await db.query(
                    'SELECT id, nom, prix FROM billets WHERE id = ANY($1::int[])',
                    [ids]
                );
                const byId = new Map(rows.map(b => [b.id, b]));
                items = cartMeta.filter(i => byId.has(i.billetId)).map(i => {
                    const prix = Number(byId.get(i.billetId).prix);
                    totalCatalogue += prix * i.qty;
                    return {
                        nom: byId.get(i.billetId).nom,
                        qty: i.qty,
                        sousTotal: (prix * i.qty).toFixed(2)
                    };
                });
            }
        } catch (_) { /* métadonnées illisibles : on affiche juste le total */ }

        const totalPaye = (session.amount_total / 100).toFixed(2);
        const reduction = totalCatalogue - session.amount_total / 100;

        res.render('merci.hbs', {
            user: req.user,
            items,
            totalPaye,
            reduction: reduction > 0.005 ? reduction.toFixed(2) : null,
            promoCode: session.metadata?.promoCode || null,
            email: (session.customer_details && session.customer_details.email) || session.customer_email,
            orderRef: session.id.slice(-8).toUpperCase(),
            sessionId: session.id,
            noIndex: true,
            pageTitle: res.locals.lang === 'en' ? 'Thank you' : 'Merci',
            pageCanonical: '/billets'
        });
    } catch (err) {
        console.error('❌ Erreur page merci:', err.message);
        return res.redirect('/billets');
    }
});

// Polling : la génération des billets se fait au webhook, donc après le retour
// de Stripe. Le fetch same-origin embarque le cookie de session (contrairement
// à la navigation initiale) — on peut donc lier les billets à l'utilisateur.
router.get('/merci/status', async (req, res) => {
    const sessionId = req.query.session_id;
    if (!sessionId || !/^(cs|free)_[A-Za-z0-9_]+$/.test(sessionId)) {
        return res.status(400).json({ error: 'session_id invalide' });
    }
    if (!req.session.userId) return res.status(401).json({ error: 'auth' });

    try {
        const { rows } = await db.query(
            `SELECT be.code_unique, b.nom, be.email_envoye
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             WHERE be.stripe_session_id = $1 AND be.user_id = $2
             ORDER BY be.id`,
            [sessionId, req.session.userId]
        );
        // Statut email : true seulement si tous envoyés, false dès qu'un échec
        // est enregistré, null tant que l'envoi n'a pas été tenté
        let email = null;
        if (rows.length) {
            if (rows.every(r => r.email_envoye === true)) email = true;
            else if (rows.some(r => r.email_envoye === false)) email = false;
        }
        res.json({
            ready: rows.length > 0,
            email,
            tickets: rows.map(r => ({ code_unique: r.code_unique, nom: r.nom }))
        });
    } catch (err) {
        console.error('❌ Erreur statut merci:', err);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

router.get('/download/:code', async (req, res) => {
    if (!req.session.userId) return res.status(401).send('Non autorisé');

    try {
        const { rows } = await db.query(
            'SELECT pdf_path FROM billets_emis WHERE code_unique = $1 AND user_id = $2',
            [req.params.code, req.session.userId]
        );

        if (!rows[0]) return res.status(404).send('Billet non trouvé');

        const pdfPath = rows[0].pdf_path;
        if (!pdfPath || !pdfPath.startsWith('/files/tickets/') || !/^\/files\/tickets\/[\w.\-]+\.pdf$/.test(pdfPath)) {
            return res.status(400).send('Chemin de fichier invalide');
        }
        return res.redirect(pdfPath);
    } catch (error) {
        console.error('❌ Erreur téléchargement billet:', error);
        res.status(500).send('Erreur interne du serveur');
    }
});

module.exports = router;
