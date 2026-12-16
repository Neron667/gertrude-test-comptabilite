// Signature électronique de PDF : stockage privé, tamponnage des signatures,
// certificat de preuve et emails. Les fichiers vivent dans DATA_DIR/signatures,
// jamais servis statiquement : ils ne sortent que par les routes contrôlées.
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const { PDFDocument, rgb, degrees } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const db       = require('../app');
const sendEmail = require('./sendEmail');
const errorLog = require('./errorLog');
const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');

const ROOT = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'signatures');
const DOWNLOAD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // lien de téléchargement après complétion
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;       // au-delà, l'email ne contient que le lien
const TZ = 'Europe/Brussels';
const METHOD_LABELS = { draw: 'signature dessinée', type: 'nom écrit', import: 'image importée' };
const NAVY = rgb(0, 0, 0.15);
const BLUE = rgb(0, 0, 0.486);
const GREY = rgb(0.4, 0.42, 0.47);
// Polices embarquées : les polices standard PDF s'arrêtent à WinAnsi et ne
// sauraient pas écrire un nom comme « Łukasz » dans le certificat.
const FONT_DIR = path.join(__dirname, '../public/fonts');
const fontRegular = fs.readFileSync(path.join(FONT_DIR, 'poppins.regular.ttf'));
const fontMedium  = fs.readFileSync(path.join(FONT_DIR, 'Poppins-Medium.ttf'));

const docDir       = id => path.join(ROOT, String(Number(id)));
const originalPath = id => path.join(docDir(id), 'original.pdf');
const signedPath   = doc => path.join(docDir(doc.id), doc.signed_file_name);
const publicPath   = doc => path.join(docDir(doc.id), doc.public_file_name);
const sha256       = buf => crypto.createHash('sha256').update(buf).digest('hex');
const newToken     = () => crypto.randomBytes(32).toString('hex');

function signerUrl(token) {
  const base = process.env.BASE_URL || 'https://www.gertrudefestival.be';
  return `${base}/signer/${token}`;
}

function fmtDate(value) {
  if (!value) return null;
  return new Intl.DateTimeFormat('fr-BE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function fmtDay(value) {
  return new Intl.DateTimeFormat('fr-BE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(value));
}

function slugify(text) {
  const slug = String(text).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60);
  return slug || 'document';
}

// Refuse ce qui n'est pas un PDF exploitable. pdf-lib rejette les PDF chiffrés,
// qu'il ne saurait pas tamponner : mieux vaut l'apprendre à l'envoi qu'à la fin.
async function inspectPdf(buffer) {
  if (buffer.subarray(0, 1024).indexOf('%PDF-') === -1) throw new Error('Ce fichier n\'est pas un PDF.');
  let pdf;
  try {
    pdf = await PDFDocument.load(buffer);
  } catch (err) {
    if (err.name === 'EncryptedPDFError' || /encrypted/i.test(err.message)) {
      throw new Error('Ce PDF est protégé par mot de passe : retire la protection puis réessaie.');
    }
    throw new Error('Ce PDF est illisible ou corrompu.');
  }
  return { pageCount: pdf.getPageCount() };
}

// Un caractère absent de la police s'afficherait en carré vide : on retire
// d'abord ses diacritiques, sinon on le remplace par un point d'interrogation.
function pdfSafe(font, text) {
  const supported = new Set(font.getCharacterSet());
  const has = c => supported.has(c.codePointAt(0));
  return Array.from(String(text == null ? '' : text).replace(/[\r\n\t]+/g, ' ')).map(c => {
    if (has(c)) return c;
    const base = c.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    return base && Array.from(base).every(has) ? base : '?';
  }).join('');
}

function fitText(font, text, maxWidth, size) {
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -2) + '…';
  return t;
}

// Convertit un point de la page affichée (u, v entre 0 et 1, origine en haut à
// gauche) en coordonnées PDF, selon la rotation et la crop box de la page.
function displayGeometry(page) {
  const box = page.getCropBox();
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  const toPdf = (u, v) => {
    switch (rotation) {
      case 90:  return { x: box.x + v * box.width,       y: box.y + u * box.height };
      case 180: return { x: box.x + (1 - u) * box.width, y: box.y + v * box.height };
      case 270: return { x: box.x + (1 - v) * box.width, y: box.y + (1 - u) * box.height };
      default:  return { x: box.x + u * box.width,       y: box.y + (1 - v) * box.height };
    }
  };
  return {
    rotation,
    width:  sideways ? box.height : box.width,
    height: sideways ? box.width : box.height,
    toPdf,
  };
}

// Dessine la signature et sa légende dans l'encart. Le placement se raisonne
// dans le repère affiché, puis l'ancre est convertie : l'encre reste droite même
// sur une page tournée.
function stampField(page, field, image, font, caption) {
  const geo = displayGeometry(page);
  const boxW = field.w * geo.width;
  const boxH = field.h * geo.height;
  const captionH = Math.min(Math.max(boxH * 0.2, 5), 10);
  const size = Math.max(captionH * 0.72, 3.5);
  const inkH = boxH - captionH;

  const scale = Math.min(boxW / image.width, inkH / image.height);
  const drawW = image.width * scale;
  const drawH = image.height * scale;
  const offsetX = (boxW - drawW) / 2;
  const offsetY = (inkH - drawH) / 2;

  const inkAnchor = geo.toPdf(
    field.x + offsetX / geo.width,
    field.y + (offsetY + drawH) / geo.height
  );
  page.drawImage(image, {
    x: inkAnchor.x, y: inkAnchor.y, width: drawW, height: drawH, rotate: degrees(geo.rotation),
  });

  const textAnchor = geo.toPdf(field.x, field.y + (boxH - captionH * 0.2) / geo.height);
  page.drawText(fitText(font, pdfSafe(font, caption), boxW, size), {
    x: textAnchor.x, y: textAnchor.y, size, font, color: BLUE, rotate: degrees(geo.rotation),
  });
}

function drawBoxLines(page, field, rawLines, font) {
  const geo = displayGeometry(page);
  const boxW = field.w * geo.width;
  const boxH = field.h * geo.height;
  const maxW = boxW * 0.94;
  const lines = rawLines.map(line => pdfSafe(font, line));

  let size = Math.min(boxH / (lines.length * 1.3), 14);
  const widest = Math.max(...lines.map(line => font.widthOfTextAtSize(line, size)));
  if (widest > maxW) size = Math.max(size * maxW / widest, 3.5);

  const lineH = size * 1.25;
  const top = (boxH - lineH * lines.length) / 2;
  lines.forEach((line, i) => {
    const text = fitText(font, line, maxW, size);
    const dx = (boxW - font.widthOfTextAtSize(text, size)) / 2;
    const anchor = geo.toPdf(field.x + dx / geo.width, field.y + (top + lineH * i + size * 0.95) / geo.height);
    page.drawText(text, { x: anchor.x, y: anchor.y, size, font, color: BLUE, rotate: degrees(geo.rotation) });
  });
}

function stampFields(pdf, signers, font, drawSignature) {
  const pages = pdf.getPages();
  for (const signer of signers) {
    for (const field of signer.fields) {
      const page = pages[field.page - 1];
      if (field.type === 'date') drawBoxLines(page, field, [fmtDay(signer.signed_at)], font);
      else drawSignature(page, field, signer);
    }
  }
}

async function openOriginal(originalBytes) {
  const pdf = await PDFDocument.load(originalBytes);
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fontRegular, { subset: true });
  return { pdf, font };
}

async function stampSignatures(pdf, signers, font) {
  const embedded = new Map();
  for (const signer of signers) embedded.set(signer.id, await pdf.embedPng(signer.signature_png));
  stampFields(pdf, signers, font, (page, field, signer) => {
    const caption = `Signé par ${signer.name} le ${fmtDate(signer.signed_at)}`;
    stampField(page, field, embedded.get(signer.id), font, caption);
  });
  return embedded;
}

// Version diffusable : signatures visibles, mais ni certificat ni donnée de contact.
async function buildPublicPdf(signers, originalBytes) {
  const { pdf, font } = await openOriginal(originalBytes);
  await stampSignatures(pdf, signers, font);
  return Buffer.from(await pdf.save());
}

// Page(s) de preuve ajoutées en fin de document : empreinte de l'original et
// traces de chaque signature.
async function appendCertificate(pdf, doc, signers, embedded, font, bold, completedAt) {
  const W = 595.28, H = 841.89, M = 50;
  let page, y;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const text = (value, { f = font, size = 10, color = NAVY, x = M, gap = 15 } = {}) => {
    page.drawText(fitText(f, pdfSafe(f, value), W - x - M, size), { x, y, size, font: f, color });
    y -= gap;
  };

  newPage();
  page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: BLUE });
  text('Certificat de signature électronique', { f: bold, size: 18, color: BLUE, gap: 26 });
  text(doc.titre, { f: bold, size: 12, gap: 20 });
  text(`Fichier d'origine : ${doc.original_name}`);
  text(`Pages : ${doc.page_count} (hors certificat)`);
  text(`Envoyé par : ${doc.created_by_name || 'Gertrude Festival'}, le ${fmtDate(doc.created_at)} (heure de Bruxelles)`);
  text(`Terminé le : ${fmtDate(completedAt)} (heure de Bruxelles)`, { gap: 22 });
  text('Empreinte SHA-256 du document d\'origine', { f: bold, size: 9, gap: 13 });
  text(doc.original_sha256, { size: 8.5, gap: 28 });

  for (const signer of signers) {
    if (y < M + 130) newPage();
    page.drawLine({ start: { x: M, y: y + 12 }, end: { x: W - M, y: y + 12 }, thickness: 0.5, color: GREY });
    const top = y;
    text(signer.name, { f: bold, size: 12, gap: 16 });
    text(signer.email, { gap: 14 });
    text(`Document ouvert : ${fmtDate(signer.viewed_at) || 'non renseigné'}`, { size: 9, gap: 13 });
    text(`Signé : ${fmtDate(signer.signed_at)} (${METHOD_LABELS[signer.signature_method]})`, { size: 9, gap: 13 });
    text(`Adresse IP : ${signer.signed_ip || 'inconnue'}`, { size: 9, gap: 13 });
    text(`Navigateur : ${signer.signed_user_agent || 'inconnu'}`, { size: 7.5, color: GREY, gap: 12 });
    text('Consentement à signer électroniquement donné avant validation.', { size: 7.5, color: GREY, gap: 26 });

    const image = embedded.get(signer.id);
    const scale = Math.min(150 / image.width, 56 / image.height);
    page.drawImage(image, {
      x: W - M - image.width * scale, y: top - image.height * scale + 8,
      width: image.width * scale, height: image.height * scale,
    });
  }

  if (y < M + 60) newPage();
  y -= 6;
  for (const line of [
    'Signature électronique simple au sens du règlement (UE) n° 910/2014 (eIDAS). Chaque signataire a été',
    'identifié par la possession d\'un lien personnel envoyé à son adresse email. Pour vérifier le document',
    'd\'origine, comparer son empreinte SHA-256 à celle indiquée ci-dessus.',
  ]) text(line, { size: 8, color: GREY, gap: 11 });
}

async function buildArchivePdf(doc, signers, originalBytes, completedAt) {
  const { pdf, font } = await openOriginal(originalBytes);
  const bold = await pdf.embedFont(fontMedium, { subset: true });
  const embedded = await stampSignatures(pdf, signers, font);
  await appendCertificate(pdf, doc, signers, embedded, font, bold, completedAt);
  return Buffer.from(await pdf.save());
}

function writeAtomic(target, bytes) {
  fs.writeFileSync(`${target}.tmp`, bytes);
  fs.renameSync(`${target}.tmp`, target);
}

async function loadSigners(documentId) {
  const { rows } = await db.query(
    'SELECT * FROM signature_signers WHERE document_id = $1 ORDER BY position, id', [documentId]
  );
  return rows;
}

// Termine le document si tout le monde a signé. L'UPDATE conditionnel sert de
// verrou : si deux signataires valident en même temps, un seul génère le PDF.
async function finalize(documentId) {
  const claim = await db.query(
    `UPDATE signature_documents SET status = 'finalizing'
      WHERE id = $1 AND status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM signature_signers WHERE document_id = $1 AND signed_at IS NULL)
      RETURNING *`,
    [documentId]
  );
  if (!claim.rows.length) return false;
  const doc = claim.rows[0];

  try {
    const originalBytes = fs.readFileSync(originalPath(doc.id));
    if (sha256(originalBytes) !== doc.original_sha256) {
      throw new Error('Empreinte du fichier d\'origine différente de celle enregistrée');
    }
    const signers = await loadSigners(doc.id);
    const completedAt = new Date();
    const archive = await buildArchivePdf(doc, signers, originalBytes, completedAt);
    const publicVersion = await buildPublicPdf(signers, originalBytes);

    const slug = slugify(doc.titre);
    const archiveName = `${slug}-signe-complet.pdf`;
    const publicName = `${slug}-signe.pdf`;
    writeAtomic(path.join(docDir(doc.id), archiveName), archive);
    writeAtomic(path.join(docDir(doc.id), publicName), publicVersion);

    const { rows } = await db.query(
      `UPDATE signature_documents
          SET status = 'completed', signed_file_name = $2, signed_sha256 = $3,
              public_file_name = $4, public_sha256 = $5, completed_at = $6, download_token = $7
        WHERE id = $1 RETURNING *`,
      [doc.id, archiveName, sha256(archive), publicName, sha256(publicVersion), completedAt, newToken()]
    );
    // L'envoi ne doit pas retarder ni faire échouer la signature déjà validée
    sendCompletionEmails(rows[0], signers).catch(() => {});
    return true;
  } catch (err) {
    await db.query(`UPDATE signature_documents SET status = 'pending' WHERE id = $1`, [doc.id]);
    errorLog.record('signature', `Finalisation du document ${doc.id} impossible : ${err.message}`, null);
    return false;
  }
}

async function sendInvitation(doc, signer) {
  const url = signerUrl(signer.token);
  const note = doc.message
    ? infoBox(`<strong>Message :</strong><br>${esc(doc.message).replace(/\n/g, '<br>')}`)
    : '';
  const html = emailLayout({
    title: `Document à signer — ${esc(doc.titre)}`,
    badge: 'SIGNATURE',
    badgeIcon: '✍️',
    greeting: `Bonjour ${esc(signer.name)},`,
    bodyHtml:
      paragraph(`${esc(doc.created_by_name || 'Gertrude Festival')} vous invite à signer le document <strong>${esc(doc.titre)}</strong>.`)
      + note
      + button(esc(url), 'Consulter et signer →')
      + infoBox(`Ce lien est personnel, ne le transférez pas. Il est valable jusqu'au <strong>${esc(fmtDate(doc.expires_at))}</strong>.`),
  });
  try {
    await sendEmail(signer.email, `Document à signer : ${doc.titre}`, `Bonjour ${signer.name},\n\nDocument à signer : ${doc.titre}\n${url}`, null, html);
    await db.query('UPDATE signature_signers SET email_sent = true, email_sent_at = now() WHERE id = $1', [signer.id]);
    return true;
  } catch {
    await db.query('UPDATE signature_signers SET email_sent = false WHERE id = $1', [signer.id]);
    return false;
  }
}

// Les documents terminés avant l'existence de la version publique la reçoivent ici.
async function ensurePublicFile(doc) {
  if (doc.public_file_name) return doc;
  const signers = await loadSigners(doc.id);
  const bytes = await buildPublicPdf(signers, fs.readFileSync(originalPath(doc.id)));
  // Ces anciens documents ont leur archive sous le nom -signe.pdf : ne pas l'écraser.
  const fileName = `${slugify(doc.titre)}-signe-public.pdf`;
  writeAtomic(path.join(docDir(doc.id), fileName), bytes);
  const { rows } = await db.query(
    'UPDATE signature_documents SET public_file_name = $2, public_sha256 = $3 WHERE id = $1 RETURNING *',
    [doc.id, fileName, sha256(bytes)]
  );
  return rows[0];
}

async function sendCompletionEmails(doc, signers) {
  const filePath = publicPath(doc);
  const attach = fs.statSync(filePath).size <= MAX_ATTACHMENT_BYTES ? filePath : null;
  const notify = (to, name, url) => {
    const html = emailLayout({
      title: `Document signé — ${esc(doc.titre)}`,
      badge: 'SIGNÉ',
      badgeIcon: '✅',
      greeting: `Bonjour ${esc(name)},`,
      bodyHtml:
        paragraph(`Tous les signataires ont signé <strong>${esc(doc.titre)}</strong>.${attach ? ' Le document final est joint à cet email.' : ''}`)
        + button(esc(url), 'Télécharger le document signé →'),
    });
    return sendEmail(to, `Document signé : ${doc.titre}`, `Tous les signataires ont signé ${doc.titre}.\n${url}`, attach, html)
      .catch(() => {});
  };

  await Promise.all(signers.map(s => notify(s.email, s.name, `${signerUrl(s.token)}/signed.pdf`)));
  const signerEmails = signers.map(s => s.email.toLowerCase());
  if (doc.created_by_email && !signerEmails.includes(doc.created_by_email.toLowerCase())) {
    await notify(doc.created_by_email, doc.created_by_name || 'Gertrude Festival', signerUrl(`copie/${doc.download_token}`));
  }
}

function removeFiles(documentId) {
  fs.rmSync(docDir(documentId), { recursive: true, force: true });
}

module.exports = {
  DOWNLOAD_WINDOW_MS,
  docDir, originalPath, signedPath, publicPath, ensurePublicFile, sha256, newToken, signerUrl, fmtDate, fmtDay,
  inspectPdf, finalize, sendInvitation, loadSigners, removeFiles,
};
