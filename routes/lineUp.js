const express = require('express');
const router = express.Router();
const LineUp = require('../models/LineUp.js');

// Page publique : les actions d'administration de la programmation sont sous /admin/lineup
router.get('/', async (req, res) => {
  try {
    const lineUpTable = await LineUp.list();
    // req.user vient du middleware global (initiale, is_admin… inclus)
    const user = req.user;
    res.render('lineUp.hbs', {
      lineUpTable, user, role: user ? user.role : null
    });
  } catch (error) {
    console.error('❌ Erreur lors de la récupération de la line-up:', error);
    res.status(500).send('Erreur interne du serveur');
  }
});

module.exports = router;
