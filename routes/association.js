const express = require('express');
const router = express.Router();
const seo = require('../utils/seo');

router.get('/', (_req, res) => {
  res.render('association.hbs', { pageJsonLd: seo.jsonLdScript(seo.organizationSchema()) });
});

module.exports = router;
