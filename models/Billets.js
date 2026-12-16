const db = require('../app.js');
const editions = require('../utils/editions');

// Conditions de mise en vente : réutilisées par le panier et le paiement
module.exports.EN_VENTE_SQL = `b.actif = true
    AND (b.vente_debut IS NULL OR b.vente_debut <= NOW())
    AND (b.vente_fin IS NULL OR b.vente_fin > NOW())`;

module.exports.list = async () => {
    const { rows } = await db.query(
        `SELECT b.*, COUNT(be.id)::int AS vendus
         FROM billets b
         LEFT JOIN billets_emis be ON be.billet_id = b.id AND be.rembourse_at IS NULL
         WHERE ${module.exports.EN_VENTE_SQL} AND b.type = 'vente' AND b.edition_id = $1
         GROUP BY b.id
         ORDER BY b.ordre, b.prix`,
        [editions.current().id]
    );
    return rows.map(b => ({ ...b, epuise: b.stock !== null && b.vendus >= b.stock }));
};
