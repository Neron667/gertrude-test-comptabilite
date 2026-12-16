// Édition courante du festival, gardée en mémoire : le PDF des billets et les emails
// la lisent sans requête. Rafraîchie au démarrage et après chaque changement.
const FALLBACK = { id: null, nom: 'Gertrude Festival', annee: new Date().getFullYear(), date_event: null, lieu: 'Rhode-Saint-Genèse', courante: true };

let all = [];

const db = () => require('../app');

async function refresh() {
  const { rows } = await db().query('SELECT * FROM editions ORDER BY annee DESC, id DESC');
  all = rows;
  return all;
}

const list = () => all;
const current = () => all.find(e => e.courante) || FALLBACK;
const byId = id => all.find(e => e.id === id) || current();

// Édition consultée dans le panel : l'admin peut ouvrir une archive sans changer la courante
const selected = req => {
  const wanted = req.session && req.session.adminEditionId;
  return all.find(e => e.id === wanted) || current();
};

const MONTHS = ['JANVIER', 'FÉVRIER', 'MARS', 'AVRIL', 'MAI', 'JUIN', 'JUILLET', 'AOÛT', 'SEPTEMBRE', 'OCTOBRE', 'NOVEMBRE', 'DÉCEMBRE'];

// Ligne imprimée sur le billet : « 27 JUIN 2026  ·  RHODE-SAINT-GENÈSE »
function ticketLine(edition) {
  const lieu = String(edition.lieu || '').toUpperCase();
  if (!edition.date_event) return [String(edition.annee), lieu].filter(Boolean).join('  ·  ');
  const d = new Date(edition.date_event);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}  ·  ${lieu}`;
}

function isEventDay(edition) {
  if (!edition.date_event) return false;
  return new Date(edition.date_event).toDateString() === new Date().toDateString();
}

module.exports = { refresh, list, current, byId, selected, ticketLine, isEventDay };
