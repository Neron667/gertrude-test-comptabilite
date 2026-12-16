const express  = require('express');
const router   = express.Router();
const panicKey = require('../utils/panicKey');
const panicMode = require('../utils/panicMode');

router.get('/', (req, res) => {
    res.render('panic.hbs', { hideNav: true, error: null });
});

router.post('/unlock', (req, res) => {
    const { key } = req.body;
    if (!panicKey.verify(key)) {
        return res.render('panic.hbs', { hideNav: true, error: 'Clé incorrecte.' });
    }
    panicMode.deactivate();
    res.redirect('/admin');
});

module.exports = router;
