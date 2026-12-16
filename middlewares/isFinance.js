function isFinance(req, res, next) {
  if (req.user && (req.user.is_admin || req.user.is_treasurer)) return next();
  if (!req.user) {
    if (req.get('X-Requested-With') === 'gfApi') return res.status(401).json({ error: 'Session expirée.' });
    return res.redirect('/auth/login?redirect=' + encodeURIComponent(req.originalUrl));
  }
  if (req.get('X-Requested-With') === 'gfApi') return res.status(403).json({ error: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.' });
  res.status(403).render('error.hbs', {
    errorCode: '403',
    errorTitle: 'Accès refusé',
    errorMessage: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.'
  });
}

module.exports = isFinance;
