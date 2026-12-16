const editions = require('../utils/editions');
const panelNotifications = require('../utils/panelNotifications');
const threatDetector = require('../utils/threatDetector');

// Notifications par compte gardées 30 s ; toute action du panel (méthode autre que GET) vide le cache
const NOTIF_TTL = 30000;
const notifCache = new Map();
async function cachedNotifications(user) {
  const hit = notifCache.get(user.id);
  if (hit && Date.now() - hit.at < NOTIF_TTL) return hit.list;
  const list = await panelNotifications.forUser(user);
  notifCache.set(user.id, { at: Date.now(), list });
  return list;
}

// Données de la coque du panel : édition consultée, archives et droits d'affichage du menu
async function panelContext(req, res, next) {
  const edition = editions.selected(req);
  res.locals.panel = {
    edition,
    isArchive: !edition.courante,
    editions: editions.list().map(e => ({ id: e.id, nom: e.nom, courante: e.courante, selected: e.id === edition.id })),
    isTreasurer: !!(req.user && req.user.is_treasurer),
    threatCount: req.user && req.user.is_admin ? threatDetector.count() : 0,
    notifications: []
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') notifCache.clear();
  // Seules les pages affichent la coque : le calcul attend res.render, pour que les exports,
  // téléchargements, pièces jointes et appels fetch n'aient pas à payer ces requêtes
  const isPage = req.method === 'GET' && req.get('X-Requested-With') !== 'gfApi' && !req.path.startsWith('/api/');
  if (isPage && req.user && (req.user.is_admin || req.user.is_treasurer)) {
    const render = res.render.bind(res);
    res.render = (...args) => {
      cachedNotifications(req.user)
        .then(list => { res.locals.panel.notifications = list; },
              error => { console.error('❌ Erreur notifications:', error); })
        .then(() => render(...args))
        .catch(next);
    };
  }
  next();
}

module.exports = panelContext;
