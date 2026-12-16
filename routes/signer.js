// Espace public du signataire : le token du lien personnel est la seule
// authentification, car un signataire externe n'a pas de compte sur le site.
const express   = require('express');
const fs        = require('fs');
const rateLimit = require('express-rate-limit');
const sharp     = require('sharp');
const router    = express.Router();
const db        = require('../app');
const auditLog  = require('../utils/auditLog');
const errorLog  = require('../utils/errorLog');
const service   = require('../utils/signatureService');

const TOKEN_RE = /^[a-f0-9]{64}$/;
const MAX_SIGNATURE_BYTES = 1500 * 1024;

const signJson = express.json({ limit: '3mb' });
const signLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: res.locals.tr.sign.err_rate }),
});

async function loadSigner(req, res, next) {
  try {
    if (!TOKEN_RE.test(req.params.token)) return next('route');
    const { rows } = await db.query(
      `SELECT s.*, row_to_json(d) AS doc
         FROM signature_signers s JOIN signature_documents d ON d.id = s.document_id
        WHERE s.token = $1`,
      [req.params.token]
    );
    if (!rows.length) return next('route');
    req.signer = rows[0];
    req.signDoc = rows[0].doc;
    next();
  } catch (err) { next(err); }
}

function documentState(doc) {
  if (doc.status === 'cancelled') return 'cancelled';
  if (doc.status === 'completed') {
    const stale = Date.now() - new Date(doc.completed_at).getTime() > service.DOWNLOAD_WINDOW_MS;
    return stale ? 'closed' : 'completed';
  }
  if (new Date(doc.expires_at) < new Date()) return 'expired';
  return 'open';
}

// sendFile signale les erreurs avant d'écrire les en-têtes : un fichier absent
// donne une vraie 404 au lieu d'une réponse PDF vide.
function servePdf(req, res, next, filePath, disposition) {
  res.sendFile(filePath, {
    dotfiles: 'allow',
    cacheControl: false,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': disposition,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  }, err => { if (err && !res.headersSent) next('route'); });
}

// Le lien reçu par l'expéditeur du document : il n'a pas de jeton de signataire.
router.get('/copie/:token', async (req, res, next) => {
  try {
    if (!TOKEN_RE.test(req.params.token)) return next();
    const { rows } = await db.query(
      `SELECT * FROM signature_documents WHERE download_token = $1 AND status = 'completed'`,
      [req.params.token]
    );
    if (!rows.length || documentState(rows[0]) !== 'completed') return next();
    const doc = await service.ensurePublicFile(rows[0]);
    servePdf(req, res, next, service.publicPath(doc), `attachment; filename="${encodeURIComponent(doc.public_file_name)}"`);
  } catch (err) { next(err); }
});

router.get('/:token', loadSigner, async (req, res, next) => {
  try {
    const { signer, signDoc: doc } = req;
    const state = documentState(doc);
    const tr = res.locals.tr.sign;

    if (['cancelled', 'expired', 'closed'].includes(state)) {
      return res.status(410).render('sign.hbs', {
        hideNav: true, noIndex: true, pageTitle: tr.page_title,
        unavailable: true,
        unavailableMessage: tr[`state_${state}`],
        titre: doc.titre,
      });
    }

    if (state === 'open' && !signer.viewed_at) {
      await db.query('UPDATE signature_signers SET viewed_at = now() WHERE id = $1 AND viewed_at IS NULL', [signer.id]);
    }

    const all = await service.loadSigners(doc.id);
    const fields = state === 'completed' ? [] : all.flatMap(s => s.fields.map(f => ({
      ...f,
      type: f.type || 'signature',
      dateText: s.signed_at ? service.fmtDay(s.signed_at) : null,
      mine: s.id === signer.id,
      name: s.name,
      signed: Boolean(s.signed_at),
    })));

    res.render('sign.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: tr.page_title,
      titre: doc.titre,
      message: doc.message,
      senderName: doc.created_by_name || 'Gertrude Festival',
      signerName: signer.name,
      token: signer.token,
      expiresAt: service.fmtDate(doc.expires_at),
      canSign: state === 'open' && !signer.signed_at,
      isCompleted: state === 'completed',
      isWaiting: state === 'open' && Boolean(signer.signed_at),
      payload: {
        pdfUrl: `/signer/${signer.token}/${state === 'completed' ? 'view-signed' : 'view'}.pdf`,
        signUrl: `/signer/${signer.token}/sign`,
        signerName: signer.name,
        fields,
        canSign: state === 'open' && !signer.signed_at,
        strings: tr,
      },
    });
  } catch (err) { next(err); }
});

router.get('/:token/view.pdf', loadSigner, (req, res, next) => {
  if (documentState(req.signDoc) !== 'open') return next('route');
  servePdf(req, res, next, service.originalPath(req.signDoc.id), 'inline');
});

router.get('/:token/view-signed.pdf', loadSigner, async (req, res, next) => {
  try {
    if (documentState(req.signDoc) !== 'completed') return next('route');
    const doc = await service.ensurePublicFile(req.signDoc);
    servePdf(req, res, next, service.publicPath(doc), 'inline');
  } catch (err) { next(err); }
});

router.get('/:token/signed.pdf', loadSigner, async (req, res, next) => {
  try {
    if (documentState(req.signDoc) !== 'completed') return next('route');
    const doc = await service.ensurePublicFile(req.signDoc);
    servePdf(req, res, next, service.publicPath(doc), `attachment; filename="${encodeURIComponent(doc.public_file_name)}"`);
  } catch (err) { next(err); }
});

// Ré-encode l'image reçue : seul un PNG propre, non vide et de taille raisonnable
// entre en base, quel que soit ce que le client a envoyé.
async function normalizeSignature(dataUrl) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!match) return null;
  const input = Buffer.from(match[1], 'base64');
  if (!input.length || input.length > MAX_SIGNATURE_BYTES) return null;
  try {
    const image = sharp(input, { limitInputPixels: 16000000 });
    const meta = await image.metadata();
    if (meta.format !== 'png') return null;
    if (meta.hasAlpha) {
      const stats = await image.stats();
      if (stats.channels[3].max === 0) return null;
    }
    return await sharp(input).resize({ width: 1200, height: 600, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch {
    return null;
  }
}

router.post('/:token/sign', signLimiter, signJson, loadSigner, async (req, res) => {
  const tr = res.locals.tr.sign;
  const { signer, signDoc: doc } = req;
  try {
    if (documentState(doc) !== 'open') return res.status(409).json({ error: tr.err_closed });
    if (req.body?.consent !== true) return res.status(400).json({ error: tr.err_consent });
    const method = ['draw', 'type', 'import'].includes(req.body.method) ? req.body.method : 'draw';
    const png = await normalizeSignature(req.body.signature);
    if (!png) return res.status(400).json({ error: tr.err_empty });

    const ip = (req.ip || '').replace(/^::ffff:/, '');
    const userAgent = String(req.get('user-agent') || '').slice(0, 300);
    const { rowCount } = await db.query(
      `UPDATE signature_signers
          SET signed_at = now(), signed_ip = $2, signed_user_agent = $3, signature_method = $4,
              signature_png = $5, viewed_at = COALESCE(viewed_at, now())
        WHERE id = $1 AND signed_at IS NULL`,
      [signer.id, ip, userAgent, method, png]
    );
    if (!rowCount) return res.status(409).json({ error: tr.err_already });

    auditLog.record('signature_signed', null, signer.email, `Document ${doc.id} « ${doc.titre} », IP ${ip}`);
    const completed = await service.finalize(doc.id);
    res.json({ ok: true, completed });
  } catch (err) {
    errorLog.record('signature', `Signature impossible (document ${doc.id}) : ${err.message}`, null);
    res.status(500).json({ error: tr.err_server });
  }
});

module.exports = router;
