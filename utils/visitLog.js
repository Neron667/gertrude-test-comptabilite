const fs   = require('fs');
const path = require('path');

const FILE    = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'visit_log.json');
const MAX_AGE = 7 * 24; // heures conservées

// Buckets : Map<hourKey, { uniq: Set<ip>, count: number }>
// hourKey = Math.floor(Date.now() / 3600000)
const buckets = new Map();
let dirty = false;

function _hourKey(ts) { return Math.floor((ts || Date.now()) / 3600000); }

// ── Chargement au démarrage ──
function _load() {
  try {
    if (!fs.existsSync(FILE)) return;
    const data    = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const cutoff  = _hourKey() - MAX_AGE;
    const current = _hourKey();
    for (const [k, c] of Object.entries(data)) {
      const h = parseInt(k);
      // L'heure courante est ignorée : le Set uniq est vide après redémarrage,
      // recharger le count ferait compter en double les IPs déjà vues.
      if (h >= cutoff && h < current) buckets.set(h, { uniq: new Set(), count: c });
    }
  } catch {}
}
_load();

// ── Flush toutes les 60s si modifié ──
function _flush() {
  if (!dirty) return;
  dirty = false;
  try {
    const dir = path.dirname(FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const obj = {};
    for (const [k, v] of buckets) obj[k] = v.count;
    fs.writeFileSync(FILE, JSON.stringify(obj));
  } catch {}
}
setInterval(_flush, 60_000).unref();

// ── Enregistrer une visite ──
function record(ip) {
  if (!ip) return;
  const clean = ip.replace(/^::ffff:/, '');
  const key   = _hourKey();

  // Pruning : supprimer les entrées > 7 jours
  const cutoff = key - MAX_AGE;
  for (const k of buckets.keys()) { if (k < cutoff) buckets.delete(k); }

  let bucket = buckets.get(key);
  if (!bucket) { bucket = { uniq: new Set(), count: 0 }; buckets.set(key, bucket); }

  // Compter uniquement les nouvelles IPs par heure (moins de bruit)
  if (!bucket.uniq.has(clean)) {
    bucket.uniq.add(clean);
    bucket.count++;
    dirty = true;
  }
}

// ── Données pour les graphiques ──
function getStats() {
  const now    = _hourKey();
  const cutoff24 = now - 23;
  const cutoff7d = now - (7 * 24 - 1);

  // 24h : 24 buckets horaires
  const hours = [];
  for (let h = cutoff24; h <= now; h++) {
    const ts = h * 3600000;
    hours.push({ ts, label: new Date(ts).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }), count: buckets.get(h)?.count || 0 });
  }

  // 7 jours : 7 buckets journaliers (somme des heures)
  const days = [];
  for (let d = 6; d >= 0; d--) {
    // Tranches de 24 h glissantes qui finissent à l'heure en cours
    const dayEnd   = now - d * 24;
    const dayStart = dayEnd - 23;
    let count = 0;
    for (let h = Math.max(dayStart, cutoff7d); h <= dayEnd; h++) count += buckets.get(h)?.count || 0;
    const ts = dayStart * 3600000;
    days.push({ ts, label: new Date(ts).toLocaleDateString('fr-BE', { weekday: 'short', day: '2-digit', month: '2-digit' }), count });
  }

  return { hours, days };
}

module.exports = { record, getStats };
