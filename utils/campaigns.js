// Envois groupés depuis le panel. Les emails partent un par un, en arrière-plan,
// avec une pause entre chaque pour rester sous les limites de Brevo.
const crypto = require('crypto');
const templates = require('./mailTemplates');
const PAUSE_MS = 150;

const signingKey = () => process.env.SESSION_SECRET || 'dev_only_secret_change_me';
const signature = id => crypto.createHmac('sha256', signingKey()).update(`unsub:${id}`).digest('hex').slice(0, 32);

function verifySignature(id, sig) {
  const expected = Buffer.from(signature(id));
  const received = Buffer.from(String(sig || ''));
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

const unsubscribeUrl = (userId, baseUrl) => `${baseUrl}/auth/desabonnement/${userId}/${signature(userId)}`;
const unsubscribeLink = href => `<a href="${href}">Se désabonner / Unsubscribe</a>`;

function renderHtml({ sujet, message, userId, baseUrl, gabarit = 'festival', titre, bouton, lien }) {
  const footerHtml = userId ? unsubscribeLink(unsubscribeUrl(userId, baseUrl)) : '';
  return templates.render(gabarit, { sujet, corps: message, titre: titre === undefined ? sujet : titre, bouton, lien, footerHtml });
}

// `fields` : champs de la fenêtre de rédaction. Sans personne, le lien de désabonnement n'est qu'illustratif.
function renderCampaign(fields, person, baseUrl) {
  return templates.render(fields.gabarit, { ...fields, footerHtml: unsubscribeLink(person ? unsubscribeUrl(person.id, baseUrl) : '#') });
}

const db = () => require('../app');

// Les segments n'envoient jamais à un compte qui s'est désabonné, sauf information liée à un billet acheté
function segmentQuery(segment, editionId) {
  if (segment === 'newsletter') {
    return { sql: `SELECT id, email FROM users WHERE newsletter = true AND email_verified = true`, params: [] };
  }
  if (segment === 'acheteurs') {
    return {
      sql: `SELECT DISTINCT u.id, u.email FROM users u
            JOIN billets_emis be ON be.user_id = u.id
            JOIN billets b ON b.id = be.billet_id
            WHERE be.rembourse_at IS NULL AND b.edition_id = $1`,
      params: [editionId]
    };
  }
  if (segment === 'equipe') {
    return { sql: `SELECT id, email FROM users WHERE role <> 'user'`, params: [] };
  }
  return null;
}

const GROUPES = [
  { id: 'newsletter', nom: 'Abonnés à la newsletter', cles: 'abonnes newsletter tous public', approbation: true },
  { id: 'acheteurs', nom: 'Acheteurs de l\'édition courante', cles: 'acheteurs clients billets participants', approbation: true },
  { id: 'equipe', nom: 'Équipe', cles: 'equipe staff benevoles', approbation: false },
];
const groupById = id => GROUPES.find(groupe => groupe.id === id) || null;
const fold = value => String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

async function groupes(editionId, term) {
  const wanted = term === undefined ? GROUPES : GROUPES.filter(groupe => fold(`${groupe.nom} ${groupe.cles}`).includes(fold(term)));
  return Promise.all(wanted.map(async ({ id, nom, approbation }) => ({ id, nom, approbation, total: await recipientCount(id, editionId) })));
}

async function recipientCount(segment, editionId) {
  const query = segmentQuery(segment, editionId);
  if (!query) return 0;
  return (await db().query(`SELECT COUNT(*)::int AS total FROM (${query.sql}) destinataires`, query.params)).rows[0].total;
}

async function recipients(segment, editionId) {
  const query = segmentQuery(segment, editionId);
  if (!query) return [];
  return (await db().query(query.sql, query.params)).rows;
}

// L'auteur n'approuve pas son propre envoi, sauf s'il est le seul administrateur.
async function toApprove(userId) {
  const { rows } = await db().query(
    `SELECT id, sujet, segment, created_by FROM email_campagnes c
      WHERE c.statut = 'a_approuver' AND (c.demandeur_id IS DISTINCT FROM $1
        OR NOT EXISTS (SELECT 1 FROM users u WHERE u.role = 'admin' AND u.id <> $1))
      ORDER BY c.id ASC`,
    [userId]
  );
  return rows;
}

async function run({ id, fields, texte, liste, baseUrl, replyTo, sender }) {
  const sendEmail = require('./sendEmail');
  let envoyes = 0;
  let echecs = 0;
  for (const person of liste) {
    try {
      await sendEmail(person.email, fields.sujet, `${texte}\n\nSe désabonner : ${unsubscribeUrl(person.id, baseUrl)}`, [], renderCampaign(fields, person, baseUrl), {
        replyTo,
        sender,
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl(person.id, baseUrl)}>` },
      });
      envoyes++;
    } catch {
      echecs++;
    }
    await db().query('UPDATE email_campagnes SET envoyes = $2, echecs = $3 WHERE id = $1', [id, envoyes, echecs]);
    await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
  }
  await db().query(`UPDATE email_campagnes SET statut = 'termine' WHERE id = $1`, [id]);
}

module.exports = { recipients, groupes, groupById, toApprove, run, renderHtml, renderCampaign, verifySignature };
