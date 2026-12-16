const express = require('express');
const router = express.Router();
const LineUp = require('../models/LineUp');
const Billets = require('../models/Billets');
const settings = require('../config/settings.js');
const seo = require('../utils/seo');

// Événement de l'édition courante : sans date connue, pas d'événement ; une fois passée, plus d'offres
function eventJsonLd(lang, lineUpTable, billetsTable, restrictedMode) {
  const facts = seo.editionFacts(lang);
  if (!facts.iso) return '';
  const ticketsUrl = seo.SITE + seo.localized('/billets', lang);

  const event = {
    '@context': 'https://schema.org',
    '@type': 'MusicEvent',
    name: facts.edition.nom || 'Gertrude Festival',
    startDate: facts.iso,
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: 'Ferme Sainte-Gertrude',
      address: { '@type': 'PostalAddress', streetAddress: 'Sainte-Gertrude 1', addressLocality: facts.lieu, postalCode: '1640', addressCountry: 'BE' },
    },
    organizer: { '@type': 'Organization', name: 'Gertrude Festival ASBL', url: seo.SITE },
    url: seo.SITE + seo.localized('/', lang),
    image: seo.SITE + '/images/og-share.jpg',
    description: seo.text(lang, 'home_desc', facts),
    inLanguage: lang,
    performer: lineUpTable.map(a => ({ '@type': 'MusicGroup', name: a.nom })),
  };

  // Billetterie masquée (mode restreint) ou édition passée : aucune offre annoncée
  if (facts.upcoming && restrictedMode !== 'true' && billetsTable.length) {
    event.offers = billetsTable.map(b => ({
      '@type': 'Offer',
      name: b.nom,
      url: ticketsUrl,
      price: parseFloat(b.prix),
      priceCurrency: 'EUR',
      availability: b.epuise ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
    }));
  }
  return seo.jsonLdScript(event);
}

router.get('/', async (_req, res) => {
  try {
    const [lineUpTable, billetsTable, restrictedMode] = await Promise.all([
      LineUp.list(),
      Billets.list(),
      settings.get('restricted_mode')
    ]);
    const pageJsonLd = eventJsonLd(res.locals.lang, lineUpTable, billetsTable, restrictedMode);
    res.render('index.hbs', { lineUpTable, pageJsonLd });
  } catch (err) {
    console.error('❌ Erreur lineup index:', err);
    res.render('index.hbs', { lineUpTable: [], pageJsonLd: '' });
  }
});

router.get('/cgv', (_req, res) => {
  res.render('cgv.hbs', { hideNav: true });
});

module.exports = router;
