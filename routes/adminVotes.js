// Panel admin : assemblées générales, membres, procurations et résolutions mises au vote.
const express    = require('express');
const router     = express.Router();
const db         = require('../app');
const isAdmin    = require('../middlewares/isAdmin');
const recentAuth = require('../middlewares/recentAuth');
const auditLog   = require('../utils/auditLog');
const errorLog   = require('../utils/errorLog');
const pluriel    = require('../utils/pluriel');
const { sendCsv } = require('../utils/csvSafe');
const service    = require('../utils/voteService');
const votePv     = require('../utils/votePv');

const MAX_MEMBRES = 500;
const MAX_RESOLUTIONS = 100;
const EMAIL_RE = /[^\s<>;,"']+@[^\s<>;,"']+\.[^\s<>;,"']+/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const INTERNAL = 'Action impossible. Le détail figure dans le journal des erreurs.';

const ERRORS = {
  closed: 'Assemblée clôturée.',
  disabled: 'Procurations désactivées pour cette assemblée.',
  self: 'Un membre ne peut pas se donner procuration.',
  holds: 'Ce membre porte une procuration : il ne peut pas donner la sienne.',
  holder_represented: 'Le mandataire choisi a lui-même donné procuration.',
  max_reached: 'Le mandataire choisi porte déjà le nombre maximum de procurations.',
  not_found: 'Membre introuvable.',
  no_proxy: 'Aucune procuration en cours.',
  invalid: 'Données invalides.',
  not_allowed: 'Action non autorisée.',
};

const STATUTS = { brouillon: 'Non ouverte', ouverte: 'Vote ouvert', close: 'Vote clos' };
const CHOIX_LABELS = { pour: 'Pour', contre: 'Contre', abstention: 'Abstention' };

// Envois de liens en cours, par assemblée : un second clic ne relance pas la boucle.
const sending = new Set();

function audit(req, action, details) {
  auditLog.record(action, req.session.userId, req.session.username, details);
}

function fail(res, err, context) {
  if (err instanceof service.VoteError) return res.status(err.status).json({ error: ERRORS[err.code] || INTERNAL });
  if (err.status && err.expose) return res.status(err.status).json({ error: err.message });
  errorLog.record('vote', `${context} : ${err.message}`, null);
  res.status(500).json({ error: INTERNAL });
}

// L'empreinte entre au journal d'audit, conservé hors de la base : une seconde trace du scellé.
// Un registre dont les bulletins ne correspondent pas à l'émargement est signalé tout de suite.
function auditSeal(req, resolution, register) {
  audit(req, 'vote_resolution_seal', `Assemblée ${resolution.assemblee_id}, résolution ${resolution.id} : ${register.bulletins} bulletins, ${register.emargements} votants, empreinte ${register.empreinte}`);
  if (register.bulletins !== register.emargements) {
    errorLog.record('vote', `Résolution ${resolution.id} : ${register.bulletins} bulletins pour ${register.emargements} votants`, null);
  }
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

const dateFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: service.TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const shortFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: service.TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmt = (value, formatter = dateFmt) => (value ? formatter.format(new Date(value)) : null);

function parseAssemblee(body) {
  const titre = String(body.titre || '').trim().slice(0, 200);
  if (!titre) throw httpError(400, 'Titre obligatoire.');
  const date = String(body.date || '').trim();
  if (date && !DATETIME_RE.test(date)) throw httpError(400, 'Date invalide.');
  const max = Number(body.max_procurations);
  if (!Number.isInteger(max) || max < 0 || max > service.MAX_PROCURATIONS) {
    throw httpError(400, `Nombre de procurations par membre : de 0 à ${service.MAX_PROCURATIONS}.`);
  }
  return {
    titre,
    date: date || null,
    lieu: String(body.lieu || '').trim().slice(0, 300) || null,
    message: String(body.message || '').trim().slice(0, 4000) || null,
    max,
  };
}

function parseResolution(body) {
  const titre = String(body.titre || '').trim().slice(0, 300);
  if (!titre) throw httpError(400, 'Intitulé obligatoire.');
  const majorite = String(body.majorite || 'simple');
  if (!service.MAJORITES[majorite]) throw httpError(400, 'Majorité invalide.');
  return {
    titre,
    description: String(body.description || '').trim().slice(0, 4000) || null,
    secret: body.secret === true || body.secret === 'true',
    majorite,
  };
}

// « Nom ; email », « Nom <email> », « email » seul : une personne par ligne.
function parseMembres(raw) {
  const lines = String(raw || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw httpError(400, 'Aucun membre à ajouter.');
  if (lines.length > MAX_MEMBRES) throw httpError(400, `${MAX_MEMBRES} membres maximum.`);
  const seen = new Set();
  return lines.map((line, i) => {
    const match = EMAIL_RE.exec(line);
    const email = match ? match[0].toLowerCase().slice(0, 254) : null;
    let nom = (match ? line.replace(match[0], ' ') : line).replace(/[<>;,\t"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!nom) nom = email;
    if (!nom) throw httpError(400, `Ligne ${i + 1} : nom manquant.`);
    if (email) {
      if (seen.has(email)) throw httpError(400, `L'email ${email} figure deux fois.`);
      seen.add(email);
    }
    return { nom, email };
  });
}

async function loadAssemblee(id) {
  if (!service.isId(id)) return null;
  const { rows } = await db.query(
    `SELECT a.*, to_char(a.date_ag AT TIME ZONE '${service.TZ}', 'YYYY-MM-DD"T"HH24:MI') AS date_input
       FROM vote_assemblees a WHERE a.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function openAssemblee(req) {
  const assemblee = await loadAssemblee(req.params.id);
  if (!assemblee) throw httpError(404, 'Assemblée introuvable.');
  if (assemblee.cloturee_at) throw httpError(409, 'Assemblée clôturée.');
  return assemblee;
}

// Contrôle des registres scellés, gardé une minute : le panel recharge toutes les 5 s pendant un vote.
const checkCache = new Map();
async function registerCheck(resolution, counts) {
  const cached = checkCache.get(resolution.id);
  if (cached && Date.now() - cached.at < 60 * 1000) return cached.value;
  const value = service.checkRegister(resolution, await service.resolutionRegister(resolution), counts);
  checkCache.set(resolution.id, { at: Date.now(), value });
  return value;
}

// Tout ce qu'affiche la page d'une assemblée. Les totaux d'une résolution n'apparaissent qu'à sa clôture.
async function adminData(assemblee) {
  const [membresRes, resolutionsRes] = await Promise.all([
    db.query(`SELECT id, nom, email, email_sent, viewed_at, mandataire_id, procuration_par, procuration_at
                FROM vote_membres WHERE assemblee_id = $1 ORDER BY nom, id`, [assemblee.id]),
    db.query('SELECT * FROM vote_resolutions WHERE assemblee_id = $1 ORDER BY position, id', [assemblee.id]),
  ]);
  const membres = membresRes.rows;
  const resolutions = service.orderResolutions(resolutionsRes.rows);
  const titreOf = new Map(resolutions.map(r => [r.id, r.titre]));
  const ids = resolutions.map(r => r.id);
  const [marksRes, counts] = await Promise.all([
    db.query('SELECT resolution_id, membre_id, vote_par, choix FROM vote_emargements WHERE resolution_id = ANY($1)', [ids]),
    service.tallies(resolutions.filter(r => r.statut === 'close').map(r => r.id)),
  ]);
  const marksOf = new Map(ids.map(id => [id, []]));
  for (const mark of marksRes.rows) marksOf.get(mark.resolution_id).push(mark);
  const checks = new Map(await Promise.all(resolutions
    .filter(r => r.statut === 'close' && r.empreinte)
    .map(async r => [r.id, await registerCheck(r, counts.get(r.id))])));

  return {
    assemblee: {
      id: assemblee.id,
      titre: assemblee.titre,
      date: fmt(assemblee.date_ag),
      dateInput: assemblee.date_input,
      lieu: assemblee.lieu,
      message: assemblee.message,
      maxProcurations: assemblee.max_procurations,
      closed: Boolean(assemblee.cloturee_at),
      clotureeLe: fmt(assemblee.cloturee_at),
      empreinte: assemblee.empreinte || null,
    },
    stats: {
      membres: membres.length,
      ouverts: membres.filter(m => m.viewed_at).length,
      procurations: membres.filter(m => m.mandataire_id).length,
      sansLien: membres.filter(m => m.email && m.email_sent !== true).length,
      envoiEnCours: sending.has(assemblee.id),
    },
    membres: membres.map(m => ({
      id: m.id,
      nom: m.nom,
      email: m.email,
      emailSent: m.email_sent,
      viewed: Boolean(m.viewed_at),
      mandataireId: m.mandataire_id,
      procurationPar: m.procuration_par,
    })),
    resolutions: resolutions.map(r => {
      const marks = marksOf.get(r.id);
      const closed = r.statut === 'close';
      return {
        id: r.id,
        numero: r.numero,
        parentId: r.parent_id,
        estPoint: r.est_point,
        titre: r.titre,
        // Pour les exports : un sous-vote se lit avec le titre de son point.
        libelle: r.parent_id ? `${titreOf.get(r.parent_id)} : ${r.titre}` : r.titre,
        description: r.description,
        secret: r.secret,
        majorite: r.majorite,
        majoriteLabel: service.MAJORITES[r.majorite].label,
        statut: r.statut,
        statutLabel: STATUTS[r.statut],
        ouverteLe: fmt(r.ouverte_at, shortFmt),
        closeLe: fmt(r.close_at, shortFmt),
        votants: marks.length,
        emargements: marks.map(m => ({
          membreId: m.membre_id,
          voteParId: m.vote_par !== m.membre_id ? m.vote_par : null,
          choix: closed && !r.secret ? m.choix : null,
        })),
        result: closed ? service.result(r, counts.get(r.id), marks.length, membres.length) : null,
        empreinte: closed ? r.empreinte || null : null,
        controle: checks.get(r.id) || null,
      };
    }),
  };
}

router.get('/', isAdmin, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT a.*,
              (SELECT count(*)::int FROM vote_membres m WHERE m.assemblee_id = a.id) AS membres,
              (SELECT count(*)::int FROM vote_resolutions r WHERE r.assemblee_id = a.id AND NOT r.est_point) AS resolutions,
              (SELECT count(*)::int FROM vote_resolutions r WHERE r.assemblee_id = a.id AND r.statut = 'ouverte') AS ouvertes
         FROM vote_assemblees a
        ORDER BY a.cloturee_at IS NOT NULL, COALESCE(a.date_ag, a.created_at) DESC
        LIMIT 200`
    );
    res.render('votes.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Votes',
      assemblees: rows.map(a => ({
        id: a.id,
        titre: a.titre,
        date: fmt(a.date_ag, shortFmt) || '',
        lieu: a.lieu,
        membres: pluriel(a.membres, 'membre'),
        resolutions: pluriel(a.resolutions, 'résolution'),
        statutLabel: a.cloturee_at ? 'Clôturée' : (a.ouvertes ? 'Vote en cours' : 'En préparation'),
        statutBadge: a.cloturee_at ? 'badge-neutral' : (a.ouvertes ? 'badge-success' : 'badge-pending'),
      })),
    });
  } catch (err) { next(err); }
});

router.post('/', isAdmin, async (req, res) => {
  try {
    const data = parseAssemblee(req.body || {});
    const { rows } = await db.query(
      `INSERT INTO vote_assemblees (titre, date_ag, lieu, message, max_procurations, created_by, created_by_name)
       VALUES ($1, $2::timestamp AT TIME ZONE '${service.TZ}', $3, $4, $5, $6, $7) RETURNING id`,
      [data.titre, data.date, data.lieu, data.message, data.max, req.user.id, req.user.displayName]
    );
    audit(req, 'vote_assemblee_create', `Assemblée ${rows[0].id} « ${data.titre} »`);
    res.json({ ok: true, id: rows[0].id });
  } catch (err) { fail(res, err, 'Création d\'assemblée'); }
});

router.get('/:id(\\d+)', isAdmin, async (req, res, next) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return next();
    res.render('vote-assemblee.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: assemblee.titre,
      titre: assemblee.titre,
      data: await adminData(assemblee),
      majorites: Object.entries(service.MAJORITES).map(([value, m]) => ({ value, label: m.label })),
      maxProcurations: service.MAX_PROCURATIONS,
    });
  } catch (err) { next(err); }
});

router.get('/:id(\\d+)/data', isAdmin, async (req, res) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return res.status(404).json({ error: 'Assemblée introuvable.' });
    res.json(await adminData(assemblee));
  } catch (err) { fail(res, err, 'Lecture d\'assemblée'); }
});

router.post('/:id(\\d+)', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const data = parseAssemblee(req.body || {});
    await db.query(
      `UPDATE vote_assemblees SET titre = $2, date_ag = $3::timestamp AT TIME ZONE '${service.TZ}', lieu = $4, message = $5, max_procurations = $6
        WHERE id = $1`,
      [assemblee.id, data.titre, data.date, data.lieu, data.message, data.max]
    );
    service.notify(assemblee.id);
    audit(req, 'vote_assemblee_update', `Assemblée ${assemblee.id} « ${data.titre} »`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Modification d\'assemblée'); }
});

router.post('/:id(\\d+)/cloturer', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [assemblee] } = await client.query('SELECT * FROM vote_assemblees WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!assemblee) throw httpError(404, 'Assemblée introuvable.');
    if (assemblee.cloturee_at) throw httpError(409, 'Assemblée déjà clôturée.');
    // Le verrou attend la fin des votes en cours sur les résolutions encore ouvertes.
    await client.query(`SELECT id FROM vote_resolutions WHERE assemblee_id = $1 AND statut = 'ouverte' FOR UPDATE`, [assemblee.id]);
    const closed = await client.query(
      `UPDATE vote_resolutions SET statut = 'close', close_at = now() WHERE assemblee_id = $1 AND statut = 'ouverte' RETURNING *`,
      [assemblee.id]
    );
    const sealed = [];
    for (const r of closed.rows) sealed.push([r, await service.sealResolution(client, r.id)]);
    const register = await service.assemblyRegister(assemblee, client);
    await client.query('UPDATE vote_assemblees SET cloturee_at = now(), empreinte = $2 WHERE id = $1', [assemblee.id, register.empreinte]);
    await client.query('COMMIT');
    for (const [r, reg] of sealed) auditSeal(req, r, reg);
    service.notify(assemblee.id);
    audit(req, 'vote_assemblee_close', `Assemblée ${assemblee.id} « ${assemblee.titre} »${closed.rowCount ? `, ${pluriel(closed.rowCount, 'vote clos', 'votes clos')}` : ''}, empreinte ${register.empreinte}`);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, err, 'Clôture d\'assemblée');
  } finally {
    client.release();
  }
});

router.post('/:id(\\d+)/delete', isAdmin, recentAuth, async (req, res) => {
  try {
    const { rows } = await db.query('DELETE FROM vote_assemblees WHERE id = $1 RETURNING id, titre', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Assemblée introuvable.' });
    service.notify(rows[0].id);
    audit(req, 'vote_assemblee_delete', `Assemblée ${rows[0].id} « ${rows[0].titre} »`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Suppression d\'assemblée'); }
});

/* ── Membres ── */

router.post('/:id(\\d+)/membres', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    const assemblee = await openAssemblee(req);
    const list = parseMembres((req.body || {}).lignes);
    await client.query('BEGIN');
    const { rows: existing } = await client.query('SELECT LOWER(email) AS email FROM vote_membres WHERE assemblee_id = $1', [assemblee.id]);
    if (existing.length + list.length > MAX_MEMBRES) throw httpError(400, `${MAX_MEMBRES} membres maximum par assemblée.`);
    const known = new Set(existing.map(r => r.email).filter(Boolean));
    const doublons = list.filter(m => m.email && known.has(m.email)).map(m => m.email);
    if (doublons.length) throw httpError(400, `Déjà membres : ${doublons.slice(0, 5).join(', ')}${doublons.length > 5 ? '…' : ''}.`);
    for (const m of list) {
      await client.query(
        'INSERT INTO vote_membres (assemblee_id, nom, email, token) VALUES ($1, $2, $3, $4)',
        [assemblee.id, m.nom, m.email, service.newToken()]
      );
    }
    await client.query('COMMIT');
    service.notify(assemblee.id);
    audit(req, 'vote_membres_add', `Assemblée ${assemblee.id} : ${pluriel(list.length, 'membre')} ajouté${list.length > 1 ? 's' : ''}`);
    res.json({ ok: true, count: list.length });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, err, 'Ajout de membres');
  } finally {
    client.release();
  }
});

async function loadMembre(req) {
  if (!service.isId(req.params.mid)) throw httpError(404, 'Membre introuvable.');
  const { rows: [membre] } = await db.query('SELECT * FROM vote_membres WHERE id = $1 AND assemblee_id = $2', [req.params.mid, req.params.id]);
  if (!membre) throw httpError(404, 'Membre introuvable.');
  return membre;
}

router.post('/:id(\\d+)/membres/:mid/delete', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const membre = await loadMembre(req);
    const { rows: [used] } = await db.query(
      'SELECT 1 FROM vote_emargements WHERE membre_id = $1 OR vote_par = $1 LIMIT 1',
      [membre.id]
    );
    if (used) return res.status(409).json({ error: 'Ce membre a déjà voté ou voté pour un autre : il reste dans le registre.' });
    const { rows: mandants } = await db.query('SELECT id FROM vote_membres WHERE mandataire_id = $1', [membre.id]);
    await db.query('DELETE FROM vote_membres WHERE id = $1', [membre.id]);
    service.notify(assemblee.id);
    audit(req, 'vote_membre_delete', `Assemblée ${assemblee.id} : ${membre.nom}${mandants.length ? `, ${pluriel(mandants.length, 'procuration annulée', 'procurations annulées')}` : ''}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Retrait de membre'); }
});

router.get('/:id(\\d+)/membres/:mid/lien', isAdmin, async (req, res) => {
  try {
    const membre = await loadMembre(req);
    audit(req, 'vote_link_copy', `Assemblée ${membre.assemblee_id}, lien de ${membre.nom}`);
    res.json({ url: service.voteUrl(membre.token) });
  } catch (err) { fail(res, err, 'Lien de vote'); }
});

router.post('/:id(\\d+)/membres/:mid/nouveau-lien', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const membre = await loadMembre(req);
    await db.query('UPDATE vote_membres SET token = $2, email_sent = NULL, email_sent_at = NULL, viewed_at = NULL WHERE id = $1', [membre.id, service.newToken()]);
    service.notify(assemblee.id, [membre.id]);
    audit(req, 'vote_link_rotate', `Assemblée ${assemblee.id}, nouveau lien pour ${membre.nom}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Nouveau lien de vote'); }
});

router.post('/:id(\\d+)/membres/:mid/envoyer', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const membre = await loadMembre(req);
    if (!membre.email) return res.status(400).json({ error: 'Ce membre n\'a pas d\'email. Le lien peut être copié et transmis à la main.' });
    const ok = await service.sendInvitation(assemblee, membre);
    audit(req, 'vote_link_send', `Assemblée ${assemblee.id}, lien envoyé à ${membre.email}`);
    if (!ok) return res.status(502).json({ error: 'L\'email n\'est pas parti. Le lien peut être copié et transmis à la main.' });
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Envoi du lien de vote'); }
});

// Envoie le lien aux membres qui ne l'ont pas encore reçu, un par un, en arrière-plan.
router.post('/:id(\\d+)/envoyer', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    if (sending.has(assemblee.id)) return res.status(409).json({ error: 'Envoi déjà en cours.' });
    const { rows } = await db.query(
      'SELECT * FROM vote_membres WHERE assemblee_id = $1 AND email IS NOT NULL AND email_sent IS NOT TRUE ORDER BY id',
      [assemblee.id]
    );
    if (!rows.length) return res.status(400).json({ error: 'Tous les membres avec un email ont déjà reçu leur lien.' });
    sending.add(assemblee.id);
    audit(req, 'vote_links_send', `Assemblée ${assemblee.id} : envoi à ${pluriel(rows.length, 'membre')}`);
    res.json({ ok: true, count: rows.length });
    (async () => {
      let failed = 0;
      for (const membre of rows) if (!(await service.sendInvitation(assemblee, membre))) failed++;
      if (failed) errorLog.record('vote', `Assemblée ${assemblee.id} : ${pluriel(failed, 'lien non envoyé', 'liens non envoyés')}`, null);
    })().finally(() => sending.delete(assemblee.id));
  } catch (err) { fail(res, err, 'Envoi des liens de vote'); }
});

/* ── Procurations ── */

router.post('/:id(\\d+)/procurations', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const body = req.body || {};
    const done = await service.setProxy({ assembleeId: assemblee.id, mandantId: body.mandant, mandataireId: body.mandataire, par: 'equipe' });
    audit(req, 'vote_procuration_set', `Assemblée ${assemblee.id} : ${done.mandant.nom} donne procuration à ${done.mandataire.nom}`);
    service.sendProxyNotice(done.assemblee, done.mandant, done.mandataire.id);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Procuration'); }
});

router.post('/:id(\\d+)/procurations/:mid/delete', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const revoked = await service.revokeProxy({ assembleeId: assemblee.id, mandantId: req.params.mid });
    audit(req, 'vote_procuration_remove', `Assemblée ${assemblee.id} : procuration de ${revoked.nom} à ${revoked.mandataire_nom} retirée`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Retrait de procuration'); }
});

/* ── Résolutions ── */

async function loadResolution(req, client = db, lock = '') {
  if (!service.isId(req.params.rid)) throw httpError(404, 'Résolution introuvable.');
  const { rows: [resolution] } = await client.query(
    `SELECT * FROM vote_resolutions WHERE id = $1 AND assemblee_id = $2 ${lock}`,
    [req.params.rid, req.params.id]
  );
  if (!resolution) throw httpError(404, 'Résolution introuvable.');
  return resolution;
}

router.post('/:id(\\d+)/resolutions', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const body = req.body || {};
    const data = parseResolution(body);
    const estPoint = body.point === true;
    let parentId = null;
    if (body.parent != null && body.parent !== '') {
      if (estPoint || !service.isId(body.parent)) throw httpError(400, 'Point invalide.');
      const { rows: [parent] } = await db.query(
        'SELECT id FROM vote_resolutions WHERE id = $1 AND assemblee_id = $2 AND est_point',
        [body.parent, assemblee.id]
      );
      if (!parent) throw httpError(404, 'Point introuvable.');
      parentId = parent.id;
    }
    const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM vote_resolutions WHERE assemblee_id = $1', [assemblee.id]);
    if (n >= MAX_RESOLUTIONS) return res.status(400).json({ error: `${MAX_RESOLUTIONS} résolutions maximum.` });
    const { rows: [row] } = await db.query(
      `INSERT INTO vote_resolutions (assemblee_id, position, titre, description, secret, majorite, est_point, parent_id)
       VALUES ($1, (SELECT COALESCE(max(position), 0) + 1 FROM vote_resolutions WHERE assemblee_id = $1 AND parent_id IS NOT DISTINCT FROM $7::int),
               $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [assemblee.id, data.titre, data.description, data.secret, data.majorite, estPoint, parentId]
    );
    service.notify(assemblee.id);
    const kind = estPoint ? 'point' : (parentId ? `sous-vote du point ${parentId}` : 'résolution');
    audit(req, 'vote_resolution_create', `Assemblée ${assemblee.id}, ${kind} ${row.id} « ${data.titre} » (${data.secret ? 'secret' : 'nominatif'})`);
    res.json({ ok: true, id: row.id });
  } catch (err) { fail(res, err, 'Création de résolution'); }
});

router.post('/:id(\\d+)/resolutions/:rid', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const data = parseResolution(req.body || {});
    const { rowCount } = await db.query(
      `UPDATE vote_resolutions SET titre = $3, description = $4, secret = $5, majorite = $6
        WHERE id = $1 AND assemblee_id = $2 AND statut = 'brouillon'`,
      [req.params.rid, assemblee.id, data.titre, data.description, data.secret, data.majorite]
    );
    if (!rowCount) return res.status(409).json({ error: 'Une résolution ouverte au vote ne se modifie plus.' });
    service.notify(assemblee.id);
    audit(req, 'vote_resolution_update', `Assemblée ${assemblee.id}, résolution ${req.params.rid} « ${data.titre} » (${data.secret ? 'secret' : 'nominatif'})`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Modification de résolution'); }
});

// Le verrou sur la ligne sérialise la suppression d'un point avec l'ouverture de ses sous-votes,
// qui verrouille aussi le point : un sous-vote ouvert entre-temps est vu par la vérification.
router.post('/:id(\\d+)/resolutions/:rid/delete', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    const assemblee = await openAssemblee(req);
    await client.query('BEGIN');
    const resolution = await loadResolution(req, client, 'FOR UPDATE');
    const { rows: [started] } = await client.query(
      `SELECT 1 FROM vote_resolutions WHERE parent_id = $1 AND statut <> 'brouillon' LIMIT 1`,
      [resolution.id]
    );
    if (resolution.statut !== 'brouillon' || started) {
      throw httpError(409, 'Une résolution ouverte au vote, ou un point dont un sous-vote a été ouvert, reste dans le registre.');
    }
    await client.query('DELETE FROM vote_resolutions WHERE id = $1', [resolution.id]);
    await client.query('COMMIT');
    service.notify(assemblee.id);
    audit(req, 'vote_resolution_delete', `Assemblée ${assemblee.id}, ${resolution.est_point ? 'point' : 'résolution'} ${resolution.id} « ${resolution.titre} »`);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, err, 'Suppression de résolution');
  } finally {
    client.release();
  }
});

router.post('/:id(\\d+)/resolutions/:rid/deplacer', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    const assemblee = await openAssemblee(req);
    const sens = Number((req.body || {}).sens) < 0 ? -1 : 1;
    await client.query('BEGIN');
    // Un point se déplace parmi les résolutions, un sous-vote parmi les sous-votes de son point.
    const { rows } = await client.query(
      `SELECT r.id FROM vote_resolutions r
        WHERE r.assemblee_id = $1
          AND r.parent_id IS NOT DISTINCT FROM (SELECT parent_id FROM vote_resolutions WHERE id = $2 AND assemblee_id = $1)
        ORDER BY r.position, r.id FOR UPDATE`,
      [assemblee.id, req.params.rid]
    );
    const order = rows.map(r => r.id);
    const index = order.indexOf(Number(req.params.rid));
    if (index < 0) throw httpError(404, 'Résolution introuvable.');
    const other = index + sens;
    if (other >= 0 && other < order.length) {
      [order[index], order[other]] = [order[other], order[index]];
      for (const [position, id] of order.entries()) {
        await client.query('UPDATE vote_resolutions SET position = $2 WHERE id = $1', [id, position + 1]);
      }
    }
    await client.query('COMMIT');
    service.notify(assemblee.id);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, err, 'Ordre des résolutions');
  } finally {
    client.release();
  }
});

// Dans un point, un seul sous-vote à la fois : le point est verrouillé le temps de vérifier.
async function openResolution(req, assemblee, resolutionId) {
  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM vote_membres WHERE assemblee_id = $1', [assemblee.id]);
  if (!n) throw httpError(400, 'Ajouter les membres avant d\'ouvrir un vote.');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [resolution] } = await client.query(
      'SELECT * FROM vote_resolutions WHERE id = $1 AND assemblee_id = $2 FOR UPDATE',
      [resolutionId, assemblee.id]
    );
    if (!resolution) throw httpError(404, 'Résolution introuvable.');
    if (resolution.est_point) throw httpError(400, 'Un point n\'est pas mis au vote : ses sous-votes le sont.');
    if (resolution.statut !== 'brouillon') throw httpError(409, 'Ce vote a déjà été ouvert.');
    if (resolution.parent_id) {
      await client.query('SELECT id FROM vote_resolutions WHERE id = $1 FOR UPDATE', [resolution.parent_id]);
      const { rows: [open] } = await client.query(
        `SELECT titre FROM vote_resolutions WHERE parent_id = $1 AND statut = 'ouverte' LIMIT 1`,
        [resolution.parent_id]
      );
      if (open) throw httpError(409, `« ${open.titre} » est encore ouvert. Le clôturer avant d'ouvrir le vote suivant.`);
    }
    await client.query(`UPDATE vote_resolutions SET statut = 'ouverte', ouverte_at = now() WHERE id = $1`, [resolution.id]);
    await client.query('COMMIT');
    service.notify(assemblee.id);
    audit(req, 'vote_resolution_open', `Assemblée ${assemblee.id}, résolution ${resolution.id} « ${resolution.titre} »`);
    return resolution;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

router.post('/:id(\\d+)/resolutions/:rid/ouvrir', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    if (!service.isId(req.params.rid)) throw httpError(404, 'Résolution introuvable.');
    await openResolution(req, assemblee, req.params.rid);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Ouverture du vote'); }
});

// « Ouvrir le vote suivant » d'un point : le premier sous-vote pas encore ouvert.
router.post('/:id(\\d+)/resolutions/:rid/suivant', isAdmin, async (req, res) => {
  try {
    const assemblee = await openAssemblee(req);
    const point = await loadResolution(req);
    if (!point.est_point) throw httpError(400, 'Seul un point a des sous-votes.');
    const { rows: [next] } = await db.query(
      `SELECT id FROM vote_resolutions WHERE parent_id = $1 AND statut = 'brouillon' ORDER BY position, id LIMIT 1`,
      [point.id]
    );
    if (!next) throw httpError(409, 'Tous les sous-votes de ce point ont été ouverts.');
    const opened = await openResolution(req, assemblee, next.id);
    res.json({ ok: true, titre: opened.titre });
  } catch (err) { fail(res, err, 'Ouverture du vote suivant'); }
});

router.post('/:id(\\d+)/resolutions/:rid/cloturer', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // FOR UPDATE attend la fin des votes en cours, qui tiennent la résolution en partage.
    const resolution = await loadResolution(req, client, 'FOR UPDATE');
    if (resolution.statut !== 'ouverte') throw httpError(409, 'Ce vote n\'est pas ouvert.');
    await client.query(`UPDATE vote_resolutions SET statut = 'close', close_at = now() WHERE id = $1`, [resolution.id]);
    const register = await service.sealResolution(client, resolution.id);
    await client.query('COMMIT');
    auditSeal(req, resolution, register);
    service.notify(resolution.assemblee_id);
    audit(req, 'vote_resolution_close', `Assemblée ${resolution.assemblee_id}, résolution ${resolution.id} « ${resolution.titre} »`);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    fail(res, err, 'Clôture du vote');
  } finally {
    client.release();
  }
});

/* ── Exports ── */

router.get('/:id(\\d+)/export/resultats', isAdmin, async (req, res, next) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return next();
    const data = await adminData(assemblee);
    const rows = data.resolutions.filter(r => !r.estPoint).map(r => ({
      numero: r.numero,
      resolution: r.libelle,
      mode: r.secret ? 'Secret' : 'Nominatif',
      majorite: r.majoriteLabel,
      statut: r.statutLabel,
      membres: data.stats.membres,
      votants: r.votants,
      pour: r.result ? r.result.pour : '',
      contre: r.result ? r.result.contre : '',
      abstention: r.result ? r.result.abstention : '',
      decision: r.result ? (r.result.adopted ? 'Adoptée' : 'Rejetée') : '',
    }));
    audit(req, 'vote_export_results', `Assemblée ${assemblee.id}`);
    sendCsv(res, `vote_${assemblee.id}_resultats`, ['numero', 'resolution', 'mode', 'majorite', 'statut', 'membres', 'votants', 'pour', 'contre', 'abstention', 'decision'], rows);
  } catch (err) { next(err); }
});

// Registre nominatif : qui a voté, en personne ou par procuration, et le choix pour les votes nominatifs clos.
router.get('/:id(\\d+)/export/registre', isAdmin, recentAuth, async (req, res, next) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return next();
    const data = await adminData(assemblee);
    const nomOf = new Map(data.membres.map(m => [m.id, m.nom]));
    const rows = [];
    for (const r of data.resolutions) {
      if (r.estPoint || r.statut === 'brouillon') continue;
      const marks = new Map(r.emargements.map(e => [e.membreId, e]));
      for (const m of data.membres) {
        const mark = marks.get(m.id);
        rows.push({
          numero: r.numero,
          resolution: r.libelle,
          membre: m.nom,
          email: m.email || '',
          procuration_a: m.mandataireId ? nomOf.get(m.mandataireId) || '' : '',
          a_vote: mark ? 'Oui' : 'Non',
          vote_par: mark && mark.voteParId ? nomOf.get(mark.voteParId) || 'Membre retiré' : '',
          choix: !mark ? '' : (r.secret ? 'Secret' : (CHOIX_LABELS[mark.choix] || 'Vote en cours')),
        });
      }
    }
    audit(req, 'vote_export_register', `Assemblée ${assemblee.id}`);
    sendCsv(res, `vote_${assemblee.id}_registre`, ['numero', 'resolution', 'membre', 'email', 'procuration_a', 'a_vote', 'vote_par', 'choix'], rows);
  } catch (err) { next(err); }
});

// Registre de vérification : bulletins (reçu et choix) et émargement de chaque résolution close.
// C'est le texte que voient les membres ; son empreinte est celle du procès-verbal.
router.get('/:id(\\d+)/registre', isAdmin, async (req, res, next) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return next();
    const register = await service.assemblyRegister(assemblee);
    audit(req, 'vote_export_verification', `Assemblée ${assemblee.id}`);
    res.set({
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="registre-verification-ag-${assemblee.id}.txt"`,
      'Cache-Control': 'private, no-store',
    });
    res.send(register.text);
  } catch (err) { next(err); }
});

router.get('/:id(\\d+)/proces-verbal', isAdmin, async (req, res, next) => {
  try {
    const assemblee = await loadAssemblee(req.params.id);
    if (!assemblee) return next();
    if (!assemblee.empreinte) return res.status(409).type('text').send('Le procès-verbal est disponible après la clôture de l\'assemblée.');
    const pdf = await votePv.generate(await adminData(assemblee));
    audit(req, 'vote_export_pv', `Assemblée ${assemblee.id}`);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="proces-verbal-votes-ag-${assemblee.id}.pdf"`,
      'Cache-Control': 'private, no-store',
    });
    res.send(pdf);
  } catch (err) { next(err); }
});

module.exports = router;
