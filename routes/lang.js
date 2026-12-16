const express = require('express');
const router  = express.Router();
const seo     = require('../utils/seo');

// Reste sur la même page, dans l'URL de la langue choisie
router.get('/:code', (req, res) => {
    const code = ['fr', 'en'].includes(req.params.code) ? req.params.code : null;
    if (code) req.session.lang = code;
    res.redirect(seo.switchTarget(req, code || res.locals.lang || 'fr'));
});

module.exports = router;
