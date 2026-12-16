// Galerie publiée depuis le panel : les photos vivent dans DATA_DIR/galerie (le volume persistant),
// car public/ est réinitialisé à chaque déploiement. Même format que scripts/build-galerie.js.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const WIDTHS = [640, 1024];
const root = () => path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'galerie');
const yearDir = year => path.join(root(), String(year));
const manifestPath = year => path.join(yearDir(year), 'manifest.json');

function read(year) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(year), 'utf8'));
  } catch {
    return { widths: WIDTHS, photos: [] };
  }
}

function write(year, manifest) {
  fs.mkdirSync(yearDir(year), { recursive: true });
  fs.writeFileSync(manifestPath(year), JSON.stringify(manifest));
}

async function addPhoto(year, sourcePath, originalName) {
  const manifest = read(year);
  const base = path.basename(originalName, path.extname(originalName)).replace(/[^\w-]+/g, '_').slice(0, 60) || 'photo';
  const name = `${base}_${Date.now().toString(36)}.webp`;
  for (const width of WIDTHS) {
    fs.mkdirSync(path.join(yearDir(year), String(width)), { recursive: true });
    await sharp(sourcePath).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 76 })
      .toFile(path.join(yearDir(year), String(width), name));
  }
  const { width, height } = await sharp(path.join(yearDir(year), String(WIDTHS[1]), name)).metadata();
  const lqip = await sharp(sourcePath).rotate().resize({ width: 16 }).webp({ quality: 30 }).toBuffer();
  manifest.photos.push({ name, width, height, lqip: `data:image/webp;base64,${lqip.toString('base64')}` });
  write(year, manifest);
  return name;
}

function removePhoto(year, name) {
  if (!/^[\w-]+\.webp$/.test(name)) return false;
  const manifest = read(year);
  const before = manifest.photos.length;
  manifest.photos = manifest.photos.filter(p => p.name !== name);
  if (manifest.photos.length === before) return false;
  for (const width of WIDTHS) fs.rmSync(path.join(yearDir(year), String(width), name), { force: true });
  write(year, manifest);
  return true;
}

module.exports = { read, addPhoto, removePhoto, WIDTHS };
