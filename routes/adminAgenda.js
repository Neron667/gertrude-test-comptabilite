const express  = require('express');
const router   = express.Router();
const db       = require('../app');
const isAdmin  = require('../middlewares/isAdmin');
const auditLog = require('../utils/auditLog');
const agenda   = require('../utils/agenda');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const dateFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: agenda.TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDateFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: agenda.TZ, day: 'numeric', month: 'long' });
const timeFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: agenda.TZ, hour: '2-digit', minute: '2-digit' });

function audit(req, action, details) {
  auditLog.record(action, req.session.userId, req.session.username, details);
}

function isRealDate(value) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseLink(raw) {
  const value = String(raw || '').trim().slice(0, 1000);
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { throw new Error('Lien invalide.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Lien invalide.');
  return url.href;
}

function parseEvent(body) {
  const titre = String(body.titre || '').trim().slice(0, 200);
  if (!titre) throw new Error('Titre obligatoire.');

  const journee = body.journee === true;
  const pattern = journee ? DATE_RE : DATETIME_RE;
  const debut = String(body.debut || '');
  const fin = String(body.fin || '') || null;
  if (!pattern.test(debut) || !isRealDate(debut)) throw new Error('Date de début invalide.');
  if (fin && (!pattern.test(fin) || !isRealDate(fin))) throw new Error('Date de fin invalide.');
  if (fin && (journee ? fin < debut : fin <= debut)) throw new Error('La fin doit suivre le début.');

  return {
    titre,
    journee,
    debut,
    fin,
    lieu: String(body.lieu || '').trim().slice(0, 300) || null,
    lien: parseLink(body.lien),
    description: String(body.description || '').trim().slice(0, 4000) || null,
  };
}

// Sans fin saisie : une heure de réunion, ou la même journée.
const DEBUT_SQL = `($2::timestamp AT TIME ZONE '${agenda.TZ}')`;
const FIN_SQL = `(COALESCE($3::timestamp, $2::timestamp + CASE WHEN $4 THEN interval '0' ELSE interval '1 hour' END) AT TIME ZONE '${agenda.TZ}')`;

function present(row) {
  const sameDay = row.debut_local.slice(0, 10) === row.fin_local.slice(0, 10);
  let horaire;
  if (row.journee) horaire = sameDay ? 'Journée entière' : `Jusqu'au ${shortDateFmt.format(row.fin)}`;
  else if (sameDay) horaire = `${timeFmt.format(row.debut)} – ${timeFmt.format(row.fin)}`;
  else horaire = `${timeFmt.format(row.debut)} – ${shortDateFmt.format(row.fin)} ${timeFmt.format(row.fin)}`;
  return {
    id: row.id,
    titre: row.titre,
    dateLabel: dateFmt.format(row.debut),
    horaire,
    lieu: row.lieu,
    lien: row.lien,
    description: row.description,
    journee: row.journee,
    debutInput: row.journee ? row.debut_local.slice(0, 10) : row.debut_local,
    finInput: row.journee ? row.fin_local.slice(0, 10) : row.fin_local,
  };
}

router.get('/', isAdmin, async (req, res, next) => {
  try {
    const [upcoming, past, token] = await Promise.all([
      db.query(`${agenda.SELECT_EVENT} WHERE e.fin >= now() ORDER BY e.debut`),
      db.query(`${agenda.SELECT_EVENT} WHERE e.fin < now() ORDER BY e.debut DESC LIMIT 50`),
      agenda.getToken(),
    ]);
    res.render('agenda.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Agenda',
      links: agenda.links(token),
      upcoming: upcoming.rows.map(present),
      past: past.rows.map(present),
    });
  } catch (err) { next(err); }
});

router.post('/', isAdmin, async (req, res) => {
  let event;
  try { event = parseEvent(req.body || {}); } catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    const { rows } = await db.query(
      `INSERT INTO agenda_events (titre, debut, fin, journee, lieu, lien, description, created_by)
       VALUES ($1, ${DEBUT_SQL}, ${FIN_SQL}, $4, $5, $6, $7, $8) RETURNING id`,
      [event.titre, event.debut, event.fin, event.journee, event.lieu, event.lien, event.description, req.user.id]
    );
    audit(req, 'agenda_create', `Réunion ${rows[0].id} « ${event.titre} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Création réunion:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/lien/renouveler', isAdmin, async (req, res) => {
  try {
    await agenda.rotateToken();
    audit(req, 'agenda_link_rotate', 'Nouveau lien d\'abonnement');
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Renouvellement lien agenda:', err.message);
    res.status(500).json({ error: 'Renouvellement impossible.' });
  }
});

router.post('/:id(\\d+)', isAdmin, async (req, res) => {
  let event;
  try { event = parseEvent(req.body || {}); } catch (err) { return res.status(400).json({ error: err.message }); }
  try {
    const { rowCount } = await db.query(
      `UPDATE agenda_events
          SET titre = $1, debut = ${DEBUT_SQL}, fin = ${FIN_SQL}, journee = $4, lieu = $5, lien = $6,
              description = $7, sequence = sequence + 1, updated_at = now()
        WHERE id = $8`,
      [event.titre, event.debut, event.fin, event.journee, event.lieu, event.lien, event.description, req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Réunion introuvable.' });
    audit(req, 'agenda_update', `Réunion ${req.params.id} « ${event.titre} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Modification réunion:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/:id(\\d+)/delete', isAdmin, async (req, res) => {
  try {
    const { rows } = await db.query('DELETE FROM agenda_events WHERE id = $1 RETURNING titre', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Réunion introuvable.' });
    audit(req, 'agenda_delete', `Réunion ${req.params.id} « ${rows[0].titre} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Suppression réunion:', err.message);
    res.status(500).json({ error: 'Suppression impossible.' });
  }
});

module.exports = router;
