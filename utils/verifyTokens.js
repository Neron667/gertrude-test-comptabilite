const crypto = require('crypto');
const db = require('../app.js');

// Tokens de vérification d'email persistés en base (table email_tokens, kind='verify').
// Stockage DB et non Map en mémoire : les liens « valable 7 jours » doivent survivre
// aux redéploiements Railway et fonctionner avec plusieurs instances.
const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

async function _prune() {
  await db.query(`DELETE FROM email_tokens WHERE expires_at < now()`);
}

// kind : 'verify' (activation du compte) ou 'change' (nouvelle adresse à confirmer)
async function create(userId, email, kind = 'verify') {
  await _prune();
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + TTL_MS);
  await db.query(
    `INSERT INTO email_tokens (token, user_id, email, kind, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [token, userId, email, kind, expires]
  );
  return token;
}

// Suppression atomique : un token ne peut être consommé qu'une fois.
async function consume(token, kind = 'verify') {
  const { rows } = await db.query(
    `DELETE FROM email_tokens
     WHERE token = $1 AND kind = $2 AND expires_at > now()
     RETURNING user_id, email`,
    [token, kind]
  );
  if (!rows.length) return null;
  return { userId: rows[0].user_id, email: rows[0].email };
}

module.exports = { create, consume };
