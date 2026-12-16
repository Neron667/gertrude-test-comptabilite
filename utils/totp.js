// Codes à usage unique (RFC 6238) sans dépendance. Le secret est chiffré en base :
// changer SESSION_SECRET rend les secrets illisibles, seuls les codes de secours restent valables.
const crypto = require('crypto');
const bcrypt = require('bcrypt');

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const key = () => crypto.createHash('sha256').update(`totp:${process.env.SESSION_SECRET || 'dev_only_secret_change_me'}`).digest();

function generateSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g).map(chunk => BASE32[parseInt(chunk, 2)]).join('');
}

function decodeBase32(secret) {
  let bits = '';
  for (const char of secret) bits += BASE32.indexOf(char).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map(chunk => parseInt(chunk, 2)));
}

function codeAt(secret, counter) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', decodeBase32(secret)).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

// Tolère 30 s d'écart d'horloge entre le téléphone et le serveur
function matchStep(secret, code) {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const now = Math.floor(Date.now() / 30000);
  const step = [-1, 0, 1].find(delta => crypto.timingSafeEqual(Buffer.from(codeAt(secret, now + delta)), Buffer.from(clean)));
  return step === undefined ? null : now + step;
}

const verify = (secret, code) => matchStep(secret, code) !== null;

function seal(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join('.');
}

function open(sealed) {
  try {
    const [iv, tag, data] = sealed.split('.').map(p => Buffer.from(p, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

async function recoveryCodes() {
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(4).toString('hex'));
  const hashes = await Promise.all(codes.map(c => bcrypt.hash(c, 10)));
  return { codes, hashes };
}

// Retourne les empreintes restantes si le code de secours est bon, sinon null
async function useRecoveryCode(hashes, code) {
  const clean = String(code || '').trim().toLowerCase();
  for (const hash of hashes || []) {
    if (await bcrypt.compare(clean, hash)) return hashes.filter(h => h !== hash);
  }
  return null;
}

const otpauthUrl = (secret, label) =>
  `otpauth://totp/${encodeURIComponent('Gertrude Festival:' + label)}?secret=${secret}&issuer=${encodeURIComponent('Gertrude Festival')}`;

module.exports = { generateSecret, verify, matchStep, seal, open, recoveryCodes, useRecoveryCode, otpauthUrl };
