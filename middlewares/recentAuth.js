// Actions sensibles du panel (rôles, suppression de compte, remboursement, export nominatif) :
// l'identité doit avoir été prouvée récemment. Une session restée ouverte sur un poste
// partagé ne suffit pas.
const WINDOW_MS = 30 * 60 * 1000;

const isRecent = req => Date.now() - (req.session.authAt || 0) < WINDOW_MS;

function recentAuth(req, res, next) {
  if (isRecent(req)) return next();
  // Un téléchargement (GET) reprend après confirmation ; une action (POST) se relance depuis le panel
  const target = req.method === 'GET' ? req.originalUrl : '/admin';
  const back = '/auth/confirm?redirect=' + encodeURIComponent(target);
  if (req.get('X-Requested-With') === 'gfApi' || req.is('json')) {
    return res.status(403).json({ error: 'Confirmation d\'identité nécessaire pour cette action.', reauth: back });
  }
  res.redirect(303, back);
}

recentAuth.isRecent = isRecent;
module.exports = recentAuth;
