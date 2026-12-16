const banList     = require('./banList');
const activeUsers = require('./activeUsers');

const threats  = new Map();
const reqCounts = new Map(); // ip → [timestamps]
const TTL       = 30 * 60 * 1000;
const MAX_SIG   = 20;

const DDOS_THRESHOLD  = 150; // req/min
const FLOOD404_LIMIT  = 8;   // 404s in 2 min

// Signaux qui font d'une IP une menace ; les autres (404 isolé) restent dans son historique
const THREAT_TYPES = ['ddos', 'scan', 'injection', 'flood404'];

const SCAN_PATHS = [
  /\/\.env/i, /\/\.git/i, /\/\.htaccess/i, /\/\.aws/i, /\/web\.config/i,
  /\/wp-admin/i, /\/wp-login/i, /\/wordpress/i, /\/phpMyAdmin/i,
  /\/admin\.php/i, /\/config\.php/i, /\/setup\.php/i, /\/install\.php/i,
  /\/shell/i, /\/cmd\.php/i, /\/eval/i, /\/proc\//i, /\/etc\/passwd/i,
  /\/xmlrpc\.php/i, /\/cgi-bin/i, /\/phpmyadmin/i,
];

const INJECT_PATTERNS = [
  /union\s+select/i, /drop\s+table/i, /'\s*or\s+'?1/i, /--\s*$/,
  /xp_cmdshell/i, /<script/i, /javascript:/i, /onerror\s*=/i,
  /\.\.\//, /\.\.\\/,
];

// Callbacks pour notifier le panel en temps réel
const alertListeners = new Set();
function onAlert(cb)    { alertListeners.add(cb); }
function offAlert(cb)   { alertListeners.delete(cb); }
function _emit(ip, type, detail) {
  alertListeners.forEach(cb => {
    try { cb({ ip, type, detail, ts: Date.now() }); } catch { alertListeners.delete(cb); }
  });
}

function signal(ip, type, detail) {
  const entry = threats.get(ip) || { firstSeen: Date.now(), signals: [] };
  entry.signals.push({ type, detail, ts: Date.now() });
  if (entry.signals.length > MAX_SIG) entry.signals.shift();
  entry.lastSeen = Date.now();
  threats.set(ip, entry);
  // Une page introuvable isolée n'est pas une menace : seuls les signaux comptés comme tels sont diffusés
  if (THREAT_TYPES.includes(type)) _emit(ip, type, detail);
}

function checkDDoS(ip) {
  const now    = Date.now();
  const cutoff = now - 60000;
  const counts = (reqCounts.get(ip) || []).filter(ts => ts > cutoff);
  counts.push(now);
  reqCounts.set(ip, counts);

  if (counts.length > DDOS_THRESHOLD) {
    signal(ip, 'ddos', `${counts.length} req/min`);
    if (!banList.isBanned(ip)) {
      banList.ban(ip, 60 * 60 * 1000, 'Auto-ban DDoS');
      activeUsers.remove(ip);
    }
    return true;
  }
  return false;
}

setInterval(() => {
  const cutoff = Date.now() - 60000;
  for (const [ip, stamps] of reqCounts) {
    if (!stamps.length || stamps[stamps.length - 1] < cutoff) reqCounts.delete(ip);
  }
  const stale = Date.now() - TTL;
  for (const [ip, entry] of threats) {
    if (entry.lastSeen < stale) threats.delete(ip);
  }
}, 5 * 60 * 1000).unref();

function check404(ip, path) {
  const cutoff    = Date.now() - 2 * 60 * 1000;
  const entry     = threats.get(ip);
  const recent404 = (entry?.signals || []).filter(s => s.type === '404' && s.ts > cutoff);
  if (recent404.length >= FLOOD404_LIMIT) {
    signal(ip, 'flood404', path);
  } else {
    signal(ip, '404', path);
  }
}

function inspect(ip, req) {
  if (checkDDoS(ip)) return;

  const url = req.originalUrl || req.path || '';

  for (const p of SCAN_PATHS) {
    if (p.test(req.path)) { signal(ip, 'scan', req.path); return; }
  }
  for (const p of INJECT_PATTERNS) {
    if (p.test(url)) { signal(ip, 'injection', url.slice(0, 120)); return; }
  }
}

function list() {
  const cutoff = Date.now() - TTL;
  const result = [];
  for (const [ip, entry] of threats) {
    if (entry.lastSeen < cutoff) { threats.delete(ip); continue; }
    const types = [...new Set(entry.signals.map(s => s.type))];
    if (types.some(t => THREAT_TYPES.includes(t))) {
      result.push({ ip, entry, types });
    }
  }
  return result.sort((a, b) => b.entry.lastSeen - a.entry.lastSeen);
}

function count() { return list().length; }

module.exports = { inspect, check404, list, count, onAlert, offAlert };
