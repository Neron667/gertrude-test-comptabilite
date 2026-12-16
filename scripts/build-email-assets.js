// Génère les images des designs d'email (public/images/email). À relancer si la charte change.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '../public/images');
const OUT = path.join(ROOT, 'email');
const NAVY = '#00007C';
const YELLOW = '#FFDE00';
const COLORS = ['#FFDE00', '#FEC00E', '#83F379', '#2AC255', '#EF5CA1', '#ED0980'];

// Motif de la charte : les arches concentriques de la ferme Sainte-Gertrude.
function archGroup(cx, baseY, radius, bandWidth, colors) {
  return colors.map((color, index) => {
    const r = radius - index * bandWidth;
    return `<path d="M ${cx - r} ${baseY} A ${r} ${r} 0 0 1 ${cx + r} ${baseY} Z" fill="${color}"/>`;
  }).join('');
}

function banner({ width, height, background, arches }) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${background}"/>${arches}</svg>`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const logo = sharp(path.join(ROOT, 'logoheader3.png')).resize({ height: 104 });
  await logo.clone().png({ compressionLevel: 9 }).toFile(path.join(OUT, 'logo-jaune.png'));
  const { width, height } = await logo.clone().toBuffer({ resolveWithObject: true }).then(r => r.info);
  const alpha = await logo.clone().ensureAlpha().extractChannel('alpha').toBuffer();
  await sharp({ create: { width, height, channels: 3, background: NAVY } }).joinChannel(alpha).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'logo-bleu.png'));
  await sharp(path.join(ROOT, 'logoheader1.png')).resize(128, 128).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'badge.png'));

  const bands = [...COLORS, NAVY];
  // Arche pleine largeur, logo sous la voûte : l'entrée de la ferme vue de face.
  const archWidth = 1200;
  const archHeight = 500;
  const logoWidth = 400;
  const festivalLogo = await sharp(path.join(ROOT, 'logoheader3.png')).resize({ width: logoWidth }).png().toBuffer();
  const { height: logoHeight } = await sharp(festivalLogo).metadata();
  await sharp(banner({
    width: archWidth, height: archHeight, background: NAVY,
    arches: archGroup(600, archHeight + 60, 640, 44, bands),
  })).composite([{ input: festivalLogo, left: Math.round((archWidth - logoWidth) / 2), top: archHeight - logoHeight - 96 }])
    .png({ compressionLevel: 9 }).toFile(path.join(OUT, 'arches-festival.png'));

  await sharp(banner({
    width: 1200, height: 240, background: YELLOW,
    arches: [150, 450, 750, 1050].map((cx, i) => archGroup(cx, 240, 150, 30, i % 2 ? [NAVY, YELLOW, '#ED0980', YELLOW, NAVY] : ['#ED0980', YELLOW, NAVY, YELLOW, '#ED0980'])).join(''),
  })).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'arches-newsletter.png'));

  await sharp(path.join(ROOT, 'og-share.jpg')).resize(1200, 600, { fit: 'cover', position: 'centre' }).jpeg({ quality: 72, mozjpeg: true }).toFile(path.join(OUT, 'photo.jpg'));
  for (const file of fs.readdirSync(OUT)) console.log(file, Math.round(fs.statSync(path.join(OUT, file)).size / 1024), 'Ko');
}

main().catch(err => { console.error(err); process.exit(1); });
