// Un appel fetch suit les redirections et recevrait la page de connexion en 200 :
// il doit obtenir un statut exploitable pour ne pas confondre session expirée et coupure réseau.
function wantsJson(req) {
    if (req.get('X-Requested-With')) return true;
    if (req.method !== 'GET' && req.is('application/json')) return true;
    const accept = req.get('Accept') || '';
    return !accept.includes('text/html');
}

function isScannerOrAdmin(req, res, next) {
    if (req.user && (req.user.is_admin || req.user.is_scanner)) {
        next();
    } else if (!req.user) {
        if (wantsJson(req)) return res.status(401).json({ error: 'Session expirée.' });
        const target = req.method === 'GET' ? req.originalUrl : (req.baseUrl || '/check');
        res.redirect('/auth/login?redirect=' + encodeURIComponent(target));
    } else {
        if (wantsJson(req)) return res.status(403).json({ error: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.' });
        res.status(403).render('error.hbs', {
            errorCode:    '403',
            errorTitle:   'Accès refusé',
            errorMessage: 'Accès réservé. Ce compte n\'a pas les droits nécessaires.',
        });
    }
}

module.exports = isScannerOrAdmin;
