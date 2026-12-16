const whiteList = require('./whiteList');
const jsonState = require('./jsonState');
// ip → { until: timestamp|null, reason, bannedAt } ; persisté pour survivre au redémarrage
const bans = new Map(jsonState.read('bans', []));
const save = () => jsonState.write('bans', [...bans]);

function ban(ip, durationMs, reason) {
  const clean = ip.replace(/^::ffff:/, '');
  if (whiteList.isWhitelisted(clean)) return; // IPs en whitelist ne peuvent pas être bannies
  bans.set(clean, {
    until: durationMs ? Date.now() + durationMs : null, // null = jusqu'à la levée manuelle
    reason: reason || 'Manuel',
    bannedAt: Date.now()
  });
  save();
}

function unban(ip) {
  bans.delete(ip.replace(/^::ffff:/, ''));
  save();
}

function isBanned(ip) {
  const clean = ip.replace(/^::ffff:/, '');
  const entry = bans.get(clean);
  if (!entry) return false;
  if (entry.until && Date.now() > entry.until) {
    bans.delete(clean);
    return false;
  }
  return true;
}

function list() {
  const now = Date.now();
  const result = [];
  for (const [ip, entry] of bans) {
    if (entry.until && now > entry.until) { bans.delete(ip); continue; }
    result.push({
      ip,
      reason: entry.reason,
      bannedAt: entry.bannedAt,
      until: entry.until,
      remainingMin: entry.until ? Math.ceil((entry.until - now) / 60000) : null
    });
  }
  return result;
}

module.exports = { ban, unban, isBanned, list };
