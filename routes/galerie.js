const express = require('express');
const router  = express.Router();
const fs      = require('fs');
const path    = require('path');
const galleryStore = require('../utils/galleryStore');

const GALLERY_DIR = path.join(__dirname, '../public/images/galerie');

// Une année sans photo s'affiche en « coming soon ». Les années viennent des éditions
// créées dans le panel, plus celles déjà publiées avec scripts/build-galerie.js.
const STATIC_YEARS = [2026, 2025];
const editionYears = () => [...new Set([...require('../utils/editions').list().map(e => e.annee), ...STATIC_YEARS])].sort((a, b) => b - a);

// Hauteurs de rangée (px) de la grille justifiée, majorées car les rangées
// s'étirent : servent à calculer l'attribut sizes de chaque photo.
const SIZES_ROW_DESKTOP = 320;
const SIZES_ROW_MOBILE  = 210;

function loadEdition(year) {
  // Le manifest du volume persistant (panel) complète celui du dépôt (script)
  const uploaded = galleryStore.read(year);
  const manifestPath = path.join(GALLERY_DIR, String(year), 'manifest.json');
  const bundled = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { widths: uploaded.widths, photos: [] };
  const entries = [
    ...bundled.photos.map(photo => ({ photo, widths: bundled.widths, base: `/images/galerie/${year}` })),
    ...uploaded.photos.map(photo => ({ photo, widths: uploaded.widths, base: `/files/galerie/${year}` }))
  ];
  if (!entries.length) return { year, photos: [] };

  return {
    year,
    photos: entries.map(({ photo, widths, base }, index) => {
      const url = (width, name) => `${base}/${width}/${encodeURIComponent(name)}`;
      const largest = widths[widths.length - 1];
      const ratio = photo.width / photo.height;
      return {
        number: index + 1,
        width: photo.width,
        height: photo.height,
        ratio: ratio.toFixed(3),
        lqip: photo.lqip,
        src: url(widths[0], photo.name),
        srcset: widths.map(width => `${url(width, photo.name)} ${width}w`).join(', '),
        sizes: `(max-width: 640px) ${Math.round(SIZES_ROW_MOBILE * ratio)}px, ${Math.round(SIZES_ROW_DESKTOP * ratio)}px`,
        full: url(largest, photo.name),
        loading: index < 6 ? 'eager' : 'lazy'
      };
    })
  };
}

router.get('/', (req, res) => {
  const editions = editionYears().map(loadEdition).map(edition => ({ ...edition, subKey: `sub_${edition.year}` }));
  res.render('galerie.hbs', { editions });
});

module.exports = router;
