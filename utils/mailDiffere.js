// Envois différés de la messagerie : relecture par un autre membre de l'équipe, envoi programmé, ou les deux.
//
// Statuts : relecture (attend le relecteur), modifications (renvoyé à l'auteur), programme (part à envoyer_at),
// envoi (pris par la boucle), envoye, echec, annule. Tout envoi passe par la boucle : approuver ou « envoyer
// maintenant » programme simplement à l'instant présent. Chaque changement est un UPDATE conditionné au statut
// et à la version : deux personnes ne peuvent ni approuver une version périmée ni envoyer deux fois.
const fs = require('fs');
const path = require('path');
const auditLog = require('./auditLog');
const errorLog = require('./errorLog');
const sendEmail = require('./sendEmail');
const accounts = require('./mailAccounts');
const outgoing = require('./mailOutgoing');

const db = () => require('../app');
const TICK_MS = 30000;
const EN_ATTENTE = ['relecture', 'modifications', 'programme', 'envoi', 'echec'];
const MODIFIABLES = ['relecture', 'modifications', 'programme', 'echec'];
const CHAMPS = ['a', 'cc', 'cci', 'sujet', 'corps', 'citation', 'gabarit', 'titre', 'bouton', 'lien', 'signature', 'mode', 'repondDossier', 'repondUid', 'inReplyTo', 'references'];
const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const refused = message => Object.assign(new Error(message), { refused: true });
const conflict = () => Object.assign(new Error('Le message a changé entre-temps : la page est rechargée.'), { conflict: true });
const dir = id => path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'mail-differes', String(id));

// Seuls les champs de la rédaction sont gardés : rien d'autre du formulaire n'est rejoué à l'envoi.
function contenuOf(body) {
  const contenu = {};
  for (const key of CHAMPS) if (body[key] != null && body[key] !== '') contenu[key] = String(body[key]).slice(0, 90000);
  return contenu;
}

const destinatairesOf = prepared => [...prepared.to, ...prepared.cc, ...prepared.bcc].join(', ').slice(0, 2000);

async function savePieces(id, attachments) {
  if (!attachments.length) return [];
  await fs.promises.mkdir(dir(id), { recursive: true });
  return Promise.all(attachments.map(async (item, index) => {
    await fs.promises.writeFile(path.join(dir(id), String(index)), item.content);
    return { nom: String(item.filename || 'piece-jointe').slice(0, 200), fichier: String(index), taille: item.content.length };
  }));
}

const readPieces = (id, pieces) => Promise.all((pieces || []).map(async piece => ({
  filename: piece.nom,
  content: await fs.promises.readFile(path.join(dir(id), path.basename(piece.fichier))),
})));

const dropPieces = id => fs.promises.rm(dir(id), { recursive: true, force: true }).catch(() => {});

async function authorOf(row) {
  if (row.auteur_id) {
    const { rows: [user] } = await db().query('SELECT id, username, full_name FROM users WHERE id = $1', [row.auteur_id]);
    if (user) return { id: user.id, username: user.username, displayName: user.full_name || user.username };
  }
  return { id: 0, username: row.auteur_nom, displayName: row.auteur_nom };
}

// Relecteurs possibles : les autres administrateurs, comme pour l'approbation des envois groupés.
async function reviewers(userId) {
  const { rows } = await db().query(
    `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS nom FROM users WHERE role = 'admin' AND id <> $1 ORDER BY nom`,
    [userId]
  );
  return rows;
}

// « 2026-12-03T08:00 » saisi en heure de Bruxelles : la conversion se fait en base, comme pour l'agenda.
async function parseWhen(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw refused('Date d\'envoi invalide.');
  const { rows: [row] } = await db().query("SELECT ($1::timestamp AT TIME ZONE 'Europe/Brussels') AS at", [value]);
  if (row.at <= new Date(Date.now() + 60000)) throw refused('Choisir une date d\'envoi à venir.');
  if (row.at > new Date(Date.now() + 366 * 86400000)) throw refused('Date d\'envoi trop lointaine : un an au plus.');
  return row.at;
}

function notifyByEmail(userId, subject, lines) {
  if (!userId) return;
  db().query('SELECT email FROM users WHERE id = $1', [userId]).then(({ rows: [user] }) => {
    if (user && user.email) return sendEmail(user.email, subject, lines.join('\n\n'));
    return null;
  }).catch(err => errorLog.record('mail', `Email de relecture non envoyé : ${err.message}`, null));
}

const link = row => `${baseUrl()}/admin/mail${row.compte_id ? `?compte=${row.compte_id}` : ''}#differe=${row.id}`;

/* Création. `prepared` vient de outgoing.prepare : le message est déjà contrôlé. */
async function create({ compteId, author, body, prepared, attachments, relecteurId, note, envoyerAt }) {
  let relecteur = null;
  if (relecteurId) {
    relecteur = (await reviewers(author.id)).find(user => user.id === Number(relecteurId));
    if (!relecteur) throw refused('Relecteur introuvable.');
  }
  if (!relecteur && !envoyerAt) throw refused('Choisir une date d\'envoi ou un relecteur.');
  const { rows: [row] } = await db().query(
    `INSERT INTO mail_differes (compte_id, auteur_id, auteur_nom, relecteur_id, relecteur_nom, statut, envoyer_at, sujet, destinataires, contenu, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [compteId, author.id, outgoing.displayName(author), relecteur ? relecteur.id : null, relecteur ? relecteur.nom : null,
      relecteur ? 'relecture' : 'programme', envoyerAt, prepared.fields.sujet, destinatairesOf(prepared), contenuOf(body),
      String(note || '').trim().slice(0, 1000) || null]
  );
  try {
    const pieces = await savePieces(row.id, attachments);
    if (pieces.length) await db().query('UPDATE mail_differes SET pieces = $2 WHERE id = $1', [row.id, JSON.stringify(pieces)]);
  } catch (err) {
    await db().query('DELETE FROM mail_differes WHERE id = $1', [row.id]);
    await dropPieces(row.id);
    throw err;
  }
  if (relecteur) {
    notifyByEmail(relecteur.id, `Relecture demandée : ${row.sujet}`, [
      `${row.auteur_nom} demande une relecture avant l'envoi de « ${row.sujet} » à ${row.destinataires}.`,
      row.note ? `Note : ${row.note}` : '',
      `Relire le message : ${link(row)}`,
    ].filter(Boolean));
  }
  return row;
}

function view(row, userId) {
  const estAuteur = row.auteur_id === userId;
  const estRelecteur = row.relecteur_id === userId;
  return {
    id: row.id, compte: row.compte_id, statut: row.statut, sujet: row.sujet, destinataires: row.destinataires,
    auteur: row.auteur_nom, relecteur: row.relecteur_nom, note: row.note, commentaire: row.commentaire,
    approuvePar: row.approuve_par, approuveAt: row.approuve_at, modifiePar: row.modifie_par,
    envoyerAt: row.envoyer_at, envoyeAt: row.envoye_at, erreur: row.erreur, version: row.version,
    createdAt: row.created_at, updatedAt: row.updated_at,
    pieces: (row.pieces || []).map(piece => ({ nom: piece.nom, taille: piece.taille })),
    estAuteur, estRelecteur,
    peutApprouver: estRelecteur && row.statut === 'relecture',
    peutModifier: (estAuteur || estRelecteur) && MODIFIABLES.includes(row.statut),
    peutEnvoyer: estAuteur && ['programme', 'echec'].includes(row.statut),
    peutAnnuler: estAuteur && MODIFIABLES.includes(row.statut),
    aFaire: (estRelecteur && row.statut === 'relecture') || (estAuteur && ['modifications', 'echec'].includes(row.statut)),
  };
}

// La boîte est partagée : toute l'équipe voit ce qui attend de partir, envoyés des trois derniers jours compris.
async function list(compteId, userId) {
  const { rows } = await db().query(
    `SELECT * FROM mail_differes
      WHERE compte_id = $1 AND (statut = ANY($2) OR (statut = 'envoye' AND envoye_at > NOW() - interval '3 days'))
      ORDER BY CASE WHEN statut = 'envoye' THEN 1 ELSE 0 END, COALESCE(envoyer_at, created_at)`,
    [compteId, EN_ATTENTE]
  );
  return rows.map(row => view(row, userId));
}

async function countToDo(compteId, userId) {
  const { rows: [row] } = await db().query(
    `SELECT COUNT(*)::int AS n FROM mail_differes
      WHERE compte_id = $1 AND ((relecteur_id = $2 AND statut = 'relecture') OR (auteur_id = $2 AND statut IN ('modifications', 'echec')))`,
    [compteId, userId]
  );
  return row.n;
}

async function get(id) {
  const { rows: [row] } = await db().query('SELECT * FROM mail_differes WHERE id = $1', [id]);
  return row || null;
}

// Aperçu tel que le recevra le destinataire, avec la signature de l'auteur ; les notes « ## » y sont surlignées.
async function render(row) {
  const fields = await outgoing.composeFields(row.contenu, await authorOf(row), { notes: 'surligner' });
  return outgoing.renderMail(fields);
}

async function transition(row, version, set, params = []) {
  const { rows: [updated] } = await db().query(
    `UPDATE mail_differes SET ${set}, version = version + 1, updated_at = NOW()
      WHERE id = $1 AND version = $2 AND statut = $3 RETURNING *`,
    [row.id, version, row.statut, ...params]
  );
  if (!updated) throw conflict();
  return updated;
}

const record = (user, action, row, detail) => auditLog.record(action, user.id, user.username, `« ${row.sujet} »${detail ? `, ${detail}` : ''}`);

// Approuver : part à l'heure prévue, ou tout de suite s'il n'y en a pas.
async function approve(row, user, version) {
  if (row.relecteur_id !== user.id || row.statut !== 'relecture') throw refused('Seul le relecteur peut approuver ce message.');
  const updated = await transition(row, version,
    `statut = 'programme', approuve_par = $4, approuve_at = NOW(), commentaire = NULL,
     envoyer_at = CASE WHEN envoyer_at > NOW() THEN envoyer_at ELSE NOW() END`, [outgoing.displayName(user)]);
  record(user, 'mail_relecture_ok', updated);
  setImmediate(tick);
  return updated;
}

async function requestChanges(row, user, version, commentaire) {
  if (row.relecteur_id !== user.id || row.statut !== 'relecture') throw refused('Seul le relecteur peut demander des modifications.');
  const text = String(commentaire || '').trim().slice(0, 1000);
  if (!text) throw refused('Préciser les modifications demandées.');
  const updated = await transition(row, version, "statut = 'modifications', commentaire = $4", [text]);
  record(user, 'mail_relecture_modifs', updated);
  notifyByEmail(row.auteur_id, `Modifications demandées : ${row.sujet}`, [
    `${outgoing.displayName(user)} demande des modifications avant l'envoi de « ${row.sujet} ».`,
    `Commentaire : ${text}`,
    `Reprendre le message : ${link(row)}`,
  ]);
  return updated;
}

/* Modification du contenu par l'auteur ou le relecteur. Une modification de l'auteur après une approbation
   ou une demande de modifications renvoie le message en relecture : l'approbation portait sur l'ancienne version. */
async function update(row, user, version, body, prepared) {
  const estAuteur = row.auteur_id === user.id;
  if (!(estAuteur || row.relecteur_id === user.id) || !MODIFIABLES.includes(row.statut)) throw refused('Ce message ne peut plus être modifié.');
  const backToReview = estAuteur && row.relecteur_id && (row.statut === 'modifications' || row.approuve_par);
  const statut = backToReview ? 'relecture' : (row.statut === 'echec' ? 'programme' : row.statut);
  const updated = await transition(row, version,
    `contenu = $4, sujet = $5, destinataires = $6, modifie_par = $7, statut = $8::text, erreur = NULL,
     approuve_par = CASE WHEN $9::boolean THEN NULL ELSE approuve_par END, approuve_at = CASE WHEN $9::boolean THEN NULL ELSE approuve_at END,
     envoyer_at = CASE WHEN $8::text = 'programme' AND (envoyer_at IS NULL OR envoyer_at < NOW()) THEN NOW() ELSE envoyer_at END`,
    [JSON.stringify(contenuOf(body)), prepared.fields.sujet, destinatairesOf(prepared), outgoing.displayName(user), statut, Boolean(backToReview)]);
  record(user, 'mail_differe_modif', updated, backToReview ? 'renvoyé en relecture' : '');
  if (backToReview && row.statut === 'modifications') {
    notifyByEmail(row.relecteur_id, `Relecture demandée : ${row.sujet}`, [`${row.auteur_nom} a modifié « ${row.sujet} » et demande une nouvelle relecture.`, `Relire le message : ${link(row)}`]);
  }
  if (statut === 'programme') setImmediate(tick);
  return updated;
}

async function reschedule(row, user, version, envoyerAt) {
  if (row.auteur_id !== user.id || !MODIFIABLES.includes(row.statut)) throw refused('Seul l\'auteur peut changer la date d\'envoi.');
  const statut = row.statut === 'echec' ? 'programme' : row.statut;
  if (!envoyerAt && (statut === 'programme' || !row.relecteur_id)) throw refused('Choisir une date d\'envoi.');
  const updated = await transition(row, version, 'envoyer_at = $4, statut = $5::text, erreur = NULL', [envoyerAt, statut]);
  record(user, 'mail_differe_date', updated, envoyerAt ? new Date(envoyerAt).toISOString() : 'dès l\'approbation');
  return updated;
}

async function sendNow(row, user, version) {
  if (row.auteur_id !== user.id || !['programme', 'echec'].includes(row.statut)) throw refused('Ce message ne peut pas partir maintenant.');
  const updated = await transition(row, version, "statut = 'programme', envoyer_at = NOW(), erreur = NULL");
  record(user, 'mail_differe_maintenant', updated);
  setImmediate(tick);
  return updated;
}

// Annuler rend le message à son auteur, en brouillon : rien n'est perdu.
async function cancel(row, user, version) {
  if (row.auteur_id !== user.id || !MODIFIABLES.includes(row.statut)) throw refused('Seul l\'auteur peut annuler ce message.');
  const attachments = await readPieces(row.id, row.pieces).catch(() => []);
  const updated = await transition(row, version, "statut = 'annule'");
  dropPieces(row.id);
  return { row: updated, attachments };
}

/* Boucle d'envoi. Une ligne est prise par un UPDATE avec SKIP LOCKED : un seul envoi par message. */
async function sendOne(row) {
  try {
    const account = await accounts.resolve(row.compte_id);
    if (!account || !account.box.isConfigured()) throw refused('Boîte mail introuvable ou non configurée.');
    const author = await authorOf(row);
    const prepared = await outgoing.prepare(row.contenu, author);
    const attachments = await readPieces(row.id, row.pieces);
    outgoing.checkSize(attachments);
    const { copie } = await outgoing.deliver({ account, user: author, body: row.contenu, ...prepared, attachments });
    await db().query("UPDATE mail_differes SET statut = 'envoye', envoye_at = NOW(), erreur = $2, updated_at = NOW() WHERE id = $1",
      [row.id, copie ? null : 'Envoyé, mais sans copie dans Envoyés.']);
    auditLog.record('mail_send', row.auteur_id, row.auteur_nom, `« ${row.sujet} », envoi ${row.relecteur_nom ? `relu par ${row.relecteur_nom}` : 'programmé'}, ${row.destinataires}`);
    dropPieces(row.id);
  } catch (err) {
    const message = err.refused || err.notSent ? err.message : 'Envoi impossible. Le détail figure dans le journal des erreurs.';
    if (!err.refused) errorLog.record('mail', `Envoi différé ${row.id} : ${(err.cause || err).message}`, null);
    await db().query("UPDATE mail_differes SET statut = 'echec', erreur = $2, version = version + 1, updated_at = NOW() WHERE id = $1", [row.id, message]);
    auditLog.record('mail_send_fail', row.auteur_id, row.auteur_nom, `« ${row.sujet} », envoi différé : ${message}`);
  }
}

let running = null;
function tick() {
  if (running) return running;
  running = (async () => {
    for (;;) {
      const { rows: [row] } = await db().query(
        `UPDATE mail_differes SET statut = 'envoi', updated_at = NOW()
          WHERE id = (SELECT id FROM mail_differes WHERE statut = 'programme' AND envoyer_at <= NOW()
                       ORDER BY envoyer_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING *`
      );
      if (!row) return;
      await sendOne(row);
    }
  })().catch(err => errorLog.record('mail', `Boucle des envois différés : ${err.message}`, null))
    .finally(() => { running = null; });
  return running;
}

// Un envoi pris par la boucle au moment d'un redémarrage a pu partir ou non : la personne vérifie avant de renvoyer.
async function start() {
  await db().query(
    `UPDATE mail_differes SET statut = 'echec', version = version + 1, updated_at = NOW(),
            erreur = 'Envoi interrompu par un redémarrage. Vérifier Envoyés avant de renvoyer.'
      WHERE statut = 'envoi'`
  );
  setInterval(tick, TICK_MS).unref();
  tick();
}

// Notifications du panel : ce qui attend la personne.
async function forNotifications(userId) {
  const { rows } = await db().query(
    `SELECT id, compte_id, statut, sujet, auteur_nom, relecteur_nom, commentaire, erreur FROM mail_differes
      WHERE (relecteur_id = $1 AND statut = 'relecture') OR (auteur_id = $1 AND statut IN ('modifications', 'echec'))
      ORDER BY updated_at`,
    [userId]
  );
  return rows.map(row => ({
    type: 'mail-review',
    title: { relecture: 'Message à relire', modifications: 'Modifications demandées', echec: 'Envoi échoué' }[row.statut] + ` : ${row.sujet}`,
    detail: row.statut === 'relecture' ? `Demandé par ${row.auteur_nom}.` : (row.statut === 'modifications' ? `${row.relecteur_nom} : ${row.commentaire}` : row.erreur),
    url: `/admin/mail${row.compte_id ? `?compte=${row.compte_id}` : ''}#differe=${row.id}`,
  }));
}

module.exports = {
  reviewers, authorOf, parseWhen, create, list, countToDo, get, view, render, approve, requestChanges, update, reschedule, sendNow, cancel,
  start, tick, forNotifications,
};
