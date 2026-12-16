const visitors = new Map();
const TTL = 5 * 60 * 1000;
const MAX_PAGES = 10;

function _clean(ip) { return ip.replace(/^::ffff:/, ''); }

function touch(ip, user, path) {
  const key      = _clean(ip);
  const existing = visitors.get(key) || { user: null, pages: [] };
  const pages    = existing.pages;

  if (path) {
    const last = pages[pages.length - 1];
    if (!last || last.path !== path) {
      pages.push({ path, ts: Date.now() });
      if (pages.length > MAX_PAGES) pages.shift();
    }
  }

  visitors.set(key, { ts: Date.now(), user: user || null, pages });
}

function count() {
  const cutoff = Date.now() - TTL;
  let n = 0;
  for (const [ip, data] of visitors) {
    if (data.ts < cutoff) visitors.delete(ip);
    else n++;
  }
  return n;
}

function list() {
  const cutoff = Date.now() - TTL;
  const result = [];
  for (const [ip, data] of visitors) {
    if (data.ts < cutoff) { visitors.delete(ip); continue; }
    result.push({ ip, user: data.user, lastSeen: data.ts, pages: data.pages });
  }
  return result.sort((a, b) => b.lastSeen - a.lastSeen);
}

function remove(ip) {
  visitors.delete(_clean(ip));
}

module.exports = { touch, count, list, remove };
