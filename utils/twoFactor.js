// Double authentification d'un compte : mêmes règles depuis « Mon compte » et depuis le profil du panel.
const QRCode = require('qrcode');
const bcrypt = require('bcrypt');
const totp = require('./totp');

const db = () => require('../app');

class TwoFactorError extends Error {}

async function start(session) {
  const secret = totp.generateSecret();
  session.pendingTotpSecret = secret;
  const url = totp.otpauthUrl(secret, session.email || session.username);
  return { secret, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}

async function confirm(session, code) {
  const secret = session.pendingTotpSecret;
  if (!secret) throw new TwoFactorError('expired');
  if (!totp.verify(secret, code)) throw new TwoFactorError('code');
  // Remplacer un secret existant exige d'abord de le désactiver avec son code
  const { rows: [current] } = await db().query('SELECT totp_enabled FROM users WHERE id = $1', [session.userId]);
  if (current && current.totp_enabled) throw new TwoFactorError('already');
  const { codes, hashes } = await totp.recoveryCodes();
  await db().query(
    'UPDATE users SET totp_secret = $2, totp_enabled = true, totp_recovery = $3, totp_last_step = NULL WHERE id = $1',
    [session.userId, totp.seal(secret), hashes]
  );
  delete session.pendingTotpSecret;
  return codes;
}

// Le code seul ne suffit pas : un compte à mot de passe le redemande aussi
async function disable(userId, code, password) {
  const { rows: [user] } = await db().query('SELECT password, totp_secret FROM users WHERE id = $1', [userId]);
  if (!user) throw new TwoFactorError('code');
  if (user.password && !(await bcrypt.compare(String(password || ''), user.password))) throw new TwoFactorError('password');
  const secret = totp.open(user.totp_secret || '');
  if (!secret || !totp.verify(secret, code)) throw new TwoFactorError('code');
  await clear(userId);
}

const clear = userId => db().query(
  'UPDATE users SET totp_secret = NULL, totp_enabled = false, totp_recovery = NULL, totp_last_step = NULL WHERE id = $1',
  [userId]
);

// Code de l'application à la connexion. Une fenêtre déjà utilisée est refusée : un code
// intercepté ne peut pas être rejoué pendant ses 90 secondes de validité.
async function verifyLogin(userId, code) {
  const { rows: [user] } = await db().query('SELECT totp_secret, totp_recovery, totp_last_step FROM users WHERE id = $1', [userId]);
  if (!user) return { ok: false };
  const secret = totp.open(user.totp_secret || '');
  const step = secret ? totp.matchStep(secret, code) : null;
  if (step !== null) {
    const { rowCount } = await db().query(
      'UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)',
      [userId, step]
    );
    return { ok: rowCount > 0 };
  }
  const remaining = await totp.useRecoveryCode(user.totp_recovery, code);
  if (!remaining) return { ok: false };
  await db().query('UPDATE users SET totp_recovery = $2 WHERE id = $1', [userId, remaining]);
  return { ok: true, recovery: true, left: remaining.length };
}

module.exports = { start, confirm, disable, clear, verifyLogin, TwoFactorError };
