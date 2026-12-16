const express = require('express');
const router  = express.Router();
const db      = require('../app');

// La gestion se fait depuis les fiches : routes/adminSponsorSuivi.js
router.get('/', async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, name, logo_path, since, description, website_url FROM sponsors WHERE active = true ORDER BY sort_order ASC, id ASC'
    );
    res.json(rows);
  } catch (err) {
    res.json([]);
  }
});

module.exports = router;
