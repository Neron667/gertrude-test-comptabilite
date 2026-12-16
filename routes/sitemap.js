const express = require('express');
const router  = express.Router();
const seo     = require('../utils/seo');

const xmlEscape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const PRIORITY = { '/': '1.0', '/billets': '0.9', '/lineUp': '0.9', '/galerie': '0.7', '/info': '0.7' };

// Une entrée par langue, chacune listant ses équivalents (hreflang)
router.get('/', (_req, res) => {
  const urls = [];
  for (const page of seo.PAGES.filter(p => !p.noindex && p.sitemap !== false)) {
    const fr = seo.SITE + seo.localized(page.path, 'fr');
    const en = seo.SITE + seo.localized(page.path, 'en');
    const links = [
      `    <xhtml:link rel="alternate" hreflang="fr" href="${xmlEscape(fr)}"/>`,
      `    <xhtml:link rel="alternate" hreflang="en" href="${xmlEscape(en)}"/>`,
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${xmlEscape(fr)}"/>`,
    ].join('\n');
    for (const loc of [fr, en]) {
      urls.push(`  <url>\n    <loc>${xmlEscape(loc)}</loc>\n    <lastmod>${seo.STARTED_AT}</lastmod>\n    <priority>${PRIORITY[page.path] || '0.5'}</priority>\n${links}\n  </url>`);
    }
  }
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
    + urls.join('\n') + '\n</urlset>\n'
  );
});

module.exports = router;
