const sharp = require('sharp');
const fs    = require('fs');
const path  = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'artistes');

async function run() {
  if (!fs.existsSync(DIR)) { console.log('Dossier artistes introuvable:', DIR); process.exit(1); }

  const files = fs.readdirSync(DIR).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
  if (!files.length) { console.log('Aucune image à convertir.'); return; }

  console.log(`${files.length} image(s) à convertir…`);

  for (const file of files) {
    const src  = path.join(DIR, file);
    const dest = path.join(DIR, file.replace(/\.(jpg|jpeg|png)$/i, '.webp'));
    try {
      await sharp(src).webp({ quality: 80 }).toFile(dest);
      const before = (fs.statSync(src).size  / 1024).toFixed(0);
      const after  = (fs.statSync(dest).size / 1024).toFixed(0);
      console.log(`✓ ${file} → ${path.basename(dest)}  (${before} KB → ${after} KB)`);
      fs.unlinkSync(src);
    } catch (e) {
      console.error(`✗ ${file}:`, e.message);
    }
  }
  console.log('Terminé.');
}

run();
