const express = require('express');
const router = express.Router();
const stripe = require('../config/stripe');
const db = require('../app');
const generateTicket = require('../utils/generateTicket');
const sendEmail = require('../utils/sendEmail');
const ticketEmailHtml = require('../utils/ticketEmailHtml');
const { uploadPDF } = require('../utils/uploadPDF');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const errorLog = require('../utils/errorLog');

// Génère tous les billets d'une session dans une seule transaction, sérialisée
// par session : deux livraisons simultanées du même événement attendent le
// verrou, et la seconde voit les billets de la première. En cas d'échec, tout
// est annulé (PDF compris) et l'erreur remonte pour que Stripe rejoue depuis zéro.
// Renvoie { reponse } quand il n'y a rien à générer, sinon les données d'envoi.
async function genererBilletsSession(session, meta, userId, billetId, cartJson) {
    const ticketDir = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'tickets');
    if (!fs.existsSync(ticketDir)) {
        fs.mkdirSync(ticketDir, { recursive: true });
    }

    const localPaths = [];
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [session.id]);

        const existing = await client.query(
            'SELECT 1 FROM billets_emis WHERE stripe_session_id = $1 LIMIT 1',
            [session.id]
        );
        if (existing.rows.length > 0) {
            await client.query('COMMIT');
            console.log(`⚠️ Session ${session.id} déjà traitée, on ignore`);
            return { reponse: 'Déjà traité' };
        }

        const userData = (await client.query(
            'SELECT id, username, full_name, email FROM users WHERE id = $1', [userId]
        )).rows[0];
        // Utilisateur inconnu (compte supprimé, test depuis un autre environnement…) :
        // on répond 200 pour que Stripe arrête de rejouer l'événement.
        if (!userData) {
            await client.query('COMMIT');
            errorLog.record('webhook', `Session ${session.id} : utilisateur ${userId} introuvable — événement ignoré (vérifier le paiement dans Stripe)`, '/billets');
            return { reponse: 'Utilisateur inconnu — rien à traiter' };
        }
        userData.username = userData.full_name || userData.username;

        let items;
        if (cartJson) {
            items = JSON.parse(cartJson).map(i => ({ billetId: i.billetId, qty: i.qty }));
        } else {
            items = [{ billetId: parseInt(billetId), qty: Number(meta.quantity || 1) }];
        }

        // Résolution des types de billets. Type inconnu (supprimé entre l'achat et
        // le webhook, ou test depuis un autre environnement) : article ignoré.
        const validItems = [];
        for (const item of items) {
            const billetData = (await client.query(
                'SELECT * FROM billets WHERE id = $1', [item.billetId]
            )).rows[0];
            if (!billetData) {
                errorLog.record('webhook', `Session ${session.id} : type de billet ${item.billetId} introuvable — article ignoré (vérifier le paiement dans Stripe)`, '/billets');
                continue;
            }
            validItems.push({ ...item, billetData });
        }

        // Montant réellement encaissé (en €), réparti au prorata du prix
        // catalogue de chaque type — la réduction promo pèse sur tous les billets
        const totalCatalogue = validItems.reduce((s, i) => s + Number(i.billetData.prix) * i.qty, 0);
        const ratio = session.amount_total && totalCatalogue > 0
            ? (session.amount_total / 100) / totalCatalogue
            : null;

        let totalTickets = 0;

        for (const item of validItems) {
            const billetData = item.billetData;
            const pricePaidPerTicket = ratio !== null
                ? parseFloat((Number(billetData.prix) * ratio).toFixed(2))
                : null;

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
                     VALUES ($1, $2, $3, $4, false, $5, $6, $7)`,
                    [item.billetId, userId, codeUnique, fileUrl, session.id, pricePaidPerTicket, meta.promoCode || null]
                );
            }
            totalTickets += item.qty;
        }

        // Aucun billet généré (tous les types étaient inconnus) : 200 pour stopper
        // les retries Stripe, mais le paiement doit être vérifié manuellement.
        if (totalTickets === 0) {
            await client.query('COMMIT');
            errorLog.record('webhook', `Session ${session.id} : paiement reçu mais aucun billet généré — rembourser ou regénérer depuis Stripe`, '/billets');
            return { reponse: 'Aucun billet à générer' };
        }

        // Paiement encaissé : le code compte même s'il a atteint son quota entre-temps
        if (meta.promoCode) {
            await client.query(
                'UPDATE promo_codes SET uses_count = uses_count + 1 WHERE code = $1',
                [meta.promoCode]
            );
        }

        await client.query('COMMIT');
        return { userData, localPaths, totalTickets };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await Promise.all(localPaths.map(p => fs.promises.unlink(p).catch(() => {})));
        throw err;
    } finally {
        client.release();
    }
}

router.post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!webhookSecret) {
        console.error('❌ STRIPE_WEBHOOK_SECRET non défini — webhook refusé');
        return res.status(500).send('Configuration serveur incomplète');
    }

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err) {
        console.error('❌ Signature webhook invalide:', err.message);
        errorLog.record('webhook', `Signature Stripe invalide — ${err.message}`, '/webhook');
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    console.log('📩 Webhook Stripe reçu:', event.type);

    try {
        if (
            event.type === 'checkout.session.completed' ||
            event.type === 'checkout.session.async_payment_succeeded'
        ) {
            const session = event.data.object;
            const meta = session.metadata || {};
            const { userId, billetId, cart: cartJson } = meta;

            if (!userId) return res.status(400).send('Données manquantes');

            // Paiement différé (virement, etc.) : les billets attendent
            // checkout.session.async_payment_succeeded
            if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
                console.log(`⏳ Session ${session.id} : paiement ${session.payment_status}, billets en attente`);
                return res.status(200).send('Paiement non finalisé');
            }

            const result = await genererBilletsSession(session, meta, userId, billetId, cartJson);
            if (result.reponse) return res.status(200).send(result.reponse);
            const { userData, localPaths, totalTickets } = result;

            const html = ticketEmailHtml({
                qty: totalTickets,
                nomBeneficiaire: userData.username,
                gratuit: false
            });
            // Échec d'email ≠ échec de paiement : les billets sont en DB (téléchargeables
            // depuis « Mes billets »). Un 500 ici ferait rejouer l'événement à Stripe,
            // qui serait dédupliqué sans jamais renvoyer l'email — on log et on continue.
            let emailEnvoye = true;
            try {
                await sendEmail(
                    userData.email,
                    `Tes billets — ${require('../utils/editions').current().nom}`,
                    totalTickets > 1 ? `Tes ${totalTickets} billets sont en pièce jointe.` : 'Ton billet est en pièce jointe.',
                    localPaths,
                    html
                );
            } catch (emailError) {
                emailEnvoye = false;
                errorLog.record('webhook', `Billets générés mais email non envoyé à ${userData.email} — renvoyer depuis le panel admin`, '/billets');
            }
            // Statut affiché en direct sur la page merci (✓ ou ✕ sur l'étape email)
            // Billets déjà validés : un échec ici ne doit pas faire rejouer l'événement
            await db.query(
                'UPDATE billets_emis SET email_envoye = $1 WHERE stripe_session_id = $2',
                [emailEnvoye, session.id]
            ).catch(err => errorLog.record('webhook', `Session ${session.id} : statut email non enregistré — ${err.message}`, '/billets'));

            // Coupon Stripe jetable : supprimé une fois le paiement encaissé
            if (meta.couponId) {
                await stripe.coupons.del(meta.couponId).catch(() => {});
            }

            console.log(`✅ ${totalTickets} billet(s) généré(s) et envoyé(s) à ${userData.email}`);
        } else if (event.type === 'checkout.session.expired') {
            // Panier abandonné : on supprime le coupon jetable créé au checkout
            const couponId = event.data.object.metadata?.couponId;
            if (couponId) await stripe.coupons.del(couponId).catch(() => {});
        }
        res.status(200).send('OK');
    } catch (error) {
        console.error('❌ Erreur webhook Stripe:', error);
        errorLog.record('webhook', `Erreur traitement paiement Stripe — ${error.message}`, '/billets');
        res.status(500).send('Erreur serveur');
    }
});

module.exports = router;