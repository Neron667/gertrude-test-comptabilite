// Verrouillage après 10 échecs en 15 min, par identifiant ET par adresse IP : celui qui se trompe
// est ralenti, sans pouvoir bloquer le vrai titulaire du compte depuis une autre connexion.
const attempts = new Map();
const MAX_FAILURES  = 10;
const LOCK_DURATION = 15 * 60 * 1000;

const key = (identifier, ip) => `${String(identifier).trim().toLowerCase()}|${ip || ''}`;

function isLocked(identifier, ip) {
  const entry = attempts.get(key(identifier, ip));
  if (!entry?.lockedUntil) return false;
  if (Date.now() > entry.lockedUntil) { attempts.delete(key(identifier, ip)); return false; }
  return true;
}

function record(identifier, ip) {
  const k = key(identifier, ip);
  const entry = attempts.get(k) || { count: 0, lockedUntil: null, at: Date.now() };
  entry.count++;
  entry.at = Date.now();
  if (entry.count >= MAX_FAILURES) entry.lockedUntil = Date.now() + LOCK_DURATION;
  attempts.set(k, entry);
}

function reset(identifier, ip) {
  attempts.delete(key(identifier, ip));
}

function remainingMinutes(identifier, ip) {
  const entry = attempts.get(key(identifier, ip));
  if (!entry?.lockedUntil) return 0;
  return Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 60000));
}

setInterval(() => {
  const stale = Date.now() - LOCK_DURATION;
  for (const [k, entry] of attempts) {
    if (entry.at < stale && !(entry.lockedUntil > Date.now())) attempts.delete(k);
  }
}, 10 * 60 * 1000).unref();

module.exports = { isLocked, record, reset, remainingMinutes };
