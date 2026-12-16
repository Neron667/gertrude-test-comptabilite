const fs     = require('fs');
const path   = require('path');
const multer = require('multer');
const sharp  = require('sharp');

const UPLOAD_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'sponsors');
const PUBLIC_PREFIX = '/files/sponsors/';
const ALLOWED_MIME = /^image\/(jpeg|png|webp)$/;
const ALLOWED_EXT  = /^\.(jpg|jpeg|png|webp)$/i;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${path.extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = ALLOWED_MIME.test(file.mimetype) && ALLOWED_EXT.test(path.extname(file.originalname));
    cb(ok ? null : new Error('Format accepté : PNG, JPG ou WebP.'), ok);
  },
});

function uploadLogo(req, res, next) {
  upload.single('logo')(req, res, err => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'Logo trop lourd : 4 Mo maximum.' : err.message;
    res.status(400).json({ error: message });
  });
}

async function assertImage(file) {
  try {
    await sharp(file.path).metadata();
  } catch {
    throw new Error('Fichier image invalide ou corrompu.');
  }
}

const publicPath = file => PUBLIC_PREFIX + file.filename;

function removeUploaded(file) {
  if (file) fs.rm(file.path, { force: true }, () => {});
}

// Seuls les logos déposés sur le volume s'effacent : les anciens chemins vers public/images restent.
function removeByPublicPath(logoPath) {
  if (!logoPath || !logoPath.startsWith(PUBLIC_PREFIX)) return;
  fs.rm(path.join(UPLOAD_DIR, path.basename(logoPath)), { force: true }, () => {});
}

module.exports = { uploadLogo, assertImage, publicPath, removeUploaded, removeByPublicPath };
