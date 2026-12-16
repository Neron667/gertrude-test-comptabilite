const db = require('../app');

async function init() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
  await db.query(`
    INSERT INTO settings (key, value) VALUES ('restricted_mode', 'false')
    ON CONFLICT (key) DO NOTHING
  `);
  await db.query(`
    INSERT INTO settings (key, value) VALUES ('billets_banner_fr', 'Tarifs avantageux en prévente : profitez-en !')
    ON CONFLICT (key) DO NOTHING
  `);
  await db.query(`
    INSERT INTO settings (key, value) VALUES ('billets_banner_en', 'Early bird pricing — grab yours!')
    ON CONFLICT (key) DO NOTHING
  `);
}

// Cache court : le mode restreint lit un réglage à chaque requête
const TTL_MS = 30 * 1000;
const cache = new Map();

async function get(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
  const value = rows[0] ? rows[0].value : null;
  cache.set(key, { value, at: Date.now() });
  return value;
}

async function set(key, value) {
  await db.query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
    [key, value]
  );
  cache.set(key, { value, at: Date.now() });
}

module.exports = { init, get, set };
