// Panel admin : création et suivi des documents à signer.
const express = require('express');
const fs      = require('fs');
const multer  = require('multer');
const router  = express.Router();
const db      = require('../app');
const isAdmin = require('../middlewares/isAdmin');
const auditLog = require('../utils/auditLog');
const service  = require('../utils/signatureService');
const pluriel  = require('../utils/pluriel');

const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_SIGNERS = 20;
const MAX_FIELDS_PER_SIGNER = 20;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// defParamCharset : sans lui, les accents du nom de fichier arrivent mal décodés
const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: MAX_PDF_BYTES, files: 1 } });

function uploadPdf(req, res, next) {
  upload.single('pdf')(req, res, err => {
    if (!err) return next();
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    res.status(400).json({ error: tooBig ? 'Le PDF dépasse la limite de 20 Mo.' : 'Envoi du fichier impossible.' });
  });
}

function audit(req, action, details) {
  auditLog.record(action, req.session.userId, req.session.username, details);
}

// Valide la liste envoyée par l'éditeur : chaque signataire doit avoir au moins
// un encart, entièrement contenu dans une page existante.
function parseSigners(raw, pageCount) {
  let list;
  try { list = JSON.parse(raw); } catch { throw new Error('Liste des signataires invalide.'); }
  if (!Array.isArray(list) || !list.length) throw new Error('Au moins un signataire est requis.');
  if (list.length > MAX_SIGNERS) throw new Error(`${MAX_SIGNERS} signataires maximum.`);

  const seen = new Set();
  return list.map(item => {
    const name = String(item?.name || '').trim().slice(0, 120);
    const email = String(item?.email || '').trim().toLowerCase().slice(0, 254);
    if (!name) throw new Error('Chaque signataire doit avoir un nom.');
    if (!EMAIL_RE.test(email)) throw new Error(`Email invalide pour ${name}.`);
    if (seen.has(email)) throw new Error(`L'email ${email} est utilisé deux fois.`);
    seen.add(email);

    const rawFields = Array.isArray(item.fields) ? item.fields : [];
    if (!rawFields.length) throw new Error(`Place au moins un encart pour ${name}.`);
    if (rawFields.length > MAX_FIELDS_PER_SIGNER) throw new Error(`Trop d'encarts pour ${name}.`);
    const fields = rawFields.map(f => {
      const field = { type: f?.type === 'date' ? 'date' : 'signature', page: Number(f?.page), x: Number(f?.x), y: Number(f?.y), w: Number(f?.w), h: Number(f?.h) };
      const valid = Number.isInteger(field.page) && field.page >= 1 && field.page <= pageCount
        && [field.x, field.y, field.w, field.h].every(Number.isFinite)
        && field.x >= 0 && field.y >= 0 && field.w >= 0.02 && field.h >= 0.01
        && field.x + field.w <= 1.0001 && field.y + field.h <= 1.0001;
      if (!valid) throw new Error(`Encart invalide pour ${name}.`);
      return field;
    });
    if (!fields.some(f => f.type === 'signature')) throw new Error(`Place au moins un encart de signature pour ${name}.`);
    return { name, email, fields };
  });
}

function presentDocument(doc, signers) {
  const expired = doc.status === 'pending' && new Date(doc.expires_at) < new Date();
  const signedCount = signers.filter(s => s.signed_at).length;
  const allSigned = signedCount === signers.length;
  const label = {
    completed: 'Terminé', cancelled: 'Annulé', finalizing: 'Finalisation',
  }[doc.status] || (expired ? 'Expiré' : (allSigned ? 'À finaliser' : 'En cours'));
  return {
    id: doc.id,
    titre: doc.titre,
    statusLabel: label,
    isDone: doc.status === 'completed',
    isCancelled: doc.status === 'cancelled',
    isOpen: doc.status === 'pending' && !expired && !allSigned,
    needsFinalize: allSigned && doc.status !== 'completed' && doc.status !== 'cancelled',
    signedCount,
    totalSigners: signers.length,
    pageCount: doc.page_count,
    createdAt: service.fmtDate(doc.created_at),
    expiresAt: service.fmtDate(doc.expires_at),
    completedAt: service.fmtDate(doc.completed_at),
    createdBy: doc.created_by_name,
    publicSha256: doc.public_sha256,
    archiveSha256: doc.signed_sha256,
    signers: signers.map(s => ({
      id: s.id,
      name: s.name,
      email: s.email,
      viewedAt: service.fmtDate(s.viewed_at),
      signedAt: service.fmtDate(s.signed_at),
      emailFailed: s.email_sent === false,
      canRemind: !s.signed_at && doc.status === 'pending' && !expired,
    })),
  };
}

router.get('/', isAdmin, async (req, res, next) => {
  try {
    const docs = await db.query('SELECT * FROM signature_documents ORDER BY created_at DESC LIMIT 200');
    const signers = await db.query(
      `SELECT id, document_id, name, email, email_sent, viewed_at, signed_at
         FROM signature_signers WHERE document_id = ANY($1) ORDER BY position, id`,
      [docs.rows.map(d => d.id)]
    );
    const byDoc = new Map();
    for (const s of signers.rows) {
      if (!byDoc.has(s.document_id)) byDoc.set(s.document_id, []);
      byDoc.get(s.document_id).push(s);
    }
    res.render('signatures.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Documents',
      documents: docs.rows.map(d => presentDocument(d, byDoc.get(d.id) || [])),
    });
  } catch (err) { next(err); }
});

router.post('/', isAdmin, uploadPdf, async (req, res) => {
  const titre = String(req.body.titre || '').trim().slice(0, 200);
  const message = String(req.body.message || '').trim().slice(0, 2000) || null;
  const days = Number(req.body.expires_days);
  if (!titre) return res.status(400).json({ error: 'Le titre est obligatoire.' });
  if (!req.file) return res.status(400).json({ error: 'Fichier PDF manquant.' });
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return res.status(400).json({ error: 'Durée de validité invalide.' });
  }

  let pageCount, signers;
  try {
    ({ pageCount } = await service.inspectPdf(req.file.buffer));
    signers = parseSigners(req.body.signers, pageCount);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const client = await db.connect();
  let doc = null;
  const created = [];
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO signature_documents
         (titre, message, original_name, original_sha256, page_count, created_by, created_by_name, created_by_email, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9::int))
       RETURNING *`,
      [titre, message, String(req.file.originalname || 'document.pdf').slice(0, 200),
        service.sha256(req.file.buffer), pageCount, req.user.id, req.user.displayName, req.user.email || null, days]
    );
    doc = inserted.rows[0];
    for (const [position, signer] of signers.entries()) {
      const row = await client.query(
        `INSERT INTO signature_signers (document_id, position, name, email, token, fields)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [doc.id, position, signer.name, signer.email, service.newToken(), JSON.stringify(signer.fields)]
      );
      created.push(row.rows[0]);
    }
    fs.mkdirSync(service.docDir(doc.id), { recursive: true });
    fs.writeFileSync(service.originalPath(doc.id), req.file.buffer);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (doc) service.removeFiles(doc.id);
    console.error('❌ Création document à signer:', err.message);
    return res.status(500).json({ error: 'Création du document impossible.' });
  } finally {
    client.release();
  }

  audit(req, 'signature_create', `Document ${doc.id} « ${titre} », ${pluriel(created.length, 'signataire')}`);
  const sent = await Promise.all(created.map(s => service.sendInvitation(doc, s)));
  res.json({ ok: true, id: doc.id, emailsFailed: sent.filter(ok => !ok).length });
});

router.get('/:id(\\d+)/original.pdf', isAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT id, original_name FROM signature_documents WHERE id = $1', [req.params.id]);
    if (!rows.length) return next();
    res.download(service.originalPath(rows[0].id), rows[0].original_name, err => { if (err && !res.headersSent) next(); });
  } catch (err) { next(err); }
});

const COMPLETED_DOC = `SELECT * FROM signature_documents WHERE id = $1 AND status = 'completed'`;

router.get('/:id(\\d+)/signed.pdf', isAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query(COMPLETED_DOC, [req.params.id]);
    if (!rows.length) return next();
    const doc = await service.ensurePublicFile(rows[0]);
    res.download(service.publicPath(doc), doc.public_file_name, err => { if (err && !res.headersSent) next(); });
  } catch (err) { next(err); }
});

router.get('/:id(\\d+)/archive.pdf', isAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query(COMPLETED_DOC, [req.params.id]);
    if (!rows.length) return next();
    audit(req, 'signature_archive_download', `Document ${rows[0].id}`);
    res.download(service.signedPath(rows[0]), rows[0].signed_file_name, err => { if (err && !res.headersSent) next(); });
  } catch (err) { next(err); }
});

async function loadPendingSigner(req) {
  const { rows } = await db.query(
    `SELECT s.*, row_to_json(d) AS doc
       FROM signature_signers s JOIN signature_documents d ON d.id = s.document_id
      WHERE s.id = $1 AND s.document_id = $2`,
    [req.params.signerId, req.params.id]
  );
  return rows[0] || null;
}

router.post('/:id(\\d+)/signers/:signerId(\\d+)/remind', isAdmin, async (req, res) => {
  try {
    const signer = await loadPendingSigner(req);
    if (!signer) return res.status(404).json({ error: 'Signataire introuvable.' });
    if (signer.signed_at) return res.status(400).json({ error: 'Ce signataire a déjà signé.' });
    if (signer.doc.status !== 'pending' || new Date(signer.doc.expires_at) < new Date()) {
      return res.status(400).json({ error: 'Ce document n\'est plus ouvert à la signature.' });
    }
    const ok = await service.sendInvitation(signer.doc, signer);
    audit(req, 'signature_remind', `Document ${signer.document_id}, relance de ${signer.email}`);
    if (!ok) return res.status(502).json({ error: 'L\'email n\'est pas parti. Le lien peut être copié et transmis à la main.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Relance signataire:', err.message);
    res.status(500).json({ error: 'Relance impossible.' });
  }
});

router.get('/:id(\\d+)/signers/:signerId(\\d+)/link', isAdmin, async (req, res) => {
  try {
    const signer = await loadPendingSigner(req);
    if (!signer) return res.status(404).json({ error: 'Signataire introuvable.' });
    audit(req, 'signature_link_copy', `Document ${signer.document_id}, lien de ${signer.email}`);
    res.json({ url: service.signerUrl(signer.token) });
  } catch (err) {
    console.error('❌ Lien signataire:', err.message);
    res.status(500).json({ error: 'Lien indisponible.' });
  }
});

router.post('/:id(\\d+)/finalize', isAdmin, async (req, res) => {
  try {
    // Remet en attente un document resté bloqué (redémarrage pendant la génération)
    await db.query(`UPDATE signature_documents SET status = 'pending' WHERE id = $1 AND status = 'finalizing'`, [req.params.id]);
    const done = await service.finalize(req.params.id);
    audit(req, 'signature_finalize', `Document ${req.params.id}, ${done ? 'réussi' : 'échec'}`);
    if (!done) return res.status(500).json({ error: 'Génération impossible. Le détail figure dans le journal des erreurs.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Finalisation signature:', err.message);
    res.status(500).json({ error: 'Génération impossible.' });
  }
});

router.post('/:id(\\d+)/cancel', isAdmin, async (req, res) => {
  try {
    const { rowCount } = await db.query(
      `UPDATE signature_documents SET status = 'cancelled', cancelled_at = now()
        WHERE id = $1 AND status = 'pending'`,
      [req.params.id]
    );
    if (!rowCount) return res.status(400).json({ error: 'Ce document ne peut plus être annulé.' });
    audit(req, 'signature_cancel', `Document ${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Annulation signature:', err.message);
    res.status(500).json({ error: 'Annulation impossible.' });
  }
});

router.post('/:id(\\d+)/delete', isAdmin, async (req, res) => {
  try {
    const { rows } = await db.query('DELETE FROM signature_documents WHERE id = $1 RETURNING id, titre', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Document introuvable.' });
    service.removeFiles(rows[0].id);
    audit(req, 'signature_delete', `Document ${rows[0].id} « ${rows[0].titre} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Suppression signature:', err.message);
    res.status(500).json({ error: 'Suppression impossible.' });
  }
});

module.exports = router;
