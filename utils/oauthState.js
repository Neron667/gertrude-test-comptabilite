// État anti-CSRF pour le flux OAuth Google. Stocké côté serveur en mémoire
// (même pattern que verifyTokens/resetTokens) : l'état reste valable même si le
// navigateur ne renvoie pas le cookie de session au retour de Google.
const crypto = require('crypto');

// Map<state, { redirect, mode, expires }>
const states = new Map();
const TTL_MS = 10 * 60 * 1000; // 10 minutes

function _prune() {
  const now = Date.now();
  for (const [k, v] of states) {
    if (v.expires < now) states.delete(k);
  }
}

function create(redirect, mode) {
  _prune();
  const state = crypto.randomBytes(32).toString('hex');
  states.set(state, {
    redirect: redirect || '',
    mode: mode === 'signup' ? 'signup' : 'login',
    expires: Date.now() + TTL_MS
  });
  return state;
}

function consume(state) {
  _prune();
  if (!state) return null;
  const entry = states.get(state);
  if (!entry) return null;
  states.delete(state);
  return entry;
}

module.exports = { create, consume };
