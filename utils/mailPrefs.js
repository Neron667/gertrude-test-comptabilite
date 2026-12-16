const templates = require('./mailTemplates');

const db = () => require('../app');
const PAGE_SIZES = [25, 50, 100];
// lecture : « volet », message à côté de la liste ; « pleine », il prend sa place jusqu'au retour.
const LECTURES = ['volet', 'pleine'];
// sombre : thème de toute la messagerie ; « theme » suit le panel, « toujours » sombre, « jamais » clair.
const SOMBRES = ['theme', 'toujours', 'jamais'];

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

function normalizeSignature(raw = {}) {
  return {
    active: raw.active !== false,
    nom: text(raw.nom, 100),
    fonction: text(raw.fonction, 100),
    telephone: text(raw.telephone, 40),
    mention: text(raw.mention, 400),
  };
}

// Toute valeur inconnue retombe sur le réglage par défaut : la base ne garde que des choix valides.
function normalize(raw = {}) {
  return {
    signature: normalizeSignature(raw.signature),
    design: templates.exists(raw.design) ? raw.design : 'classique',
    citer: raw.citer !== false,
    images: raw.images === 'toujours' ? 'toujours' : 'demander',
    marquerLu: raw.marquerLu !== false,
    parPage: PAGE_SIZES.includes(Number(raw.parPage)) ? Number(raw.parPage) : 50,
    lecture: LECTURES.includes(raw.lecture) ? raw.lecture : 'volet',
    sombre: SOMBRES.includes(raw.sombre) ? raw.sombre : 'theme',
  };
}

async function load(userId) {
  const { rows } = await db().query('SELECT mail_prefs FROM users WHERE id = $1', [userId]);
  return normalize(rows[0] ? rows[0].mail_prefs : {});
}

async function save(userId, raw) {
  const prefs = normalize(raw);
  await db().query('UPDATE users SET mail_prefs = $2 WHERE id = $1', [userId, JSON.stringify(prefs)]);
  return prefs;
}

module.exports = { load, save, normalize, normalizeSignature };
