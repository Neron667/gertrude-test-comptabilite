const express   = require('express');
const router    = express.Router();
const db        = require('../app');
const isAdmin   = require('../middlewares/isAdmin');
const currentEditionOnly = require('../middlewares/currentEditionOnly');
const auditLog  = require('../utils/auditLog');
const sendEmail = require('../utils/sendEmail');
const mailAccounts = require('../utils/mailAccounts');
const { esc }   = require('../utils/emailLayout');
const editions  = require('../utils/editions');
const logos     = require('../utils/sponsorLogo');

const TZ = 'Europe/Brussels';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RECENT_EMAIL_DAYS = 7;

const STATUTS = {
  a_contacter:   { label: 'À contacter',   badge: 'badge-neutral' },
  contacte:      { label: 'Contacté',      badge: 'badge-neutral' },
  en_discussion: { label: 'En discussion', badge: 'badge-pending' },
  accord:        { label: 'Accord',        badge: 'badge-success' },
  paye:          { label: 'Payé',          badge: 'badge-success' },
  refuse:        { label: 'Refusé',        badge: 'badge-danger' },
};
const HORS_EDITION = { label: 'Hors édition', badge: 'badge-neutral' };
// Propres à une édition : stockés dans sponsor_editions, en lecture seule sur une archive.
const ANNUAL_FIELDS = ['statut', 'montant', 'contreparties', 'prochaine_action', 'prochaine_date'];
const ARCHIVE_MESSAGE = 'Cette édition est archivée : elle est en lecture seule.';
const MANUAL_TYPES = ['note', 'appel', 'rendez_vous', 'email_externe', 'email_recu'];
const TYPE_LABELS = {
  creation: 'Création', modification: 'Modification', statut: 'Statut', responsable: 'Responsable',
  note: 'Note', appel: 'Appel', rendez_vous: 'Rendez-vous',
  email_panel: 'Email envoyé', email_externe: 'Email envoyé hors panel', email_recu: 'Email reçu',
};
const FIELD_LABELS = {
  nom: 'nom', contact_nom: 'contact', contact_email: 'email', contact_telephone: 'téléphone',
  site_web: 'site web', montant: 'montant', contreparties: 'contreparties', notes: 'notes',
};

const dateTimeFmt = new Intl.DateTimeFormat('fr-BE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
const displayName = user => user.displayName || user.username;

function audit(req, action, details) {
  auditLog.record(action, req.session.userId, req.session.username, details);
}

// Fiche permanente et suivi de l'édition passée en paramètre ; participation_id est nul
// quand le sponsor ne figure pas dans cette édition. Les colonnes annuelles de
// sponsor_fiches, gardées par la migration 039, ne sont plus lues.
const selectFiche = editionParam => `
  SELECT f.id, f.sponsor_id, f.nom, f.responsable_id, f.contact_nom, f.contact_email, f.contact_telephone,
         f.site_web, f.notes, f.version, f.modifie_par, f.created_at, f.updated_at,
         se.id AS participation_id, se.statut, se.montant, se.contreparties, se.prochaine_action, se.prochaine_date,
         to_char(se.prochaine_date, 'YYYY-MM-DD') AS prochaine_date_iso,
         se.prochaine_date < (now() AT TIME ZONE '${TZ}')::date AS en_retard,
         COALESCE(NULLIF(u.full_name, ''), u.username) AS responsable_nom,
         s.active AS sponsor_actif, s.logo_path AS site_logo, s.since AS site_since, s.description AS site_description
    FROM sponsor_fiches f
    LEFT JOIN sponsor_editions se ON se.fiche_id = f.id AND se.edition_id = ${editionParam}
    LEFT JOIN users u ON u.id = f.responsable_id
    LEFT JOIN sponsors s ON s.id = f.sponsor_id`;

// Un sponsor créé depuis la section publique rejoint la fiche du même nom, ou en reçoit une,
// inscrite à l'édition courante avec l'accord déjà acquis.
async function syncPublicSponsors() {
  await db.query(`
    UPDATE sponsor_fiches f SET sponsor_id = s.id
      FROM sponsors s
     WHERE f.sponsor_id IS NULL
       AND LOWER(TRIM(f.nom)) = LOWER(TRIM(s.name))
       AND NOT EXISTS (SELECT 1 FROM sponsor_fiches o WHERE o.sponsor_id = s.id)`);
  await db.query(`
    WITH nouvelles AS (
      INSERT INTO sponsor_fiches (sponsor_id, nom, site_web)
      SELECT s.id, s.name, s.website_url
        FROM sponsors s
       WHERE NOT EXISTS (SELECT 1 FROM sponsor_fiches f WHERE f.sponsor_id = s.id)
      ON CONFLICT DO NOTHING
      RETURNING id
    )
    INSERT INTO sponsor_editions (fiche_id, edition_id, statut)
    SELECT id, $1, 'accord' FROM nouvelles WHERE $1::int IS NOT NULL`, [editions.current().id]);
}

async function teamMembers() {
  const { rows } = await db.query(
    `SELECT id, COALESCE(NULLIF(full_name, ''), username) AS nom FROM users WHERE role = 'admin' ORDER BY nom`
  );
  return rows;
}

function optionalText(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max) || null;
}

// Seuls les champs présents dans la requête sont modifiés.
function parseFields(body, team) {
  const fields = {};
  const has = key => Object.prototype.hasOwnProperty.call(body, key);

  if (has('nom')) {
    fields.nom = optionalText(body.nom, 200);
    if (!fields.nom) throw new Error('Nom obligatoire.');
  }
  if (has('statut')) {
    if (!STATUTS[body.statut]) throw new Error('Statut invalide.');
    fields.statut = body.statut;
  }
  if (has('responsable_id')) {
    const id = body.responsable_id ? Number(body.responsable_id) : null;
    if (id !== null && !team.some(member => member.id === id)) throw new Error('Responsable invalide.');
    fields.responsable_id = id;
  }
  if (has('contact_nom')) fields.contact_nom = optionalText(body.contact_nom, 200);
  if (has('contact_email')) {
    fields.contact_email = optionalText(body.contact_email, 254);
    if (fields.contact_email && !EMAIL_RE.test(fields.contact_email)) throw new Error('Email invalide.');
  }
  if (has('contact_telephone')) fields.contact_telephone = optionalText(body.contact_telephone, 50);
  if (has('site_web')) {
    fields.site_web = optionalText(body.site_web, 500);
    if (fields.site_web && !/^https?:\/\/\S+$/i.test(fields.site_web)) throw new Error('Site web invalide.');
  }
  if (has('montant')) {
    const raw = String(body.montant == null ? '' : body.montant).trim().replace(',', '.');
    const amount = raw === '' ? null : Number(raw);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount >= 1e8)) throw new Error('Montant invalide.');
    fields.montant = amount === null ? null : amount.toFixed(2);
  }
  if (has('contreparties')) fields.contreparties = optionalText(body.contreparties, 2000);
  if (has('notes')) fields.notes = optionalText(body.notes, 5000);
  if (has('prochaine_action')) fields.prochaine_action = optionalText(body.prochaine_action, 300);
  if (has('prochaine_date')) {
    fields.prochaine_date = optionalText(body.prochaine_date, 10);
    if (fields.prochaine_date && !DATE_RE.test(fields.prochaine_date)) throw new Error('Date invalide.');
  }
  return fields;
}

const addActivity = (client, ficheId, user, type, values = {}) => client.query(
  `INSERT INTO sponsor_activites (fiche_id, type, auteur_id, auteur_nom, detail, email_dest, email_sujet, email_envoye)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
  [ficheId, type, user.id, displayName(user), values.detail || null, values.dest || null, values.sujet || null, values.envoye ?? null]
);

const memberName = (team, id) => (team.find(member => member.id === id) || {}).nom || 'Aucun';

// Le journal est commun à toutes les éditions : un changement annuel nomme son édition.
function describeChanges(previous, fields, team, edition) {
  const entries = [];
  const edited = [];
  const editedAnnual = [];
  const annual = text => `${edition.nom} : ${text}`;
  for (const [key, value] of Object.entries(fields)) {
    const before = key === 'prochaine_date' ? previous.prochaine_date_iso : previous[key];
    if (String(before ?? '') === String(value ?? '')) continue;
    if (key === 'statut') {
      entries.push(['statut', annual(`${STATUTS[previous.statut].label} → ${STATUTS[value].label}`)]);
    } else if (key === 'responsable_id') {
      entries.push(['responsable', `${memberName(team, previous.responsable_id)} → ${memberName(team, value)}`]);
    } else if (FIELD_LABELS[key]) {
      (ANNUAL_FIELDS.includes(key) ? editedAnnual : edited).push(FIELD_LABELS[key]);
    }
  }
  const nextChanged = ['prochaine_action', 'prochaine_date'].some(key => key in fields && String(
    (key === 'prochaine_date' ? previous.prochaine_date_iso : previous[key]) ?? '') !== String(fields[key] ?? ''));
  if (nextChanged) {
    const action = 'prochaine_action' in fields ? fields.prochaine_action : previous.prochaine_action;
    const date = 'prochaine_date' in fields ? fields.prochaine_date : previous.prochaine_date_iso;
    const when = date ? ` (${date.split('-').reverse().join('/')})` : '';
    entries.push(['modification', annual(action ? `Prochaine action : ${action}${when}` : 'Prochaine action retirée')]);
  }
  if (editedAnnual.length) entries.push(['modification', annual(`Champs modifiés : ${editedAnnual.join(', ')}`)]);
  if (edited.length) entries.push(['modification', `Champs modifiés : ${edited.join(', ')}`]);
  return entries;
}

const euro = value => (value === null || value === undefined ? null : Number(value).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' }));

function presentFiche(row, edition) {
  const participe = row.participation_id !== null;
  const statut = participe ? STATUTS[row.statut] : HORS_EDITION;
  return {
    ...row,
    participe,
    statutLabel: statut.label,
    statutBadge: statut.badge,
    montantFmt: euro(row.montant),
    prochaineDateFmt: row.prochaine_date_iso ? row.prochaine_date_iso.split('-').reverse().join('/') : null,
    // Une échéance dépassée n'a de sens que pour l'édition en préparation
    enRetard: edition.courante && row.en_retard === true,
    enLigne: row.sponsor_actif === true,
    surSite: row.sponsor_id !== null,
  };
}

const conflictMessage = row => `Fiche modifiée entre-temps${row.modifie_par ? ` par ${row.modifie_par}` : ''}. Recharger la page avant de modifier.`;

router.get('/', isAdmin, async (req, res, next) => {
  try {
    await syncPublicSponsors();
    const edition = editions.selected(req);
    const [fiches, team] = await Promise.all([
      db.query(`
        SELECT x.*, a.auteur_nom AS derniere_par, a.created_at AS derniere_date
          FROM (${selectFiche('$1')}) x
          LEFT JOIN LATERAL (
            SELECT auteur_nom, created_at FROM sponsor_activites WHERE fiche_id = x.id ORDER BY id DESC LIMIT 1
          ) a ON true
         ORDER BY (x.participation_id IS NULL), x.prochaine_date ASC NULLS LAST, x.nom ASC`, [edition.id]),
      teamMembers(),
    ]);
    const participants = fiches.rows.filter(row => row.participation_id !== null);
    const total = statuts => participants.filter(row => statuts.includes(row.statut)).reduce((sum, row) => sum + Number(row.montant || 0), 0);
    res.render('sponsor-suivi.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Sponsors',
      participantsCount: participants.length,
      editionCouranteNom: editions.current().nom,
      payeFmt: euro(total(['paye'])),
      accordFmt: euro(total(['accord'])),
      fiches: fiches.rows.map(row => ({
        ...presentFiche(row, edition),
        filtreStatut: row.participation_id === null ? 'hors' : row.statut,
        mine: row.responsable_id === req.user.id,
        derniereFmt: row.derniere_date ? dateTimeFmt.format(row.derniere_date) : null,
        recherche: [row.nom, row.contact_nom, row.contact_email].filter(Boolean).join(' ').toLowerCase(),
      })),
      statuts: Object.entries(STATUTS).map(([value, s]) => ({ value, label: s.label })),
      team,
    });
  } catch (err) { next(err); }
});

router.post('/', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    const team = await teamMembers();
    const fields = parseFields({ nom: '', ...req.body }, team);
    const existing = await client.query('SELECT id FROM sponsor_fiches WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1))', [fields.nom]);
    if (existing.rows.length) {
      return res.status(409).json({ error: 'Une fiche existe déjà pour ce nom.', id: existing.rows[0].id });
    }
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO sponsor_fiches (nom, responsable_id, contact_nom, contact_email, contact_telephone, site_web, modifie_par)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [fields.nom, fields.responsable_id ?? null, fields.contact_nom ?? null,
        fields.contact_email ?? null, fields.contact_telephone ?? null, fields.site_web ?? null, displayName(req.user)]
    );
    // Une nouvelle fiche entre dans l'édition courante, même consultée depuis une archive
    const edition = editions.current();
    if (edition.id) {
      await client.query(
        `INSERT INTO sponsor_editions (fiche_id, edition_id, statut) VALUES ($1, $2, COALESCE($3, 'a_contacter'))`,
        [rows[0].id, edition.id, fields.statut || null]
      );
    }
    await addActivity(client, rows[0].id, req.user, 'creation');
    await client.query('COMMIT');
    audit(req, 'sponsor_fiche_create', `Fiche ${rows[0].id} « ${fields.nom} »`);
    res.json({ ok: true, id: rows[0].id });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'Une fiche existe déjà pour ce nom.' });
    if (err.code) console.error('❌ Création fiche sponsor:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Création impossible.' : err.message });
  } finally {
    client.release();
  }
});

router.get('/:id(\\d+)', isAdmin, async (req, res, next) => {
  try {
    const edition = editions.selected(req);
    const [fiche, activities, team, history] = await Promise.all([
      db.query(`${selectFiche('$2')} WHERE f.id = $1`, [req.params.id, edition.id]),
      db.query('SELECT * FROM sponsor_activites WHERE fiche_id = $1 ORDER BY id DESC LIMIT 300', [req.params.id]),
      teamMembers(),
      db.query(
        `SELECT se.statut, se.montant, se.contreparties, e.id AS edition_id, e.nom, e.annee
           FROM sponsor_editions se JOIN editions e ON e.id = se.edition_id
          WHERE se.fiche_id = $1 ORDER BY e.annee DESC, e.id DESC`,
        [req.params.id]
      ),
    ]);
    if (!fiche.rows.length) return next();
    const row = fiche.rows[0];
    const presented = presentFiche(row, edition);
    res.render('sponsor-fiche.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: row.nom,
      fiche: presented,
      archive: !edition.courante,
      canAddToEdition: edition.courante && !!edition.id && !presented.participe,
      historique: history.rows.map(h => ({
        ...h,
        statutLabel: STATUTS[h.statut].label,
        statutBadge: STATUTS[h.statut].badge,
        montantFmt: euro(h.montant),
        isSelected: h.edition_id === edition.id,
      })),
      isMine: row.responsable_id === req.user.id,
      sinceDefaut: `Partenaire depuis ${editions.current().annee}`,
      lastActivityId: activities.rows.length ? activities.rows[0].id : 0,
      statuts: Object.entries(STATUTS).map(([value, s]) => ({ value, label: s.label, selected: value === row.statut })),
      team: team.map(member => ({ ...member, selected: member.id === row.responsable_id })),
      manualTypes: MANUAL_TYPES.map(value => ({ value, label: TYPE_LABELS[value] })),
      activities: activities.rows.map(a => ({
        ...a,
        typeLabel: TYPE_LABELS[a.type],
        dateFmt: dateTimeFmt.format(a.created_at),
        isEmail: a.type === 'email_panel',
        echec: a.type === 'email_panel' && a.email_envoye === false,
      })),
    });
  } catch (err) { next(err); }
});

// Interrogé par la fiche ouverte pour signaler le travail d'une autre personne.
router.get('/:id(\\d+)/etat', isAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT f.version, a.id AS activite_id, a.auteur_nom
         FROM sponsor_fiches f
         LEFT JOIN LATERAL (SELECT id, auteur_nom FROM sponsor_activites WHERE fiche_id = f.id ORDER BY id DESC LIMIT 1) a ON true
        WHERE f.id = $1`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Fiche introuvable.' });
    res.json({ version: rows[0].version, activityId: rows[0].activite_id || 0, by: rows[0].auteur_nom });
  } catch (err) {
    res.status(500).json({ error: 'État indisponible.' });
  }
});

router.post('/:id(\\d+)', isAdmin, async (req, res) => {
  const client = await db.connect();
  try {
    const team = await teamMembers();
    const fields = parseFields(req.body || {}, team);
    const version = Number(req.body?.version);
    const edition = editions.selected(req);
    const annualKeys = Object.keys(fields).filter(key => ANNUAL_FIELDS.includes(key));
    const ficheKeys = Object.keys(fields).filter(key => !ANNUAL_FIELDS.includes(key));
    if (annualKeys.length && !edition.courante) return res.status(409).json({ error: ARCHIVE_MESSAGE });
    // Une page ouverte avant un changement d'édition écrirait sinon dans une autre édition
    if (annualKeys.length && Number(req.body?.edition_id) !== edition.id) {
      return res.status(409).json({ error: 'L\'édition consultée a changé. Recharger la page avant de modifier.' });
    }

    await client.query('BEGIN');
    const current = await client.query(`${selectFiche('$2')} WHERE f.id = $1 FOR UPDATE OF f`, [req.params.id, edition.id]);
    if (!current.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Fiche introuvable.' });
    }
    const previous = current.rows[0];
    if (previous.version !== version) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: conflictMessage(previous) });
    }
    if (annualKeys.length && previous.participation_id === null) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Ce sponsor ne figure pas dans cette édition.' });
    }

    const changes = describeChanges(previous, fields, team, edition);
    if (changes.length) {
      const assignments = ficheKeys.map((key, i) => `${key} = $${i + 3}`);
      await client.query(
        `UPDATE sponsor_fiches
            SET ${[...assignments, 'version = version + 1', 'updated_at = now()', 'modifie_par = $2'].join(', ')}
          WHERE id = $1`,
        [req.params.id, displayName(req.user), ...ficheKeys.map(key => fields[key])]
      );
      if (annualKeys.length) {
        const annualAssignments = annualKeys.map((key, i) => `${key} = $${i + 2}`);
        await client.query(
          `UPDATE sponsor_editions SET ${annualAssignments.join(', ')}, updated_at = now() WHERE id = $1`,
          [previous.participation_id, ...annualKeys.map(key => fields[key])]
        );
      }
      for (const [type, detail] of changes) await addActivity(client, req.params.id, req.user, type, { detail });
      if (previous.sponsor_id && ('nom' in fields || 'site_web' in fields)) {
        await client.query(
          'UPDATE sponsors SET name = $2, website_url = $3 WHERE id = $1',
          [previous.sponsor_id, fields.nom ?? previous.nom, 'site_web' in fields ? fields.site_web : previous.site_web]
        );
      }
    }
    await client.query('COMMIT');
    if (changes.length) audit(req, 'sponsor_fiche_update', `Fiche ${req.params.id} « ${previous.nom} »`);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') return res.status(409).json({ error: 'Une fiche existe déjà pour ce nom.' });
    if (err.code) console.error('❌ Modification fiche sponsor:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  } finally {
    client.release();
  }
});

router.post('/:id(\\d+)/activites', isAdmin, async (req, res) => {
  const type = req.body?.type;
  const detail = optionalText(req.body?.detail, 5000);
  if (!MANUAL_TYPES.includes(type)) return res.status(400).json({ error: 'Type invalide.' });
  if (!detail) return res.status(400).json({ error: 'Texte obligatoire.' });
  try {
    const exists = await db.query('SELECT 1 FROM sponsor_fiches WHERE id = $1', [req.params.id]);
    if (!exists.rows.length) return res.status(404).json({ error: 'Fiche introuvable.' });
    await addActivity(db, req.params.id, req.user, type, { detail });
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Journal sponsor:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

// Évite le double contact : un autre responsable, ou un email récent d'une autre personne.
async function contactWarning(fiche, user) {
  const reasons = [];
  if (fiche.responsable_id && fiche.responsable_id !== user.id) {
    reasons.push(`Responsable de la fiche : ${fiche.responsable_nom}.`);
  }
  const { rows } = await db.query(
    `SELECT auteur_nom, created_at FROM sponsor_activites
      WHERE fiche_id = $1 AND type IN ('email_panel', 'email_externe') AND (email_envoye IS NOT FALSE)
        AND auteur_id IS DISTINCT FROM $2 AND created_at > now() - make_interval(days => $3)
      ORDER BY id DESC LIMIT 1`,
    [fiche.id, user.id, RECENT_EMAIL_DAYS]
  );
  if (rows.length) reasons.push(`Dernier email envoyé par ${rows[0].auteur_nom} le ${dateTimeFmt.format(rows[0].created_at)}.`);
  return reasons.join(' ');
}

router.post('/:id(\\d+)/email', isAdmin, async (req, res) => {
  const to = String(req.body?.to || '').trim().slice(0, 254);
  const sujet = String(req.body?.sujet || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const corps = String(req.body?.corps || '').trim().slice(0, 20000);
  if (!EMAIL_RE.test(to)) return res.status(400).json({ error: 'Email du destinataire invalide.' });
  if (!sujet) return res.status(400).json({ error: 'Objet obligatoire.' });
  if (!corps) return res.status(400).json({ error: 'Message obligatoire.' });

  try {
    const edition = editions.current();
    const found = await db.query(`${selectFiche('$2')} WHERE f.id = $1`, [req.params.id, edition.id]);
    if (!found.rows.length) return res.status(404).json({ error: 'Fiche introuvable.' });
    const fiche = found.rows[0];

    if (req.body.confirme !== true) {
      const warning = await contactWarning(fiche, req.user);
      if (warning) return res.json({ needsConfirm: true, warning });
    }

    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222;">${esc(corps).replace(/\n/g, '<br>')}</div>`;
    // Le message part de la boîte partagée : la réponse y arrive et la copie reste dans Envoyés
    const principal = await mailAccounts.resolve(0).catch(() => null);
    const box = principal && principal.box.isConfigured() ? principal.box : null;
    const expediteur = box ? { email: box.address(), name: principal.nom } : null;
    let envoye = true;
    try {
      await sendEmail(to, sujet, corps, null, html, {
        sender: expediteur || undefined,
        replyTo: expediteur || (req.user.email ? { email: req.user.email, name: displayName(req.user) } : undefined),
      });
    } catch {
      envoye = false;
    }
    if (envoye && box) {
      box.appendSent({
        from: { name: expediteur.name, address: expediteur.email },
        to: [to],
        subject: sujet,
        text: corps,
        html,
        headers: { 'X-GF-Auteur': displayName(req.user) },
      }).catch(err => console.error('❌ Copie dans Envoyés (sponsor):', err.message));
    }

    await addActivity(db, fiche.id, req.user, 'email_panel', { detail: corps, dest: to, sujet, envoye });
    audit(req, 'sponsor_email', `Fiche ${fiche.id} « ${fiche.nom} », ${to}, ${envoye ? 'envoyé' : 'échec'}`);
    if (!envoye) return res.status(502).json({ error: 'Email non envoyé. L\'échec figure dans le journal.' });

    // Le premier contact fait avancer le suivi de l'édition courante, quelle que soit l'édition consultée
    if (fiche.participation_id !== null && fiche.statut === 'a_contacter') {
      const moved = await db.query(
        `UPDATE sponsor_editions SET statut = 'contacte', updated_at = now() WHERE id = $1 AND statut = 'a_contacter'`,
        [fiche.participation_id]
      );
      if (moved.rowCount) {
        await db.query(
          'UPDATE sponsor_fiches SET version = version + 1, updated_at = now(), modifie_par = $2 WHERE id = $1',
          [fiche.id, displayName(req.user)]
        );
        await addActivity(db, fiche.id, req.user, 'statut', { detail: `${edition.nom} : ${STATUTS.a_contacter.label} → ${STATUTS.contacte.label}` });
      }
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Email sponsor:', err.message);
    res.status(500).json({ error: 'Envoi impossible.' });
  }
});

router.get('/ordre', isAdmin, async (req, res, next) => {
  try {
    await syncPublicSponsors();
    const { rows } = await db.query(
      `SELECT s.id, s.name, s.logo_path, s.active, f.id AS fiche_id
         FROM sponsors s LEFT JOIN sponsor_fiches f ON f.sponsor_id = s.id
        ORDER BY s.sort_order ASC, s.id ASC`
    );
    res.render('sponsor-ordre.hbs', { hideNav: true, noIndex: true, pageTitle: 'Ordre des sponsors', sponsors: rows });
  } catch (err) { next(err); }
});

router.post('/ordre', isAdmin, async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  if (!ids.length || !ids.every(Number.isInteger)) return res.status(400).json({ error: 'Ordre invalide.' });
  try {
    await db.query(
      `UPDATE sponsors s SET sort_order = o.position
         FROM unnest($1::int[]) WITH ORDINALITY AS o(id, position) WHERE s.id = o.id`,
      [ids]
    );
    audit(req, 'sponsor_order', 'Ordre des sponsors modifié');
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Ordre sponsors:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

// Verrouille la fiche et refuse une version périmée, comme pour toute modification de fiche.
async function withLockedFiche(req, res, onLocked, action = 'sponsor_site') {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(`${selectFiche('$2')} WHERE f.id = $1 FOR UPDATE OF f`, [req.params.id, editions.selected(req).id]);
    if (!current.rows.length) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Fiche introuvable.' });
      return false;
    }
    if (current.rows[0].version !== Number(req.body?.version)) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: conflictMessage(current.rows[0]) });
      return false;
    }
    const detail = await onLocked(client, current.rows[0]);
    await client.query(
      'UPDATE sponsor_fiches SET version = version + 1, updated_at = now(), modifie_par = $2 WHERE id = $1',
      [req.params.id, displayName(req.user)]
    );
    await addActivity(client, req.params.id, req.user, 'modification', { detail });
    await client.query('COMMIT');
    audit(req, action, `Fiche ${req.params.id} « ${current.rows[0].nom} » : ${detail}`);
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Une fiche sans suivi pour l'édition courante y entre « À contacter ».
router.post('/:id(\\d+)/edition', isAdmin, currentEditionOnly, async (req, res) => {
  const edition = editions.current();
  try {
    if (!edition.id) throw new Error('Aucune édition courante.');
    const done = await withLockedFiche(req, res, async (client, fiche) => {
      const added = await client.query(
        `INSERT INTO sponsor_editions (fiche_id, edition_id) VALUES ($1, $2) ON CONFLICT (fiche_id, edition_id) DO NOTHING`,
        [fiche.id, edition.id]
      );
      if (!added.rowCount) throw new Error('Ce sponsor figure déjà dans cette édition.');
      return `Ajouté à l'édition ${edition.nom}`;
    }, 'sponsor_edition_add');
    if (done) res.json({ ok: true });
  } catch (err) {
    if (err.code) console.error('❌ Ajout sponsor à l\'édition:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  }
});

router.post('/:id(\\d+)/site', isAdmin, logos.uploadLogo, async (req, res) => {
  const since = optionalText(req.body?.since, 150);
  const description = String(req.body?.description || '').trim().slice(0, 2000);
  let previousLogo = null;
  try {
    if (!since) throw new Error('Texte « Partenaire depuis » obligatoire.');
    if (req.file) await logos.assertImage(req.file);

    const done = await withLockedFiche(req, res, async (client, fiche) => {
      if (!fiche.sponsor_id) {
        if (!req.file) throw new Error('Logo obligatoire.');
        const { rows } = await client.query(
          `INSERT INTO sponsors (name, logo_path, since, description, website_url, sort_order)
           VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM sponsors)) RETURNING id`,
          [fiche.nom, logos.publicPath(req.file), since, description, fiche.site_web]
        );
        await client.query('UPDATE sponsor_fiches SET sponsor_id = $2 WHERE id = $1', [fiche.id, rows[0].id]);
        return 'Publié sur le site';
      }
      previousLogo = req.file ? fiche.site_logo : null;
      await client.query(
        'UPDATE sponsors SET since = $2, description = $3, logo_path = COALESCE($4, logo_path) WHERE id = $1',
        [fiche.sponsor_id, since, description, req.file ? logos.publicPath(req.file) : null]
      );
      return req.file ? 'Affichage sur le site modifié, nouveau logo' : 'Affichage sur le site modifié';
    });
    if (!done) return logos.removeUploaded(req.file);
    logos.removeByPublicPath(previousLogo);
    res.json({ ok: true });
  } catch (err) {
    logos.removeUploaded(req.file);
    if (err.code) console.error('❌ Affichage sponsor:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  }
});

router.post('/:id(\\d+)/site/visibilite', isAdmin, async (req, res) => {
  try {
    const done = await withLockedFiche(req, res, async (client, fiche) => {
      if (!fiche.sponsor_id) throw new Error('Ce sponsor n\'est pas sur le site.');
      await client.query('UPDATE sponsors SET active = NOT active WHERE id = $1', [fiche.sponsor_id]);
      return fiche.sponsor_actif ? 'Masqué sur le site' : 'Affiché sur le site';
    });
    if (done) res.json({ ok: true });
  } catch (err) {
    if (err.code) console.error('❌ Visibilité sponsor:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  }
});

router.post('/:id(\\d+)/site/retirer', isAdmin, async (req, res) => {
  let removedLogo = null;
  try {
    const done = await withLockedFiche(req, res, async (client, fiche) => {
      if (!fiche.sponsor_id) throw new Error('Ce sponsor n\'est pas sur le site.');
      removedLogo = fiche.site_logo;
      await client.query('DELETE FROM sponsors WHERE id = $1', [fiche.sponsor_id]);
      return 'Retiré du site';
    });
    if (!done) return;
    logos.removeByPublicPath(removedLogo);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) console.error('❌ Retrait sponsor:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Suppression impossible.' : err.message });
  }
});

// Une fiche reliée à un sponsor affiché serait recréée à la synchronisation suivante.
router.post('/:id(\\d+)/delete', isAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      'DELETE FROM sponsor_fiches WHERE id = $1 AND sponsor_id IS NULL RETURNING nom', [req.params.id]
    );
    if (!rows.length) return res.status(400).json({ error: 'Fiche introuvable, ou sponsor encore sur le site.' });
    audit(req, 'sponsor_fiche_delete', `Fiche ${req.params.id} « ${rows[0].nom} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Suppression fiche sponsor:', err.message);
    res.status(500).json({ error: 'Suppression impossible.' });
  }
});

module.exports = router;
