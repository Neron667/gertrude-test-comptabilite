// Votes des assemblées générales : règles communes au panel et aux liens personnels des membres.
//
// Secret du vote : pour une résolution secrète, l'émargement (vote_emargements) dit qui a voté
// sans le choix, le décompte (vote_decomptes) garde un total par choix et le bulletin
// (vote_bulletins) garde un reçu aléatoire avec le choix, sans membre ni heure. Aucune ligne ne
// relie une personne à son bulletin, même pour qui lit la base.
//
// Vérifiabilité : le reçu n'est montré qu'au votant. Après la clôture, les membres voient les
// bulletins et l'émargement, retrouvent leur reçu et recomptent. Le registre de chaque résolution
// close est scellé par une empreinte SHA-256, celui de l'assemblée à sa clôture ; cette dernière
// figure au procès-verbal. Des déclencheurs SQL (migration 046) interdisent toute modification. Les résultats, secrets ou non,
// ne sont montrés qu'à la clôture de la résolution : un total suivi en direct révélerait le choix
// de chaque votant au moment où il vote.
const crypto       = require('crypto');
const EventEmitter = require('events');
const db           = require('../app');
const sendEmail    = require('./sendEmail');
const errorLog     = require('./errorLog');
const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');

const TZ = 'Europe/Brussels';
const CHOIX = ['pour', 'contre', 'abstention'];
const MAX_PROCURATIONS = 10;
// Après la clôture, les liens montrent encore les résultats pendant 30 jours.
const ACCESS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

// Majorités usuelles d'une ASBL : les abstentions ne comptent ni pour ni contre.
const MAJORITES = {
  simple:            { label: 'Majorité simple' },
  deux_tiers:        { label: 'Deux tiers des voix', num: 2, den: 3 },
  quatre_cinquiemes: { label: 'Quatre cinquièmes des voix', num: 4, den: 5 },
};

class VoteError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const isId = value => Number.isInteger(Number(value)) && Number(value) > 0;

const newToken = () => crypto.randomBytes(32).toString('hex');
const TOKEN_RE = /^[a-f0-9]{64}$/;

function voteUrl(token) {
  const base = process.env.BASE_URL || 'https://www.gertrudefestival.be';
  return `${base.replace(/\/+$/, '')}/vote/${token}`;
}

function adopted(majorite, pour, contre) {
  const exprimes = pour + contre;
  if (!exprimes) return false;
  const rule = MAJORITES[majorite];
  if (!rule || !rule.num) return pour > contre;
  return pour * rule.den >= exprimes * rule.num;
}

// Ordre d'affichage : chaque point suivi de ses sous-votes, numérotés « 2 », « 2.1 », « 2.2 ».
function orderResolutions(rows) {
  const byPos = (a, b) => a.position - b.position || a.id - b.id;
  const children = new Map();
  for (const r of rows) if (r.parent_id) {
    if (!children.has(r.parent_id)) children.set(r.parent_id, []);
    children.get(r.parent_id).push(r);
  }
  const out = [];
  rows.filter(r => !r.parent_id).sort(byPos).forEach((top, i) => {
    out.push({ ...top, numero: String(i + 1) });
    (children.get(top.id) || []).sort(byPos).forEach((child, j) => out.push({ ...child, numero: `${i + 1}.${j + 1}` }));
  });
  return out;
}

function assemblyState(assemblee) {
  if (!assemblee.cloturee_at) return 'open';
  return Date.now() - new Date(assemblee.cloturee_at).getTime() > ACCESS_WINDOW_MS ? 'expired' : 'closed';
}

function formatDate(value, lang) {
  if (!value) return null;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'fr-BE', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value));
}

// Les pages des membres se mettent à jour par un flux SSE : un changement prévient les flux
// de l'assemblée, tous ou seulement les membres concernés.
const hub = new EventEmitter();
hub.setMaxListeners(0);

function notify(assembleeId, membreIds) {
  hub.emit('change', { assembleeId: Number(assembleeId), membreIds: membreIds ? new Set(membreIds.filter(Boolean).map(Number)) : null });
}

// Reçu de bulletin : 8 caractères sans lettres ni chiffres ambigus (0/O, 1/I/L), environ 40 bits.
const RECU_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newReceipt() {
  let out = '';
  for (const byte of crypto.randomBytes(8)) out += RECU_ALPHABET[byte % RECU_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}
const RECU_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;

const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Registre d'une résolution, tel qu'il est scellé et publié. Le texte ne dépend que de données
// figées après le vote (bulletins, émargement, titre et règles), jamais de la numérotation ni du
// point parent, qui peuvent encore changer : le même texte donne toujours la même empreinte.
async function resolutionRegister(resolution, client = db) {
  const [bulletins, marks] = await Promise.all([
    client.query('SELECT recu, choix FROM vote_bulletins WHERE resolution_id = $1', [resolution.id]),
    client.query(
      `SELECT e.choix, e.membre_id, e.vote_par, m.nom, p.nom AS porteur
         FROM vote_emargements e
         JOIN vote_membres m ON m.id = e.membre_id
         LEFT JOIN vote_membres p ON p.id = e.vote_par
        WHERE e.resolution_id = $1`,
      [resolution.id]
    ),
  ]);
  const ballots = bulletins.rows.slice().sort((a, b) => byCodeUnit(a.recu, b.recu));
  const signed = marks.rows.slice().sort((a, b) => byCodeUnit(a.nom, b.nom) || a.membre_id - b.membre_id);
  const lines = [
    `Résolution ${resolution.id}`,
    `Titre : ${resolution.titre}`,
    `Mode : ${resolution.secret ? 'secret' : 'nominatif'}`,
    `Majorité : ${resolution.majorite}`,
    `Bulletins : ${ballots.length}`,
    ...ballots.map(b => `${b.recu} ${b.choix}`),
    `Émargement : ${signed.length}`,
    ...signed.map(e => [
      e.nom,
      resolution.secret ? null : e.choix,
      e.vote_par && e.vote_par !== e.membre_id ? `procuration : ${e.porteur || '?'}` : 'en personne',
    ].filter(Boolean).join(' | ')),
  ];
  const text = lines.join('\n') + '\n';
  const counts = { pour: 0, contre: 0, abstention: 0 };
  for (const b of ballots) counts[b.choix] = (counts[b.choix] || 0) + 1;
  return { text, empreinte: sha256(text), bulletins: ballots.length, emargements: signed.length, counts };
}

// Scelle une résolution au moment de sa clôture, dans la transaction qui la clôt.
async function sealResolution(client, resolutionId) {
  const { rows: [resolution] } = await client.query('SELECT * FROM vote_resolutions WHERE id = $1', [resolutionId]);
  const register = await resolutionRegister(resolution, client);
  await client.query('UPDATE vote_resolutions SET empreinte = $2 WHERE id = $1 AND empreinte IS NULL', [resolutionId, register.empreinte]);
  return register;
}

// Contrôle d'une résolution close : registre identique à son scellé, autant de bulletins que
// d'émargements, et décompte officiel égal au recomptage des bulletins.
function checkRegister(resolution, register, counts) {
  if (!resolution.empreinte) return { scelle: false };
  const recount = ['pour', 'contre', 'abstention'].every(c => (register.counts[c] || 0) === (counts[c] || 0));
  return {
    scelle: true,
    empreinte: resolution.empreinte,
    conforme: register.empreinte === resolution.empreinte && register.bulletins === register.emargements && recount,
  };
}

// Registre de l'assemblée : les registres de ses résolutions closes, dans l'ordre de l'ordre du jour.
async function assemblyRegister(assemblee, client = db) {
  const { rows } = await client.query('SELECT * FROM vote_resolutions WHERE assemblee_id = $1', [assemblee.id]);
  const ordered = orderResolutions(rows);
  const titreOf = new Map(rows.map(r => [r.id, r.titre]));
  const parts = [
    'Registre de vérification des votes',
    `Assemblée ${assemblee.id} : ${assemblee.titre}`,
    '',
  ];
  for (const r of ordered) {
    if (r.est_point || r.statut !== 'close' || !r.empreinte) continue;
    const register = await resolutionRegister(r, client);
    parts.push(`== ${r.numero} ${r.parent_id ? `${titreOf.get(r.parent_id)} : ` : ''}${r.titre}`);
    parts.push(`Empreinte : ${r.empreinte}`);
    parts.push(register.text);
  }
  const text = parts.join('\n');
  return { text, empreinte: sha256(text) };
}

async function tallies(resolutionIds) {
  const map = new Map();
  if (!resolutionIds.length) return map;
  const { rows } = await db.query('SELECT resolution_id, choix, voix FROM vote_decomptes WHERE resolution_id = ANY($1)', [resolutionIds]);
  for (const id of resolutionIds) map.set(id, { pour: 0, contre: 0, abstention: 0 });
  for (const row of rows) map.get(row.resolution_id)[row.choix] = row.voix;
  return map;
}

function result(resolution, counts, votants, membres) {
  return {
    pour: counts.pour,
    contre: counts.contre,
    abstention: counts.abstention,
    votants,
    membres,
    adopted: adopted(resolution.majorite, counts.pour, counts.contre),
  };
}

async function loadMemberByToken(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const { rows } = await db.query(
    `SELECT m.*, row_to_json(a) AS assemblee
       FROM vote_membres m JOIN vote_assemblees a ON a.id = m.assemblee_id
      WHERE m.token = $1`,
    [token]
  );
  return rows[0] || null;
}

// Ce que voit un membre sur sa page : ses voix (la sienne et celles qu'il porte), les
// résolutions et, une fois closes, leurs résultats.
// `token` : le flux d'une page vérifie que son lien n'a pas été remplacé entre-temps.
async function memberView(membreId, token) {
  const { rows: [me] } = await db.query(
    `SELECT m.*, row_to_json(a) AS assemblee
       FROM vote_membres m JOIN vote_assemblees a ON a.id = m.assemblee_id
      WHERE m.id = $1 AND ($2::text IS NULL OR m.token = $2)`,
    [membreId, token || null]
  );
  if (!me) return null;
  const assemblee = me.assemblee;
  const [membresRes, resolutionsRes] = await Promise.all([
    db.query('SELECT id, nom, mandataire_id FROM vote_membres WHERE assemblee_id = $1 ORDER BY nom, id', [assemblee.id]),
    db.query('SELECT * FROM vote_resolutions WHERE assemblee_id = $1 ORDER BY position, id', [assemblee.id]),
  ]);
  const membres = membresRes.rows;
  const byId = new Map(membres.map(m => [m.id, m]));
  const mandants = membres.filter(m => m.mandataire_id === me.id);

  const resolutions = orderResolutions(resolutionsRes.rows);
  const voiceIds = [me.id, ...mandants.map(m => m.id)];
  const { rows: marks } = await db.query(
    `SELECT resolution_id, membre_id, vote_par, choix FROM vote_emargements
      WHERE resolution_id = ANY($1) AND membre_id = ANY($2)`,
    [resolutions.map(r => r.id), voiceIds]
  );
  const markOf = new Map(marks.map(e => [`${e.resolution_id}:${e.membre_id}`, e]));

  const closedIds = resolutions.filter(r => r.statut === 'close').map(r => r.id);
  const [counts, votants] = await Promise.all([
    tallies(closedIds),
    closedIds.length
      ? db.query('SELECT resolution_id, count(*)::int AS n FROM vote_emargements WHERE resolution_id = ANY($1) GROUP BY resolution_id', [closedIds])
      : { rows: [] },
  ]);
  const votantsOf = new Map(votants.rows.map(r => [r.resolution_id, r.n]));

  const voice = (resolution, membre, self) => {
    const mark = markOf.get(`${resolution.id}:${membre.id}`);
    return {
      membreId: membre.id,
      nom: membre.nom,
      self,
      voted: Boolean(mark),
      choix: mark && mark.choix ? mark.choix : null,
      votePar: mark && mark.vote_par && mark.vote_par !== mark.membre_id && mark.vote_par !== me.id ? (byId.get(mark.vote_par) || {}).nom || null : null,
    };
  };

  const isOpen = !assemblee.cloturee_at;

  return {
    assemblee: {
      titre: assemblee.titre,
      dateFr: formatDate(assemblee.date_ag, 'fr'),
      dateEn: formatDate(assemblee.date_ag, 'en'),
      lieu: assemblee.lieu,
      message: assemblee.message,
      closed: !isOpen,
      empreinte: assemblee.empreinte || null,
    },
    me: { id: me.id, nom: me.nom },
    mandataire: me.mandataire_id ? { nom: (byId.get(me.mandataire_id) || {}).nom || '' } : null,
    mandants: mandants.map(m => ({ id: m.id, nom: m.nom })),
    resolutions: resolutions.map(r => {
      const voices = [];
      const own = voice(r, me, true);
      if (!me.mandataire_id || own.voted) voices.push(own);
      for (const m of mandants) voices.push(voice(r, m, false));
      return {
        id: r.id,
        numero: r.numero,
        parentId: r.parent_id,
        estPoint: r.est_point,
        titre: r.titre,
        description: r.description,
        secret: r.secret,
        majorite: r.majorite,
        statut: r.statut,
        voices: r.statut === 'brouillon' || r.est_point ? [] : voices,
        empreinte: r.statut === 'close' ? r.empreinte || null : null,
        result: r.statut === 'close' ? result(r, counts.get(r.id), votantsOf.get(r.id) || 0, membres.length) : null,
      };
    }),
  };
}

// Vote d'une voix : la sienne, ou celle d'un membre dont on porte la procuration.
// Les verrous sérialisent le vote avec la clôture de la résolution et les changements de procuration.
async function castVote({ token, resolutionId, membreId, choix }) {
  if (!CHOIX.includes(choix) || !isId(resolutionId) || !isId(membreId)) throw new VoteError('invalid');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [resolution] } = await client.query(
      `SELECT r.*, a.cloturee_at FROM vote_resolutions r JOIN vote_assemblees a ON a.id = r.assemblee_id
        WHERE r.id = $1 FOR SHARE OF r`,
      [resolutionId]
    );
    const { rows: [voter] } = await client.query('SELECT id, assemblee_id, mandataire_id, nom FROM vote_membres WHERE token = $1 FOR SHARE', [token]);
    if (!resolution || !voter || resolution.assemblee_id !== voter.assemblee_id) throw new VoteError('not_found', 404);
    if (resolution.cloturee_at || resolution.est_point || resolution.statut !== 'ouverte') throw new VoteError('not_open', 409);

    let target = voter;
    if (Number(membreId) !== voter.id) {
      const { rows } = await client.query('SELECT id, mandataire_id FROM vote_membres WHERE id = $1 AND assemblee_id = $2 FOR SHARE', [membreId, voter.assemblee_id]);
      target = rows[0];
      if (!target || target.mandataire_id !== voter.id) throw new VoteError('not_allowed', 403);
    } else if (voter.mandataire_id) {
      throw new VoteError('represented', 403);
    }

    const inserted = await client.query(
      `INSERT INTO vote_emargements (resolution_id, membre_id, vote_par, choix)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING membre_id`,
      [resolution.id, target.id, voter.id, resolution.secret ? null : choix]
    );
    if (!inserted.rowCount) throw new VoteError('already', 409);
    await client.query(
      `INSERT INTO vote_decomptes (resolution_id, choix, voix) VALUES ($1, $2, 1)
       ON CONFLICT (resolution_id, choix) DO UPDATE SET voix = vote_decomptes.voix + 1`,
      [resolution.id, choix]
    );
    let recu = null;
    for (let attempt = 0; attempt < 5 && !recu; attempt++) {
      const candidate = newReceipt();
      const { rowCount } = await client.query(
        'INSERT INTO vote_bulletins (resolution_id, recu, choix) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [resolution.id, candidate, choix]
      );
      if (rowCount) recu = candidate;
    }
    if (!recu) throw new Error('Reçu de bulletin impossible à générer');
    await client.query('COMMIT');
    notify(voter.assemblee_id, [voter.id, target.id]);
    return { assembleeId: voter.assemblee_id, resolution, voter, targetId: target.id, recu };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Donne la voix de `mandantId` à `mandataireId`. Pas de chaîne : un mandataire ne peut pas avoir
// lui-même donné procuration, et un membre qui porte des procurations ne peut pas donner la sienne.
// La procuration vaut pour les résolutions que le mandant n'a pas encore votées.
async function setProxy({ assembleeId, mandantId, mandataireId, par }) {
  if (!isId(mandantId) || !isId(mandataireId)) throw new VoteError('invalid');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [assemblee] } = await client.query('SELECT * FROM vote_assemblees WHERE id = $1 FOR UPDATE', [assembleeId]);
    if (!assemblee) throw new VoteError('not_found', 404);
    if (assemblee.cloturee_at) throw new VoteError('closed', 409);
    if (assemblee.max_procurations < 1) throw new VoteError('disabled', 409);
    if (Number(mandantId) === Number(mandataireId)) throw new VoteError('self');

    const { rows } = await client.query(
      `SELECT m.id, m.nom, m.mandataire_id,
              (SELECT count(*)::int FROM vote_membres x WHERE x.mandataire_id = m.id) AS portees
         FROM vote_membres m WHERE m.assemblee_id = $1 AND m.id = ANY($2)`,
      [assembleeId, [mandantId, mandataireId]]
    );
    const mandant = rows.find(r => r.id === Number(mandantId));
    const mandataire = rows.find(r => r.id === Number(mandataireId));
    if (!mandant || !mandataire) throw new VoteError('not_found', 404);
    if (mandant.portees > 0) throw new VoteError('holds', 409);
    if (mandataire.mandataire_id) throw new VoteError('holder_represented', 409);
    if (mandataire.portees >= assemblee.max_procurations) throw new VoteError('max_reached', 409);

    await client.query(
      `UPDATE vote_membres SET mandataire_id = $2, procuration_at = now(), procuration_par = $3 WHERE id = $1`,
      [mandant.id, mandataire.id, par]
    );
    await client.query('COMMIT');
    notify(assembleeId, [mandant.id, mandataire.id, mandant.mandataire_id]);
    return { assemblee, mandant, mandataire, previous: mandant.mandataire_id };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// `mandataireId` : refus par le mandataire, qui ne retire que sa propre procuration.
async function revokeProxy({ assembleeId, mandantId, mandataireId }) {
  if (!isId(mandantId)) throw new VoteError('invalid');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [assemblee] } = await client.query('SELECT * FROM vote_assemblees WHERE id = $1 FOR UPDATE', [assembleeId]);
    if (!assemblee) throw new VoteError('not_found', 404);
    if (assemblee.cloturee_at) throw new VoteError('closed', 409);
    const { rows: [mandant] } = await client.query(
      `SELECT m.id, m.nom, m.mandataire_id, h.nom AS mandataire_nom
         FROM vote_membres m LEFT JOIN vote_membres h ON h.id = m.mandataire_id
        WHERE m.id = $1 AND m.assemblee_id = $2`,
      [mandantId, assembleeId]
    );
    if (!mandant) throw new VoteError('not_found', 404);
    if (!mandant.mandataire_id) throw new VoteError('no_proxy', 409);
    if (mandataireId && mandant.mandataire_id !== Number(mandataireId)) throw new VoteError('not_allowed', 403);
    await client.query('UPDATE vote_membres SET mandataire_id = NULL, procuration_at = NULL, procuration_par = NULL WHERE id = $1', [mandant.id]);
    await client.query('COMMIT');
    notify(assembleeId, [mandant.id, mandant.mandataire_id]);
    return mandant;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function sendInvitation(assemblee, membre) {
  if (!membre.email) return false;
  const url = voteUrl(membre.token);
  const date = formatDate(assemblee.date_ag, 'fr');
  const details = [
    date ? `<strong>Date :</strong> ${esc(date)}` : '',
    assemblee.lieu ? `<strong>Lieu :</strong> ${esc(assemblee.lieu)}` : '',
  ].filter(Boolean).join('<br>');
  const html = emailLayout({
    title: `Vote — ${esc(assemblee.titre)}`,
    badge: 'VOTE',
    badgeIcon: '🗳️',
    greeting: `Bonjour ${esc(membre.nom)},`,
    bodyHtml:
      paragraph(`Voici votre lien de vote pour <strong>${esc(assemblee.titre)}</strong>. Il permet de voter sur chaque résolution au moment où elle est ouverte, et de donner procuration à un autre membre en cas d'absence.`)
      + (details ? infoBox(details) : '')
      + (assemblee.message ? paragraph(esc(assemblee.message).replace(/\n/g, '<br>')) : '')
      + button(esc(url), 'Ouvrir mon espace de vote →')
      + infoBox('Ce lien est personnel : il remplace votre signature. Ne le transférez pas. Pour vous faire représenter, utilisez la procuration depuis la page de vote.'),
  });
  const text = `Bonjour ${membre.nom},\n\nVotre lien de vote pour ${assemblee.titre} :\n${url}\n\nCe lien est personnel, ne le transférez pas.`;
  try {
    await sendEmail(membre.email, `Votre lien de vote : ${assemblee.titre}`, text, null, html);
    await db.query('UPDATE vote_membres SET email_sent = true, email_sent_at = now() WHERE id = $1', [membre.id]);
    return true;
  } catch (err) {
    await db.query('UPDATE vote_membres SET email_sent = false WHERE id = $1', [membre.id]);
    errorLog.record('vote', `Lien de vote non envoyé (assemblée ${assemblee.id}) : ${err.message}`, null);
    return false;
  }
}

// Prévient le mandataire : il votera désormais aussi pour le mandant. Sans effet sur la procuration en cas d'échec.
async function sendProxyNotice(assemblee, mandant, mandataireId) {
  try {
    const { rows: [mandataire] } = await db.query('SELECT id, nom, email, token FROM vote_membres WHERE id = $1', [mandataireId]);
    if (!mandataire || !mandataire.email) return;
    const url = voteUrl(mandataire.token);
    const html = emailLayout({
      title: `Procuration — ${esc(assemblee.titre)}`,
      badge: 'PROCURATION',
      badgeIcon: '🗳️',
      greeting: `Bonjour ${esc(mandataire.nom)},`,
      bodyHtml:
        paragraph(`<strong>${esc(mandant.nom)}</strong> vous donne procuration pour <strong>${esc(assemblee.titre)}</strong>. Sa voix apparaît sur votre page de vote, à côté de la vôtre.`)
        + button(esc(url), 'Ouvrir mon espace de vote →'),
    });
    await sendEmail(mandataire.email, `Procuration de ${mandant.nom} : ${assemblee.titre}`,
      `Bonjour ${mandataire.nom},\n\n${mandant.nom} vous donne procuration pour ${assemblee.titre}.\n${url}`, null, html);
  } catch (err) {
    errorLog.record('vote', `Avis de procuration non envoyé (assemblée ${assemblee.id}) : ${err.message}`, null);
  }
}

module.exports = {
  TZ, CHOIX, MAJORITES, MAX_PROCURATIONS, TOKEN_RE, RECU_RE, VoteError, hub, isId,
  resolutionRegister, sealResolution, checkRegister, assemblyRegister,
  newToken, voteUrl, adopted, assemblyState, orderResolutions, formatDate, notify, tallies, result,
  loadMemberByToken, memberView, castVote, setProxy, revokeProxy, sendInvitation, sendProxyNotice,
};
