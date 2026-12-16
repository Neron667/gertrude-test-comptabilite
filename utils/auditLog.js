// Admin action audit trail — append-only JSONL file + in-memory ring buffer
const fs   = require('fs');
const path = require('path');
const { createAppender } = require('./jsonlAppender');

const MAX_MEM  = 1000;
const MAX_DISK = 5000;
const LOG_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'audit_log.jsonl');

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

function record(action, adminId, adminUsername, details) {
  const entry = { action, adminId, adminUsername, details: details || null, ts: Date.now() };
  entries.unshift(entry);
  if (entries.length > MAX_MEM) entries.pop();
  try { file.append(entry); } catch {}
}

function list() { return [...entries]; }

module.exports = { record, list };
