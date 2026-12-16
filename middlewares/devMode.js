const settings = require('../config/settings');

const ALLOWED = [
  '/auth/login',
  '/auth/logout',
  // Suite de la connexion : sans ces chemins, un compte avec 2FA ou Google ne peut plus entrer
  '/auth/2fa',
  '/auth/google',
  '/panic',
  '/webhook',
  '/signer',
  '/vote/',
  '/verifier',
  '/agenda/',
];

async function devMode(req, res, next) {
  // Laisser passer les fichiers statiques
  if (
    req.path.startsWith('/images') ||
    req.path.startsWith('/stylesheets') ||
    req.path.startsWith('/fonts') ||
    req.path.startsWith('/javascripts')
  ) {
    return next();
  }

  let restricted;
  try {
    restricted = await settings.get('restricted_mode');
  } catch {
    return next();
  }
  if (restricted !== 'true') return next();

  // Admins et testers ont accès en mode restreint
  if (req.session.userId && ['admin', 'tester'].includes(req.session.role)) return next();

  // Bloquer la création de compte
  if (req.path.startsWith('/auth/register')) {
    return res.status(503).render('maintenance.hbs', {});
  }

  // Login autorisé
  if (ALLOWED.some(p => req.path.startsWith(p))) return next();

  // Tout le reste → page maintenance
  res.status(503).render('maintenance.hbs', {});
}

module.exports = devMode;
