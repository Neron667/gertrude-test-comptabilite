// Flux d'abonnement : un logiciel d'agenda ne peut pas se connecter, le jeton de l'URL fait foi.
const express  = require('express');
const router   = express.Router();
const settings = require('../config/settings');
const agenda   = require('../utils/agenda');

router.get('/:token([a-f0-9]{64}).ics', async (req, res, next) => {
  try {
    const expected = await settings.get('agenda_token');
    if (!expected || req.params.token !== expected) return next();
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="gertrude-festival.ics"',
      'Cache-Control': 'private, max-age=300',
      'X-Robots-Tag': 'noindex',
    });
    res.send(await agenda.buildFeed());
  } catch (err) { next(err); }
});

module.exports = router;
