// La session garde le rôle pour 24 h : sans relecture, un compte rétrogradé ou supprimé
// conservait ses droits jusqu'à l'expiration. Le rôle est relu en base, avec un cache court.
const TTL_MS = 60 * 1000;
const cache = new Map(); // userId → { role: string|null, at }

const db = () => require('../app');

// Renvoie le rôle actuel, ou null si le compte n'existe plus
async function roleOf(userId) {
  const id = Number(userId);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.role;
  const { rows } = await db().query('SELECT role FROM users WHERE id = $1', [id]);
  const role = rows[0] ? rows[0].role : null;
  cache.set(id, { role, at: Date.now() });
  if (cache.size > 5000) cache.clear();
  return role;
}

// À appeler après un changement de rôle ou une suppression : effet dès la requête suivante
function forget(userId) {
  if (userId === undefined) cache.clear();
  else cache.delete(Number(userId));
}

module.exports = { roleOf, forget };
