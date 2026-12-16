const express = require('express');
const router  = express.Router();
const db      = require('../app');

router.post('/validate', async (req, res) => {
    const raw = (req.body.code || '').trim().toUpperCase();
    if (!raw) return res.json({ valid: false, message: 'Code vide' });

    try {
        const { rows } = await db.query(
            `SELECT * FROM promo_codes
             WHERE code = $1
               AND actif = true
               AND (max_uses IS NULL OR uses_count < max_uses)
               AND (expires_at IS NULL OR expires_at > NOW())
               AND (edition_id IS NULL OR edition_id = $2)`,
            [raw, require('../utils/editions').current().id]
        );

        if (!rows[0]) return res.json({ valid: false, message: 'Code invalide ou expiré' });

        const p = rows[0];
        const panier = (req.session.cart || []).map(i => i.billetId);
        if (p.billet_ids && panier.some(id => !p.billet_ids.includes(id))) {
            return res.json({ valid: false, message: 'Ce code ne s\'applique pas à tous les billets du panier' });
        }
        const label = p.discount_type === 'percent'
            ? `-${p.discount_value}%`
            : `-${parseFloat(p.discount_value).toFixed(2)} €`;

        res.json({
            valid:          true,
            code:           p.code,
            discount_type:  p.discount_type,
            discount_value: parseFloat(p.discount_value),
            label,
            message:        `Code appliqué : ${label}`
        });
    } catch (err) {
        console.error('❌ Erreur validation promo:', err);
        res.status(500).json({ valid: false, message: 'Erreur serveur' });
    }
});

module.exports = router;
