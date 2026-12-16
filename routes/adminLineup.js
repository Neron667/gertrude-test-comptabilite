// Programmation de l'édition : API JSON du panel (section Lineup), monté sous /admin/lineup.
const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const LineUp = require('../models/LineUp.js');
const isAdmin = require('../middlewares/isAdmin');
const currentEditionOnly = require('../middlewares/currentEditionOnly');
const editions = require('../utils/editions');
const auditLog = require('../utils/auditLog');

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const NOT_FOUND = 'Artiste introuvable dans l\'édition courante.';

async function toWebp(file) {
  if (!file) return null;
  const src  = file.path;
  // Nom distinct de la source : sharp refuse d'écrire sur le fichier qu'il lit (cas d'un .webp)
  const dest = src.replace(/\.(jpg|jpeg|png|webp)$/i, '') + '_w.webp';
  await sharp(src).webp({ quality: 80 }).toFile(dest);
  fs.unlinkSync(src);
  return `/files/artistes/${path.basename(dest)}`;
}

function getArtistesDir() {
  const dir = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'artistes');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function removeUploaded(...urls) {
  for (const url of urls) {
    if (url) fs.unlink(path.join(getArtistesDir(), path.basename(url)), () => {});
  }
}

const ALLOWED_IMAGE_MIME = /^image\/(jpeg|png|webp)$/;
const ALLOWED_IMAGE_EXT  = /^\.(jpg|jpeg|png|webp)$/i;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, getArtistesDir()),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `artiste_${Date.now()}_${file.fieldname}${ext}`); // Sharp convertira en .webp
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = ALLOWED_IMAGE_MIME.test(file.mimetype) && ALLOWED_IMAGE_EXT.test(path.extname(file.originalname));
    cb(ok ? null : new Error('Format non accepté : JPEG, PNG ou WebP uniquement.'), ok);
  }
}).fields([{ name: 'photo' }, { name: 'photo_back' }]);

// Erreur multer (type ou taille) renvoyée en JSON lisible par gfApi
function uploadPhotos(req, res, next) {
  upload(req, res, err => (err ? res.status(400).json({ error: err.message }) : next()));
}

function artisteId(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: NOT_FOUND });
  req.artisteId = id;
  next();
}

router.get('/list', isAdmin, async (req, res) => {
  try {
    res.json(await LineUp.list({ editionId: editions.selected(req).id, inclureBrouillons: true }));
  } catch { res.status(500).json({ error: 'Erreur lors du chargement de la lineup.' }); }
});

router.post('/add', isAdmin, currentEditionOnly, uploadPhotos, async (req, res) => {
  const { nom, heure_passage } = req.body;
  try {
    const photo      = await toWebp(req.files?.photo?.[0]);
    const photo_back = await toWebp(req.files?.photo_back?.[0]);
    await LineUp.add({ nom, heure_passage, photo, photo_back, publie: req.body.publie !== 'false' });
    audit(req, 'artiste_add', nom);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Erreur lors de l\'ajout de l\'artiste.' }); }
});

router.post('/:id/update', isAdmin, currentEditionOnly, artisteId, uploadPhotos, async (req, res) => {
  const { nom, heure_passage } = req.body;
  try {
    const photo      = await toWebp(req.files?.photo?.[0]);
    const photo_back = await toWebp(req.files?.photo_back?.[0]);
    const updated = await LineUp.update({ id: req.artisteId, nom, heure_passage, photo, photo_back });
    if (!updated) {
      removeUploaded(photo, photo_back);
      return res.status(404).json({ error: NOT_FOUND });
    }
    audit(req, 'artiste_edit', nom);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Erreur lors de l\'enregistrement de l\'artiste.' }); }
});

router.post('/:id/publier', isAdmin, currentEditionOnly, artisteId, async (req, res) => {
  const publie = req.body.publie !== 'false';
  try {
    if (!await LineUp.setPublie(req.artisteId, publie)) return res.status(404).json({ error: NOT_FOUND });
    audit(req, 'artiste_publie', `Artiste #${req.artisteId} → ${publie ? 'publié' : 'brouillon'}`);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Erreur lors de la publication.' }); }
});

router.delete('/:id', isAdmin, currentEditionOnly, artisteId, async (req, res) => {
  try {
    if (!await LineUp.delete(req.artisteId)) return res.status(404).json({ error: NOT_FOUND });
    audit(req, 'artiste_delete', `Artiste #${req.artisteId}`);
    res.json({ ok: true });
  } catch { res.status(500).json({ error: 'Erreur lors de la suppression de l\'artiste.' }); }
});

module.exports = router;
