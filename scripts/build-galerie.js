// Génère les images web d'une édition de la galerie et son manifest.
// Usage : node scripts/build-galerie.js <année> <dossier-source>
// Sortie : public/images/galerie/<année>/{640,1024}/*.webp + manifest.json
const sharp = require('sharp');
const fs    = require('fs');
const path  = require('path');

const WIDTHS = [640, 1024];

async function run() {
  const [year, sourceArg] = process.argv.slice(2);
  if (!/^\d{4}$/.test(year || '') || !sourceArg) {
    console.log('Usage : node scripts/build-galerie.js <année> <dossier-source>');
    process.exit(1);
  }

  const source = path.resolve(sourceArg);
  const output = path.join(__dirname, '../public/images/galerie', year);
  const files  = fs.readdirSync(source).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  if (!files.length) { console.log('Aucune image dans', source); process.exit(1); }

  fs.rmSync(output, { recursive: true, force: true });
  for (const width of WIDTHS) fs.mkdirSync(path.join(output, String(width)), { recursive: true });

  const photos = [];
  for (const file of files) {
    const name = path.basename(file, path.extname(file)).replace(/[^\w-]+/g, '_') + '.webp';
    const src  = path.join(source, file);

    for (const width of WIDTHS) {
      await sharp(src).rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 76 })
        .toFile(path.join(output, String(width), name));
    }

    const { width, height } = await sharp(path.join(output, String(WIDTHS[1]), name)).metadata();
    // Aperçu flou affiché tant que la vraie photo n'est pas chargée
    const lqip = await sharp(src).rotate().resize({ width: 16 }).webp({ quality: 30 }).toBuffer();

    photos.push({ name, width, height, lqip: `data:image/webp;base64,${lqip.toString('base64')}` });
    console.log(`✓ ${file} → ${name} (${width}x${height})`);
  }

  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ widths: WIDTHS, photos }));
  console.log(`${photos.length} photo(s) générée(s) dans ${output}`);
}

run();
