const express   = require('express');
const rateLimit = require('express-rate-limit');
const router    = express.Router();
const db        = require('../app');
const service   = require('../utils/signatureService');

const HASH_RE = /^[a-f0-9]{64}$/;

const limiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: res.locals.tr.verify.err_rate }),
});

// Outil réservé aux signataires, qui y arrivent par le lien de leur document : hors des moteurs de recherche
router.get('/', (req, res) => {
  const tr = res.locals.tr.verify;
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.render('verifier.hbs', { strings: tr, pageTitle: tr.title });
});

// Seul quelqu'un qui détient déjà le fichier connaît son empreinte : les noms
// renvoyés ici ne révèlent rien de plus que ce qu'il a sous les yeux.
router.post('/', limiter, async (req, res) => {
  const sha256 = String(req.body?.sha256 || '').toLowerCase();
  if (!HASH_RE.test(sha256)) return res.status(400).json({ error: res.locals.tr.verify.err_read });
  try {
    const { rows } = await db.query(
      `SELECT id, titre, completed_at, public_sha256 = $1 AS is_public FROM signature_documents
        WHERE status = 'completed' AND (public_sha256 = $1 OR signed_sha256 = $1)
        LIMIT 1`,
      [sha256]
    );
    if (!rows.length) return res.json({ found: false });
    const signers = await db.query(
      'SELECT name, signed_at FROM signature_signers WHERE document_id = $1 ORDER BY position, id',
      [rows[0].id]
    );
    res.json({
      found: true,
      titre: rows[0].titre,
      completedAt: service.fmtDate(rows[0].completed_at),
      archive: !rows[0].is_public,
      signers: signers.rows.map(s => ({ name: s.name, signedAt: service.fmtDate(s.signed_at) })),
    });
  } catch (err) {
    console.error('❌ Vérification document:', err.message);
    res.status(500).json({ error: res.locals.tr.verify.err_server });
  }
});

module.exports = router;
