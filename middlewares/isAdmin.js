function isAdmin(req, res, next) {
    if (req.user && req.user.is_admin) {
        next();
    } else if (!req.user) {
        // Les appels fetch du panel reçoivent un 401 exploitable plutôt que le HTML de connexion
        if (req.get('X-Requested-With') === 'gfApi') {
            return res.status(401).json({ error: 'Session expirée.' });
        }
        // Une action POST ne peut pas être rejouée en GET après connexion : retour au panel
        const target = req.method === 'GET' ? req.originalUrl : '/admin';
        res.redirect('/auth/login?redirect=' + encodeURIComponent(target));
    } else {
        if (req.get('X-Requested-With') === 'gfApi') return res.status(403).json({ error: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.' });
        res.status(403).render('error.hbs', {
            errorCode:    '403',
            errorTitle:   'Accès refusé',
            errorMessage: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.',
        });
    }
}

module.exports = isAdmin;
