// Sponsors affichés dans le pied de page de toutes les pages publiques : gardés en mémoire
// une minute, pour les écrire dans le HTML sans requête SQL à chaque page.
const TTL_MS = 60 * 1000;
let cache = { at: 0, rows: [] };

const db = () => require('../app');

async function list() {
  if (Date.now() - cache.at < TTL_MS) return cache.rows;
  try {
    const { rows } = await db().query(
      'SELECT id, name, logo_path, since, description, website_url FROM sponsors WHERE active = true ORDER BY sort_order ASC, id ASC'
    );
    cache = { at: Date.now(), rows };
  } catch {
    cache = { at: Date.now(), rows: cache.rows };
  }
  return cache.rows;
}

module.exports = { list };
