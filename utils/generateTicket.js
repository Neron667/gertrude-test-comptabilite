const PDFDocument = require('pdfkit');
const fs          = require('fs');
const QRCode      = require('qrcode');
const path        = require('path');
const sharp       = require('sharp');
const editions    = require('./editions');

const C = {
  navy:   '#000026',
  blue:   '#00007C',
  yellow: '#FFDE00',
  amber:  '#FEC00E',
  pink:   '#EF5CA1',
  magenta:'#ED0980',
  lgreen: '#83F379',
  green:  '#2AC255',
  white:  '#FFFFFF',
};

function archPath(cx, cy, rx, ry) {
  return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 0 1 ${cx + rx} ${cy} Z`;
}

async function generateTicket(billetData, userData, outputPath, codeUnique, extraData = {}) {
  return new Promise(async (resolve, reject) => {

    const edition = editions.byId(billetData.edition_id);
    const W    = 620;
    const H    = 270;
    const PERF = 430;

    const doc    = new PDFDocument({ size: [W, H], margin: 0, info: { Title: `Billet ${edition.nom}` } });
    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    // ── Polices ─────────────────────────────────────
    const fontDir  = path.join(__dirname, '../public/fonts');
    const boldPath = path.join(fontDir, 'Classica-Bold.ttf');
    const bookPath = path.join(fontDir, 'Classica-Book.ttf');
    if (fs.existsSync(boldPath)) doc.registerFont('ClassicaBold', boldPath);
    if (fs.existsSync(bookPath)) doc.registerFont('ClassicaBook', bookPath);
    const BOLD = fs.existsSync(boldPath) ? 'ClassicaBold' : 'Helvetica-Bold';
    const BOOK = fs.existsSync(bookPath) ? 'ClassicaBook' : 'Helvetica';

    // ══════════════════════════════════════════════
    // PARAMÈTRES CUSTOM (billet "Autre")
    // ══════════════════════════════════════════════
    const nomBilletOverride = extraData.billetTitre || null;
    const stubColor         = extraData.stubColor   || C.yellow;
    const bgOpacity         = extraData.bgOpacity   !== undefined ? extraData.bgOpacity : 0.07;
    const prixOverride      = extraData.prixOverride !== undefined && extraData.prixOverride !== null
                              ? extraData.prixOverride : null;

    // ══════════════════════════════════════════════
    // PHOTO DE FOND — galerie aléatoire selon type
    // ══════════════════════════════════════════════
    let photoPath = path.join(__dirname, '../public/images/wallpaper.jpg');
    if (extraData.customBgPath && fs.existsSync(extraData.customBgPath)) {
      photoPath = extraData.customBgPath;
    } else if (billetData.photo_gallery) {
      const galleryDir = path.join(__dirname, '../public/images', billetData.photo_gallery);
      if (fs.existsSync(galleryDir)) {
        const files = fs.readdirSync(galleryDir).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
        if (files.length > 0) {
          const randomFile = files[Math.floor(Math.random() * files.length)];
          photoPath = path.join(galleryDir, randomFile);
        }
      }
    }

    // Fond blanc pour l'impression
    doc.rect(0, 0, W, H).fill('#FFFFFF');

    if (fs.existsSync(photoPath)) {
      try {
        const photoBuf = await sharp(photoPath).resize(W, H, { fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
        doc.save().opacity(bgOpacity);
        doc.image(photoBuf, 0, 0, { width: W, height: H });
        doc.restore();
      } catch (e) {
        console.warn('⚠️  Photo de fond ignorée:', e.message);
      }
    }

    // Léger fond crème sur le panneau gauche
    doc.save().opacity(0.04).rect(0, 0, PERF, H).fill(C.navy).restore();

    // ══════════════════════════════════════════════
    // BANDE COLORÉE
    // ══════════════════════════════════════════════
    const strip = [C.yellow, C.amber, C.lgreen, C.green, C.pink, C.magenta];
    const sw = PERF / strip.length;
    strip.forEach((col, i) => {
      doc.rect(i * sw, 0, sw, 5).fill(col);
    });

    // ══════════════════════════════════════════════
    // LOGO
    // ══════════════════════════════════════════════
    const padL = 28;
    const logoPath = path.join(__dirname, '../public/images/logoheader3.png');
    if (fs.existsSync(logoPath)) {
      doc.image(logoPath, padL, 14, { fit: [210, 75], align: 'left' });
    }

    // ══════════════════════════════════════════════
    // CONTENU — infos billet
    // ══════════════════════════════════════════════

    // Ligne séparatrice
    doc.save().opacity(0.18)
       .rect(padL, 97, PERF - padL - 24, 0.8).fill(C.navy)
       .restore();

    const nomBillet = (nomBilletOverride || billetData.nom || 'BILLET').toUpperCase();
    doc.font(BOLD).fontSize(20).fillColor(C.navy)
       .text(nomBillet, padL, 106, { width: PERF - padL - 24, lineBreak: false });

    doc.font(BOLD).fontSize(10).fillColor(C.green)
       .text((userData.username || '').toUpperCase(), padL, 135, {
         width: PERF - padL - 24, lineBreak: false, characterSpacing: 0.8
       });

    doc.save().opacity(0.55)
       .font(BOOK).fontSize(7.5).fillColor(C.navy)
       .text(userData.email || '', padL, 151, { width: PERF - padL - 24, lineBreak: false })
       .restore();

    doc.font(BOLD).fontSize(7).fillColor(C.blue)
       .text(editions.ticketLine(edition), padL, H - 46, {
         width: PERF - padL - 24, lineBreak: false, characterSpacing: 0.5
       });

    const prixAffiche = prixOverride !== null ? prixOverride : (billetData.prix ? Number(billetData.prix) : 0);
    if (prixAffiche > 0) {
      doc.font(BOLD).fontSize(11).fillColor(C.magenta)
         .text(`${prixAffiche} €`, padL, H - 29, { lineBreak: false });
    }

    // ══════════════════════════════════════════════
    // LOGO SPONSOR ou CUSTOM — zone top-right du panneau gauche
    // ══════════════════════════════════════════════
    const overlayLogoPath = extraData.customLogoPath || extraData.sponsorLogoPath || null;
    if (overlayLogoPath && fs.existsSync(overlayLogoPath)) {
      try {
        const logoMaxW = 148;
        const logoMaxH = 58;
        const logoX    = 248;
        const logoY    = 16;

        const logoBuf = await sharp(overlayLogoPath)
          .resize(logoMaxW * 2, logoMaxH * 2, { fit: 'inside', withoutEnlargement: true })
          .toBuffer();

        // Séparateur vertical léger
        doc.save().opacity(0.12)
           .moveTo(240, 18).lineTo(240, 86)
           .strokeColor(C.navy).lineWidth(0.6).stroke()
           .restore();

        doc.image(logoBuf, logoX, logoY, { fit: [logoMaxW, logoMaxH] });

        doc.save().opacity(0.35)
           .font(BOLD).fontSize(5.5).fillColor(C.navy)
           .text('PARTENAIRE', logoX, logoY + logoMaxH + 4, {
             width: logoMaxW, align: 'left', characterSpacing: 1.5
           }).restore();
      } catch (e) {
        console.warn('⚠️  Logo sponsor ignoré:', e.message);
      }
    }

    // ══════════════════════════════════════════════
    // PERFORATION
    // ══════════════════════════════════════════════
    doc.save()
       .dash(3, { space: 5 })
       .moveTo(PERF, 12).lineTo(PERF, H - 12)
       .strokeColor(C.navy).opacity(0.2).lineWidth(0.7)
       .stroke().restore();

    // ══════════════════════════════════════════════
    // STUB DROIT — fond jaune
    // ══════════════════════════════════════════════
    const stubX = PERF + 14;
    const stubW = W - PERF - 14;

    doc.rect(PERF, 0, W - PERF, H).fill(stubColor);

    doc.save();
    doc.rect(PERF, 0, W - PERF, H).clip();
    [
      { rx: 160, ry: 120, op: 0.07 },
      { rx: 110, ry: 82,  op: 0.07 },
      { rx: 68,  ry: 50,  op: 0.08 },
    ].forEach(({ rx, ry, op }) => {
      doc.save().opacity(op)
         .path(archPath(W, H + 10, rx, ry))
         .fill(C.navy).restore();
    });
    doc.restore();

    doc.font(BOLD).fontSize(7).fillColor(C.navy)
       .text('ENTRÉE', stubX, 14, { width: stubW, align: 'center', characterSpacing: 4 });

    const lw = 28;
    doc.save().opacity(0.4)
       .rect(stubX + (stubW - lw) / 2, 25, lw, 1).fill(C.navy)
       .restore();

    // ── QR Code ──────────────────────────────────
    try {
      const qrDataUrl = await QRCode.toDataURL(codeUnique, {
        width: 180, margin: 1,
        color: { dark: '#000026', light: '#FFFFFF' }
      });
      const qrBuf  = Buffer.from(qrDataUrl.split(',')[1], 'base64');
      const qrSize = 130;
      const qrX    = stubX + (stubW - qrSize) / 2;
      const qrY    = (H - qrSize) / 2 - 6;

      doc.save().opacity(0.12)
         .rect(qrX + 3, qrY + 3, qrSize, qrSize).fill(C.navy)
         .restore();
      doc.rect(qrX, qrY, qrSize, qrSize).fill(C.white);
      doc.image(qrBuf, qrX, qrY, { width: qrSize, height: qrSize });

      doc.font(BOLD).fontSize(4.8).fillColor(C.navy)
         .text(codeUnique, stubX, qrY + qrSize + 6, {
           width: stubW, align: 'center', characterSpacing: 1
         });

      doc.save().opacity(0.5)
         .font(BOLD).fontSize(5.5).fillColor(C.navy)
         .text('GERTRUDE FESTIVAL', stubX, H - 14, {
           width: stubW, align: 'center', characterSpacing: 1.5
         }).restore();

    } catch (err) {
      reject(err); return;
    }

    doc.end();
    stream.on('finish', () => resolve(outputPath));
    stream.on('error', reject);
  });
}

module.exports = generateTicket;
