const express = require('express');
const router = express.Router();

// Ancienne page d'accueil du rôle scanner : /check affiche déjà la progression des entrées
router.get('/', (req, res) => res.redirect(301, '/check'));

module.exports = router;
