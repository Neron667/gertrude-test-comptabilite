const express = require('express');
const router = express.Router();
const editions = require('../utils/editions');
const { EN_VENTE_SQL } = require('../models/Billets');
const db = require('../app');
const stripe = require('../config/stripe');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const generateTicket = require('../utils/generateTicket');
const sendEmail = require('../utils/sendEmail');
const ticketEmailHtml = require('../utils/ticketEmailHtml');
const { uploadPDF } = require('../utils/uploadPDF');
const errorLog = require('../utils/errorLog');

const MAX_QTE_PAR_LIGNE = 20;

function getCart(req) {
    return req.session.cart || [];
}

// Commande entièrement couverte par un code promo : Stripe refuse les paiements
// sous 0,50 €, donc on génère les billets immédiatement, sans Checkout ni webhook.
// Le pseudo-id « free_… » joue le rôle du stripe_session_id (dédupe + page merci).
async function commandeOfferte(req, res, cart, promo) {
    const orderId = 'free_' + crypto.randomBytes(12).toString('hex');
    const userId = req.session.userId;

    const userData = (await db.query(
        'SELECT id, username, full_name, email FROM users WHERE id = $1', [userId]
    )).rows[0];
    if (!userData) return res.redirect('/auth/login');
    userData.username = userData.full_name || userData.username;

    const ticketDir = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'tickets');
    if (!fs.existsSync(ticketDir)) fs.mkdirSync(ticketDir, { recursive: true });

    const localPaths = [];
    let totalTickets = 0;
    let refus = null;

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        // Quota consommé sous condition : la ligne du code reste verrouillée jusqu'au
        // COMMIT, donc une soumission simultanée attend puis trouve le code épuisé
        const { rowCount: quotaOk } = await client.query(
            `UPDATE promo_codes SET uses_count = uses_count + 1
             WHERE code = $1 AND actif
               AND (max_uses IS NULL OR uses_count < max_uses)
               AND (expires_at IS NULL OR expires_at > NOW())
               AND (edition_id IS NULL OR edition_id = $2)
             RETURNING id`,
            [promo.code, editions.current().id]
        );
        if (!quotaOk) refus = '/billets?error=1';

        // Types verrouillés (ordre d'id, contre les interblocages) pour que deux
        // commandes offertes ne lisent pas le même stock restant. NO KEY UPDATE
        // laisse passer les inserts de billets_emis du webhook (clé étrangère).
        const billetsById = new Map();
        if (!refus) {
            const { rows } = await client.query(
                'SELECT * FROM billets WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE',
                [cart.map(i => i.billetId)]
            );
            rows.forEach(b => billetsById.set(b.id, b));

            for (const item of cart) {
                const billet = billetsById.get(item.billetId);
                if (!billet || billet.stock === null) continue;
                const { rows: sold } = await client.query(
                    'SELECT COUNT(*)::int AS vendus FROM billets_emis WHERE billet_id = $1 AND rembourse_at IS NULL',
                    [item.billetId]
                );
                if (sold[0].vendus + item.qty > billet.stock) {
                    refus = '/billets?error=stock_insuffisant';
                    break;
                }
            }
        }

        if (refus) {
            await client.query('ROLLBACK');
            return res.redirect(refus);
        }

        for (const item of cart) {
            const billetData = billetsById.get(item.billetId);
            if (!billetData) continue;

            const bu = await client.query(
                'SELECT 1 FROM billets_utilisateurs WHERE billet_id = $1 AND user_id = $2',
                [item.billetId, userId]
            );
            for (let i = 0; i < item.qty; i++) {
                const codeUnique = crypto.randomBytes(8).toString('hex');

                if (bu.rows.length === 0 && i === 0) {
                    await client.query(
                        'INSERT INTO billets_utilisateurs (billet_id, user_id, qr_code, status) VALUES ($1, $2, $3, $4)',
                        [item.billetId, userId, codeUnique, 'paid']
                    );
                } else if (i === 0) {
                    await client.query(
                        'UPDATE billets_utilisateurs SET status = $1 WHERE billet_id = $2 AND user_id = $3',
                        ['paid', item.billetId, userId]
                    );
                }

                const localPath = path.join(ticketDir, `billet_${item.billetId}_${userId}_${codeUnique}.pdf`);
                // Noté avant l'écriture : un PDF partiel est aussi nettoyé en cas d'échec
                localPaths.push(localPath);
                await generateTicket(billetData, userData, localPath, codeUnique);
                const fileUrl = await uploadPDF(localPath);

                await client.query(
                    `INSERT INTO billets_emis (billet_id, user_id, code_unique, pdf_path, utilise, stripe_session_id, price_paid, promo_code)
                     VALUES ($1, $2, $3, $4, false, $5, 0, $6)`,
                    [item.billetId, userId, codeUnique, fileUrl, orderId, promo.code]
                );
            }
            totalTickets += item.qty;
        }

        if (totalTickets === 0) {
            await client.query('ROLLBACK');
            return res.redirect('/billets?error=panier_modifie');
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await Promise.all(localPaths.map(p => fs.promises.unlink(p).catch(() => {})));
        throw err;
    } finally {
        client.release();
    }

    let emailEnvoye = true;
    try {
        await sendEmail(
            userData.email,
            `Tes billets — ${editions.current().nom}`,
            totalTickets > 1 ? `Tes ${totalTickets} billets sont en pièce jointe.` : 'Ton billet est en pièce jointe.',
            localPaths,
            ticketEmailHtml({ qty: totalTickets, nomBeneficiaire: userData.username, gratuit: false })
        );
    } catch (emailError) {
        emailEnvoye = false;
        errorLog.record('billets', `Commande promo ${promo.code} : billets générés mais email non envoyé à ${userData.email} — renvoyer depuis le panel admin`, '/billets');
    }
    // Statut affiché en direct sur la page merci (✓ ou ✕ sur l'étape email)
    // Billets déjà validés : un échec ici ne doit pas renvoyer vers une erreur
    await db.query(
        'UPDATE billets_emis SET email_envoye = $1 WHERE stripe_session_id = $2',
        [emailEnvoye, orderId]
    ).catch(err => errorLog.record('billets', `Commande ${orderId} : statut email non enregistré — ${err.message}`, '/billets'));

    console.log(`✅ ${totalTickets} billet(s) offert(s) via le code ${promo.code} pour ${userData.email}`);
    req.session.cart = [];
    req.session.lastPromoCode = promo.code;
    res.redirect(`/billets/merci?session_id=${orderId}`);
}

// Ajouter au panier
router.post('/add', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Connexion requise' });

    const billetId = parseInt(req.body.billetId);
    const qty = Math.max(parseInt(req.body.quantity) || 1, 1);

    try {
        const { rows } = await db.query(
            `SELECT b.id, b.nom, b.prix, b.stock, (${EN_VENTE_SQL} AND b.edition_id = $2) AS actif FROM billets b WHERE b.id = $1`,
            [billetId, editions.current().id]
        );
        const billet = rows[0];
        if (!billet || !billet.actif) {
            return res.status(404).json({ error: 'Billet introuvable' });
        }

        const cart = getCart(req);
        const existing = cart.find(i => i.billetId === billetId);

        // Même format que le refus de stock, que la page sait déjà afficher
        const dejaPanier = existing ? existing.qty : 0;
        if (dejaPanier + qty > MAX_QTE_PAR_LIGNE) {
            return res.status(409).json({ error: 'quantite_max', restant: Math.max(0, MAX_QTE_PAR_LIGNE - dejaPanier) });
        }

        // Stock limité : billets déjà émis + contenu du panier + demande
        if (billet.stock !== null) {
            const { rows: sold } = await db.query(
                'SELECT COUNT(*)::int AS vendus FROM billets_emis WHERE billet_id = $1 AND rembourse_at IS NULL',
                [billetId]
            );
            const restant = billet.stock - sold[0].vendus - (existing ? existing.qty : 0);
            if (qty > restant) {
                return res.status(409).json({ error: 'stock', restant: Math.max(0, restant) });
            }
        }

        if (existing) {
            existing.qty += qty;
        } else {
            cart.push({ billetId, qty, nom: billet.nom, prix: parseFloat(billet.prix) });
        }

        req.session.cart = cart;
        const count = cart.reduce((s, i) => s + i.qty, 0);
        const total = cart.reduce((s, i) => s + i.prix * i.qty, 0);
        res.json({ success: true, cart, count, total: total.toFixed(2) });
    } catch (err) {
        console.error('❌ Erreur ajout panier:', err);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Retirer du panier
router.post('/remove', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Non autorisé' });

    const billetId = parseInt(req.body.billetId);
    req.session.cart = getCart(req).filter(i => i.billetId !== billetId);

    const cart = req.session.cart;
    const count = cart.reduce((s, i) => s + i.qty, 0);
    const total = cart.reduce((s, i) => s + i.prix * i.qty, 0);
    res.json({ success: true, cart, count, total: total.toFixed(2) });
});

// Mettre à jour la quantité
router.post('/update', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Non autorisé' });

    const billetId = parseInt(req.body.billetId);
    const qty = Math.max(parseInt(req.body.quantity) || 1, 1);

    const cart = getCart(req);
    const item = cart.find(i => i.billetId === billetId);

    if (qty > MAX_QTE_PAR_LIGNE) {
        return res.status(409).json({ error: 'quantite_max', restant: MAX_QTE_PAR_LIGNE });
    }

    // Stock limité : la nouvelle quantité ne peut dépasser ce qui reste
    if (item && qty > item.qty) {
        try {
            const { rows } = await db.query(
                `SELECT b.stock, COUNT(be.id)::int AS vendus
                 FROM billets b LEFT JOIN billets_emis be ON be.billet_id = b.id AND be.rembourse_at IS NULL
                 WHERE b.id = $1 GROUP BY b.id`,
                [billetId]
            );
            const billet = rows[0];
            if (billet && billet.stock !== null && qty > billet.stock - billet.vendus) {
                return res.status(409).json({ error: 'stock', restant: Math.max(0, billet.stock - billet.vendus) });
            }
        } catch (err) {
            console.error('❌ Erreur vérification stock:', err);
            return res.status(500).json({ error: 'Erreur serveur' });
        }
    }

    if (item) item.qty = qty;

    req.session.cart = cart;
    const count = cart.reduce((s, i) => s + i.qty, 0);
    const total = cart.reduce((s, i) => s + i.prix * i.qty, 0);
    res.json({ success: true, cart, count, total: total.toFixed(2) });
});

// Vider le panier
router.post('/clear', (req, res) => {
    req.session.cart = [];
    res.json({ success: true, cart: [], count: 0, total: '0.00' });
});

// Données panier (pour init page)
router.get('/data', (req, res) => {
    if (!req.session.userId) return res.json({ cart: [], count: 0, total: '0.00' });
    const cart = getCart(req);
    const count = cart.reduce((s, i) => s + i.qty, 0);
    const total = cart.reduce((s, i) => s + i.prix * i.qty, 0);
    res.json({ cart, count, total: total.toFixed(2) });
});

// Passer en caisse
router.post('/checkout', async (req, res) => {
    if (!req.session.userId) return res.redirect('/auth/login');

    let cart = getCart(req);
    if (cart.length === 0) return res.redirect('/billets');

    const promoCode = (req.body.promoCode || '').trim().toUpperCase();
    let couponId = null;

    try {
        const baseUrl = process.env.BASE_URL || 'https://www.gertrudefestival.be';

        // Revalidation : prix et disponibilité relus en DB — jamais depuis la session,
        // qui peut dater (tarif modifié, billet désactivé ou supprimé entre-temps)
        const ids = cart.map(i => i.billetId);
        const { rows: billets } = await db.query(
            `SELECT b.id, b.nom, b.prix, b.stock, (${EN_VENTE_SQL} AND b.edition_id = $2) AS actif FROM billets b WHERE b.id = ANY($1::int[])`,
            [ids, editions.current().id]
        );
        const byId = new Map(billets.map(b => [b.id, b]));

        let panierModifie = false;
        const validCart = [];
        for (const item of cart) {
            const billet = byId.get(item.billetId);
            if (!billet || !billet.actif) { panierModifie = true; continue; }
            const prixDb = parseFloat(billet.prix);
            if (Math.abs(prixDb - item.prix) > 0.001) panierModifie = true;
            const qty = Math.min(Math.max(parseInt(item.qty) || 1, 1), MAX_QTE_PAR_LIGNE);
            if (qty !== item.qty) panierModifie = true;
            validCart.push({ billetId: billet.id, qty, nom: billet.nom, prix: prixDb });
        }
        req.session.cart = validCart;
        if (panierModifie || validCart.length === 0) {
            return res.redirect('/billets?error=panier_modifie');
        }
        cart = validCart;

        // Stock limité : refuser si la commande dépasse ce qui reste
        for (const item of cart) {
            const billet = byId.get(item.billetId);
            if (billet.stock === null) continue;
            const { rows: sold } = await db.query(
                'SELECT COUNT(*)::int AS vendus FROM billets_emis WHERE billet_id = $1 AND rembourse_at IS NULL',
                [item.billetId]
            );
            if (sold[0].vendus + item.qty > billet.stock) {
                return res.redirect('/billets?error=stock_insuffisant');
            }
        }

        const line_items = cart.map(item => ({
            price_data: {
                currency: 'eur',
                product_data: { name: item.nom },
                unit_amount: Math.round(item.prix * 100)
            },
            quantity: item.qty
        }));

        let discounts      = [];
        let appliedPromo   = '';

        if (promoCode) {
            const { rows } = await db.query(
                `SELECT * FROM promo_codes
                 WHERE code = $1 AND actif = true
                   AND (max_uses IS NULL OR uses_count < max_uses)
                   AND (expires_at IS NULL OR expires_at > NOW())
                   AND (edition_id IS NULL OR edition_id = $2)`,
                [promoCode, editions.current().id]
            );
            // Un code limité à certains types ne s'applique que si tout le panier est éligible
            const promo = rows[0] && (!rows[0].billet_ids || cart.every(i => rows[0].billet_ids.includes(i.billetId))) ? rows[0] : null;
            if (promo) {
                // Stripe refuse les paiements sous 0,50 € : un code qui couvre
                // (presque) tout le panier génère les billets directement
                const total = cart.reduce((s, i) => s + i.prix * i.qty, 0);
                const reduction = promo.discount_type === 'percent'
                    ? total * parseFloat(promo.discount_value) / 100
                    : parseFloat(promo.discount_value);
                if (total - reduction < 0.5) {
                    return await commandeOfferte(req, res, cart, promo);
                }

                const couponData = promo.discount_type === 'percent'
                    ? { percent_off: parseFloat(promo.discount_value), duration: 'once', name: `Promo ${promo.code}` }
                    : { amount_off: Math.round(parseFloat(promo.discount_value) * 100), currency: 'eur', duration: 'once', name: `Promo ${promo.code}` };
                const coupon = await stripe.coupons.create(couponData);
                discounts    = [{ coupon: coupon.id }];
                appliedPromo = promo.code;
                couponId     = coupon.id;
            }
        }

        const sessionData = {
            payment_method_types: ['card'],
            line_items,
            mode: 'payment',
            customer_email: req.session.email,
            metadata: {
                userId:    String(req.session.userId),
                cart:      JSON.stringify(cart.map(i => ({ billetId: i.billetId, qty: i.qty }))),
                promoCode: appliedPromo,
                couponId:  couponId || ''
            },
            // Session courte : limite la fenêtre où un code promo validé peut
            // dépasser son quota, et où un tarif modifié reste payable à l'ancien prix
            expires_at: Math.floor(Date.now() / 1000) + 35 * 60,
            success_url: `${baseUrl}/billets/merci?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url:  `${baseUrl}/billets?canceled=1`
        };

        if (discounts.length > 0) sessionData.discounts = discounts;

        const session = await stripe.checkout.sessions.create(sessionData);
        res.redirect(303, session.url);
    } catch (err) {
        console.error('❌ Erreur checkout panier:', err);
        errorLog.record('billets', `Erreur checkout panier — ${err.message}`, '/billets');
        // Coupon jetable créé mais session non aboutie : on le supprime
        if (couponId) await stripe.coupons.del(couponId).catch(() => {});
        res.redirect('/billets?error=1');
    }
});

module.exports = router;
