// Journal des événements d'authentification — ring buffer + JSONL (même pattern
// que auditLog). Alimenté par routes/auth.js, consulté dans le Security Center
// (section Authentification + investigation IP, détection de brute force).
const fs   = require('fs');
const path = require('path');
const { createAppender } = require('./jsonlAppender');

const MAX_MEM  = 2000;
const MAX_DISK = 10000;
const LOG_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'auth_log.jsonl');

// Événements : login_ok, login_fail, login_lock, register, reset_request, reset_done
const entries = [];

function _load() {
  try {
    if (!fs.existsSync(LOG_FILE)) return;
    const lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && entries.length < MAX_MEM; i--) {
      try { entries.push(JSON.parse(lines[i])); } catch {}
    }
  } catch {}
}
_load();
const file = createAppender(LOG_FILE, MAX_DISK);

function record(event, ip, username, detail) {
  const entry = {
    event,
    ip: (ip || '').replace(/^::ffff:/, '') || null,
    username: username || null,
    detail: detail || null,
    ts: Date.now()
  };
  entries.unshift(entry);
  if (entries.length > MAX_MEM) entries.pop();
  try { file.append(entry); } catch {}
}

function list(limit = 300) {
  return entries.slice(0, limit);
}

function forIp(ip) {
  return entries.filter(e => e.ip === ip);
}

// Synthèse pour le panel : volumes 24 h + IPs en brute force (≥ 8 échecs / h)
function stats() {
  const now = Date.now();
  const h1  = now - 3600000;
  const h24 = now - 86400000;
  const last24 = entries.filter(e => e.ts > h24);

  const failsParIp = {};
  for (const e of last24) {
    if (e.event === 'login_fail' && e.ts > h1 && e.ip) {
      failsParIp[e.ip] = (failsParIp[e.ip] || 0) + 1;
    }
  }
  const suspectes = Object.entries(failsParIp)
    .filter(([, n]) => n >= 8)
    .sort((a, b) => b[1] - a[1])
    .map(([ip, fails]) => ({ ip, fails }));

  return {
    ok24:       last24.filter(e => e.event === 'login_ok').length,
    fail24:     last24.filter(e => e.event === 'login_fail').length,
    lock24:     last24.filter(e => e.event === 'login_lock').length,
    register24: last24.filter(e => e.event === 'register').length,
    reset24:    last24.filter(e => e.event === 'reset_request').length,
    suspectes
  };
}

module.exports = { record, list, forIp, stats };
