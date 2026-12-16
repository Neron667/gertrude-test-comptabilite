const EventEmitter = require('events');
const fs   = require('fs');
const path = require('path');
const { createAppender } = require('./jsonlAppender');

const emitter  = new EventEmitter();
const MAX_MEM  = 500;           // en mémoire
const MAX_DISK = 2000;          // lignes max dans le fichier (rotation)
const DATA_DIR  = process.env.DATA_DIR || path.join(__dirname, '../data');
const LOG_FILE  = path.join(DATA_DIR, 'error_log.jsonl');
const RES_FILE  = path.join(DATA_DIR, 'resolved_errors.json');

// Ensemble des timestamps d'erreurs résolues
const resolvedSet = new Set();
function _loadResolved() {
  try {
    if (!fs.existsSync(RES_FILE)) return;
    const arr = JSON.parse(fs.readFileSync(RES_FILE, 'utf8'));
    arr.forEach(ts => resolvedSet.add(ts));
  } catch {}
}
_loadResolved();

function _saveResolved() {
  try {
    const dir = path.dirname(RES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(RES_FILE, JSON.stringify([...resolvedSet]));
  } catch {}
}

const TYPE_COLORS = {
  email:    '#ff6b35',
  db:       '#ED0980',
  auth:     '#FEC00E',
  webhook:  '#a855f7',
  internal: '#ef4444',
};

// Charger depuis le disque au démarrage
const errors = [];
function _loadFromDisk() {
  try {
    if (!fs.existsSync(LOG_FILE)) return;
    const lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').filter(Boolean);
    // Les plus récentes en tête (fichier écrit oldest→newest, on inverse)
    for (let i = lines.length - 1; i >= 0 && errors.length < MAX_MEM; i--) {
      try { errors.push(JSON.parse(lines[i])); } catch {}
    }
  } catch (e) {
    console.error('errorLog: impossible de lire le fichier de logs', e.message);
  }
}
_loadFromDisk();

// Écriture disque : ajout synchrone, rotation asynchrone au-delà du seuil (utils/jsonlAppender.js)
const file = createAppender(LOG_FILE, MAX_DISK, e => console.error('errorLog: rotation impossible', e.message));
function _persist(entry) {
  try {
    file.append(entry);
  } catch (e) {
    console.error('errorLog: impossible d\'écrire le fichier de logs', e.message);
  }
}

function record(type, message, page) {
  const entry = { type, message, page: page || null, ts: Date.now(), color: TYPE_COLORS[type] || '#ff6b35' };
  errors.unshift(entry);
  if (errors.length > MAX_MEM) errors.pop();
  _persist(entry);
  emitter.emit('error-event', entry);
}

function resolveError(ts) {
  resolvedSet.add(Number(ts));
  _saveResolved();
  emitter.emit('error-resolved', Number(ts));
}

function list() {
  return errors.map(e => ({ ...e, resolved: resolvedSet.has(e.ts) }));
}

function on(fn)  { emitter.on('error-event', fn); }
function off(fn) { emitter.off('error-event', fn); }
function onResolved(fn)  { emitter.on('error-resolved', fn); }
function offResolved(fn) { emitter.off('error-resolved', fn); }

module.exports = { record, resolveError, list, on, off, onResolved, offResolved, TYPE_COLORS };
