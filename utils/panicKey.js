const crypto = require('crypto');

// Clé de déverrouillage du mode panique. PANIC_KEY, ou WIPE_KEY pour les déploiements existants.
const secret = () => process.env.PANIC_KEY || process.env.WIPE_KEY;

// Comparaison à temps constant : la durée de la réponse ne renseigne pas sur la clé.
function verify(key) {
  const expected = secret();
  if (!expected || typeof key !== 'string') return false;
  const digest = value => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(key), digest(expected));
}

module.exports = { verify };
