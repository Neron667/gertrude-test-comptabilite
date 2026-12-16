const express = require('express');
const router = express.Router();

router.get('/', (req, res) => {
  res.render('info.hbs');
});


module.exports = router;