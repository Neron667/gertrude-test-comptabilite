const crypto = require('crypto');
const db = require('../app.js');

// Tokens de reset mot de passe persistés en base (table email_tokens, kind='reset').
// Stockage DB et non Map en mémoire : les liens doivent survivre aux redéploiements
// Railway et fonctionner avec plusieurs instances.
const TTL_MS = 60 * 60 * 1000; // 1 heure

async function _prune() {
  await db.query(`DELETE FROM email_tokens WHERE expires_at < now()`);
}

async function create(userId, email) {
  await _prune();
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + TTL_MS);
  await db.query(
    `INSERT INTO email_tokens (token, user_id, email, kind, expires_at)
     VALUES ($1, $2, $3, 'reset', $4)`,
    [token, userId, email, expires]
  );
  return token;
}

// Lecture sans suppression (affichage du formulaire de reset).
async function peek(token) {
  const { rows } = await db.query(
    `SELECT user_id, email FROM email_tokens
     WHERE token = $1 AND kind = 'reset' AND expires_at > now()`,
    [token]
  );
  if (!rows.length) return null;
  return { userId: rows[0].user_id, email: rows[0].email };
}

// Suppression atomique : un token ne peut être consommé qu'une fois.
async function consume(token) {
  const { rows } = await db.query(
    `DELETE FROM email_tokens
     WHERE token = $1 AND kind = 'reset' AND expires_at > now()
     RETURNING user_id, email`,
    [token]
  );
  if (!rows.length) return null;
  return { userId: rows[0].user_id, email: rows[0].email };
}

module.exports = { create, peek, consume };
