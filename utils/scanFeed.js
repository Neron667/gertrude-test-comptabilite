// Flux temps réel des scans de billets (dashboard Jour J)
// Ring buffer en mémoire + EventEmitter pour le push SSE vers le panel admin.
const EventEmitter = require('events');

const emitter = new EventEmitter();
const MAX_MEM = 300;
const scans   = []; // { ts, status: 'ok'|'double'|'invalid', nom, billet, code, firstScan, scannedBy }

function record(entry) {
  const e = { ...entry, ts: Date.now() };
  scans.unshift(e);
  if (scans.length > MAX_MEM) scans.pop();
  emitter.emit('scan', e);
  return e;
}

function list(limit = 50) { return scans.slice(0, limit); }
function countDoubles()   { return scans.filter(s => s.status === 'double').length; }

function on(fn)  { emitter.on('scan', fn); }
function off(fn) { emitter.off('scan', fn); }

module.exports = { record, list, countDoubles, on, off };
