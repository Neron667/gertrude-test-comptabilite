// Demandes de paiement : la trésorerie réclame un montant à une ou plusieurs personnes.
const express   = require('express');
const errorLog = require('../utils/errorLog');
const { sendCsv } = require('../utils/csvSafe');
const router    = express.Router();
const db        = require('../app');
const isFinance = require('../middlewares/isFinance');
const recentAuth = require('../middlewares/recentAuth');
const auditLog  = require('../utils/auditLog');
const editions  = require('../utils/editions');
const settings  = require('../config/settings');
const sendEmail = require('../utils/sendEmail');
const { normalizeIban, isValidIban, formatIban, maskIban } = require('../utils/iban');
const { emailLayout, infoBox, paragraph, button, esc } = require('../utils/emailLayout');

const TZ = 'Europe/Brussels';
const EMAIL_RE = /[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/;
const MAX_RECIPIENTS = 200;
const DEFAULT_BENEFICIARY = 'Gertrude Festival ASBL';
const STATUTS = {
  a_payer:      { label: 'À payer',      badge: 'badge-pending' },
  declare_paye: { label: 'Paiement déclaré', badge: 'badge-pending' },
  recu:         { label: 'Reçu',         badge: 'badge-success' },
  annule:       { label: 'Annulé',       badge: 'badge-neutral' },
};

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const displayName = user => user.displayName || user.username;
const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const numero = id => `P-${String(id).padStart(4, '0')}`;
const communication = id => `Paiement ${numero(id)}`;
const euro = value => Number(value).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });
const frDate = iso => (iso ? iso.split('-').reverse().join('/') : '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseAmount(raw) {
  const value = String(raw == null ? '' : raw).trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  return amount > 0 && amount < 1000000 ? amount.toFixed(2) : null;
}

const SELECT = `
  SELECT p.*, to_char(p.echeance, 'YYYY-MM-DD') AS echeance_iso, to_char(p.recu_le, 'YYYY-MM-DD') AS recu_iso,
         p.echeance < (now() AT TIME ZONE '${TZ}')::date AND p.statut IN ('a_payer', 'declare_paye') AS en_retard,
         to_char(p.created_at AT TIME ZONE '${TZ}', 'DD/MM/YYYY') AS cree_fmt
    FROM demandes_paiement p`;

function present(row) {
  const statut = STATUTS[row.statut];
  return {
    ...row,
    numero: numero(row.id),
    communication: communication(row.id),
    statutLabel: statut.label,
    statutBadge: statut.badge,
    montantFmt: euro(row.montant),
    echeanceFmt: frDate(row.echeance_iso),
    recuFmt: frDate(row.recu_iso),
    ibanFmt: formatIban(row.iban),
    ibanAutre: row.iban_autre === true,
    ouverte: row.statut === 'a_payer' || row.statut === 'declare_paye',
    aPayer: row.statut === 'a_payer',
    declare: row.statut === 'declare_paye',
    recu: row.statut === 'recu',
    close: row.statut === 'recu' || row.statut === 'annule',
    emailEchec: row.email_envoye === false,
  };
}

async function teamMembers() {
  const { rows } = await db.query(
    `SELECT id, email, COALESCE(NULLIF(full_name, ''), username) AS nom
       FROM users WHERE role IN ('admin', 'tresorier', 'scanner', 'tester') ORDER BY nom`
  );
  return rows;
}

const hasOtherFinanceMember = async userId => (await db.query(
  `SELECT 1 FROM users WHERE role IN ('admin', 'tresorier') AND id <> $1 LIMIT 1`, [userId]
)).rows.length > 0;

// Une ligne par personne : « Prénom Nom, adresse@exemple.be » ou l'adresse seule.
function parseExternalRecipients(raw) {
  const out = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = EMAIL_RE.exec(trimmed);
    if (!match) throw new Error(`Adresse introuvable : ${trimmed.slice(0, 60)}`);
    const name = trimmed.replace(match[0], '').replace(/[<>,;]/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ email: match[0].toLowerCase(), nom: name.slice(0, 200) || match[0].toLowerCase() });
  }
  return out;
}

async function resolveRecipients(body) {
  const team = await teamMembers();
  const selected = (Array.isArray(body.membres) ? body.membres : []).map(Number);
  const chosen = team.filter(member => selected.includes(member.id))
    .map(member => ({ id: member.id, email: member.email.toLowerCase(), nom: member.nom }));
  const unique = new Map(chosen.map(item => [item.email, item]));
  for (const item of parseExternalRecipients(body.externes)) {
    if (!unique.has(item.email)) unique.set(item.email, item);
  }
  const recipients = [...unique.values()];
  if (!recipients.length) throw new Error('Choisir au moins un destinataire.');
  if (recipients.length > MAX_RECIPIENTS) throw new Error(`${MAX_RECIPIENTS} destinataires maximum.`);

  // Une adresse saisie à la main peut appartenir à un compte : sa cloche doit le signaler.
  const external = recipients.filter(item => !item.id).map(item => item.email);
  if (external.length) {
    const { rows } = await db.query('SELECT id, LOWER(email) AS email FROM users WHERE LOWER(email) = ANY($1)', [external]);
    for (const row of rows) unique.get(row.email).id = row.id;
  }
  return recipients;
}

async function hasPanelAccess(userId) {
  if (!userId) return false;
  const { rows } = await db.query(`SELECT 1 FROM users WHERE id = $1 AND role IN ('admin', 'tresorier')`, [userId]);
  return rows.length > 0;
}

async function sendRequestEmail(row, isReminder) {
  const canDeclare = await hasPanelAccess(row.destinataire_id);
  const html = emailLayout({
    title: `Demande de paiement ${numero(row.id)}`,
    badge: isReminder ? 'RELANCE' : 'PAIEMENT',
    badgeIcon: '',
    greeting: `Bonjour ${esc(row.destinataire_nom)},`,
    bodyHtml:
      paragraph(`${esc(row.demandeur_nom)} ${isReminder ? 'rappelle' : 'demande'} le paiement de <strong>${esc(euro(row.montant))}</strong> pour « ${esc(row.objet)} ».`)
      + infoBox(
        `Bénéficiaire : <strong>${esc(row.beneficiaire)}</strong><br>IBAN : <strong>${esc(formatIban(row.iban))}</strong><br>`
        + `Montant : <strong>${esc(euro(row.montant))}</strong><br>Communication : <strong>${esc(communication(row.id))}</strong>`
        + (row.echeance_iso ? `<br>À payer avant le : <strong>${esc(frDate(row.echeance_iso))}</strong>` : '')
      )
      + (row.note ? paragraph(esc(row.note).replace(/\n/g, '<br>')) : '')
      + (canDeclare ? button(esc(`${baseUrl()}/admin/depenses/paiements`), 'Déclarer le paiement') : ''),
  });
  const body = `${row.objet}\nMontant : ${euro(row.montant)}\nBénéficiaire : ${row.beneficiaire}\nIBAN : ${formatIban(row.iban)}\nCommunication : ${communication(row.id)}`;
  try {
    await sendEmail(row.destinataire_email, `${isReminder ? 'Relance : ' : ''}Demande de paiement : ${row.objet}`, body, null, html);
    await db.query('UPDATE demandes_paiement SET email_envoye = true WHERE id = $1', [row.id]);
    return true;
  } catch {
    await db.query('UPDATE demandes_paiement SET email_envoye = false WHERE id = $1', [row.id]);
    return false;
  }
}

router.get('/', isFinance, async (req, res, next) => {
  try {
    const edition = editions.selected(req);
    const [all, mine, team, savedIban, savedBeneficiary, canSelfConfirm] = await Promise.all([
      db.query(`${SELECT} WHERE p.edition_id = $1 ORDER BY (p.statut IN ('a_payer', 'declare_paye')) DESC, p.echeance ASC NULLS LAST, p.id DESC`, [edition.id]),
      db.query(`${SELECT} WHERE p.destinataire_id = $1 AND p.statut IN ('a_payer', 'declare_paye') ORDER BY p.id DESC`, [req.user.id]),
      teamMembers(),
      settings.get('asbl_iban'),
      settings.get('asbl_beneficiaire'),
      hasOtherFinanceMember(req.user.id).then(other => !other),
    ]);
    const sum = statuts => all.rows.filter(r => statuts.includes(r.statut)).reduce((total, r) => total + Number(r.montant), 0);
    res.render('paiements.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Demandes de paiement',
      demandes: all.rows.map(row => ({
        ...present(row),
        canConfirm: row.destinataire_id !== req.user.id || canSelfConfirm,
        hasMenu: row.statut === 'a_payer' || row.destinataire_id !== req.user.id || canSelfConfirm,
        recherche: [numero(row.id), row.objet, row.destinataire_nom, row.destinataire_email, row.reference].filter(Boolean).join(' ').toLowerCase(),
      })),
      aMoi: mine.rows.map(present),
      team,
      today: today(),
      aRecevoirFmt: euro(sum(['a_payer', 'declare_paye'])),
      aRecevoirCount: all.rows.filter(r => ['a_payer', 'declare_paye'].includes(r.statut)).length,
      recuFmt: euro(sum(['recu'])),
      beneficiaire: savedBeneficiary || DEFAULT_BENEFICIARY,
      iban: formatIban(savedIban),
      asblIban: normalizeIban(savedIban),
    });
  } catch (err) { next(err); }
});

router.post('/', isFinance, async (req, res) => {
  const body = req.body || {};
  const client = await db.connect();
  try {
    const objet = text(body.objet, 200);
    const montant = parseAmount(body.montant);
    const note = text(body.note, 2000) || null;
    const echeance = text(body.echeance, 10) || null;
    const beneficiaire = text(body.beneficiaire, 200);
    const iban = normalizeIban(body.iban);
    if (!objet) throw new Error('Objet obligatoire.');
    if (!montant) throw new Error('Montant invalide.');
    if (echeance && !isRealDate(echeance)) throw new Error('Échéance invalide.');
    if (!beneficiaire) throw new Error('Bénéficiaire obligatoire.');
    if (!isValidIban(iban)) throw new Error('IBAN invalide.');
    const recipients = await resolveRecipients(body);

    // Un autre IBAN ne vaut que pour cette demande : celui de l'ASBL se règle dans les paramètres du panel
    const [asblIban, asblBeneficiary] = await Promise.all([settings.get('asbl_iban'), settings.get('asbl_beneficiaire')]);
    const ibanAutre = iban !== normalizeIban(asblIban);
    const beneficiaireAutre = beneficiaire !== (asblBeneficiary || DEFAULT_BENEFICIARY);
    if (ibanAutre && !recentAuth.isRecent(req)) return recentAuth(req, res, () => {});

    await client.query('BEGIN');
    const created = [];
    for (const recipient of recipients) {
      const { rows } = await client.query(
        `INSERT INTO demandes_paiement (edition_id, objet, note, montant, echeance, beneficiaire, iban, iban_autre, destinataire_id, destinataire_nom, destinataire_email, demandeur_id, demandeur_nom)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *, to_char(echeance, 'YYYY-MM-DD') AS echeance_iso`,
        [editions.current().id, objet, note, montant, echeance, beneficiaire, iban, ibanAutre, recipient.id || null, recipient.nom, recipient.email, req.user.id, displayName(req.user)]
      );
      created.push(rows[0]);
    }
    await client.query('COMMIT');

    audit(req, 'paiement_demande', [
      `« ${objet} », ${euro(montant)}, ${created.length} destinataires`,
      `IBAN ${maskIban(iban)}${ibanAutre ? ' (IBAN différent de celui de l\'ASBL)' : ''}`,
      `bénéficiaire ${beneficiaire}${beneficiaireAutre ? ' (différent de celui de l\'ASBL)' : ''}`,
    ].join(', '));
    // En arrière-plan : la réponse n'attend pas l'envoi vers une longue liste.
    (async () => { for (const row of created) await sendRequestEmail(row, false); })().catch(() => {});
    res.json({ ok: true, count: created.length });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code) console.error('❌ Demande de paiement:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  } finally {
    client.release();
  }
});

router.get('/export', isFinance, async (req, res) => {
  const edition = editions.selected(req);
  try {
    const { rows } = await db.query(`${SELECT} WHERE p.edition_id = $1 ORDER BY p.id`, [edition.id]);
    const fields = [
        { label: 'Numéro', value: 'numero' }, { label: 'Créée le', value: 'cree' }, { label: 'Objet', value: 'objet' }, { label: 'Destinataire', value: 'destinataire' },
        { label: 'Email', value: 'email' }, { label: 'Montant (€)', value: 'montant' }, { label: 'Échéance', value: 'echeance' }, { label: 'Statut', value: 'statut' },
        { label: 'Reçu le', value: 'recu' }, { label: 'Référence', value: 'reference' }, { label: 'Confirmé par', value: 'traite' },
    ];
    const lines = rows.map(row => ({
      numero: numero(row.id), cree: row.cree_fmt, objet: row.objet, destinataire: row.destinataire_nom, email: row.destinataire_email,
      montant: String(row.montant).replace('.', ','), echeance: frDate(row.echeance_iso), statut: STATUTS[row.statut].label,
      recu: frDate(row.recu_iso), reference: row.reference || '', traite: row.traite_par_nom || '',
    }));
    audit(req, 'export', `Export des demandes de paiement « ${edition.nom} » (${rows.length} lignes)`);
    sendCsv(res, `gertrude_paiements_${edition.annee}.csv`, fields, lines);
  } catch (err) {
    console.error('❌ Export paiements:', err.message);
    errorLog.record('internal', `Export paiements — ${err.message || err}`, req.originalUrl);
    res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

router.post('/:id(\\d+)/paye', isFinance, async (req, res) => {
  try {
    const { rowCount } = await db.query(
      `UPDATE demandes_paiement SET statut = 'declare_paye', declare_at = now(), updated_at = now()
        WHERE id = $1 AND destinataire_id = $2 AND statut = 'a_payer'`,
      [req.params.id, req.user.id]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette demande ne peut plus être déclarée payée.' });
    audit(req, 'paiement_declare', numero(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Déclaration paiement:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

// « Reçu » reste une vérification : la personne concernée ne confirme pas son propre paiement.
router.post('/:id(\\d+)/recu', isFinance, async (req, res) => {
  const date = text(req.body?.date, 10);
  const reference = text(req.body?.reference, 200) || null;
  if (!isRealDate(date) || date > today()) return res.status(400).json({ error: 'Date de réception invalide.' });
  try {
    const found = await db.query('SELECT destinataire_id FROM demandes_paiement WHERE id = $1', [req.params.id]);
    if (!found.rows.length) return res.status(404).json({ error: 'Demande introuvable.' });
    if (found.rows[0].destinataire_id === req.user.id && await hasOtherFinanceMember(req.user.id)) {
      return res.status(403).json({ error: 'La confirmation de son propre paiement revient à une autre personne.' });
    }
    const { rowCount } = await db.query(
      `UPDATE demandes_paiement SET statut = 'recu', recu_le = $2, reference = $3, traite_par_id = $4, traite_par_nom = $5, updated_at = now()
        WHERE id = $1 AND statut IN ('a_payer', 'declare_paye')`,
      [req.params.id, date, reference, req.user.id, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette demande a déjà été traitée. Recharger la page.' });
    audit(req, 'paiement_recu', `${numero(req.params.id)}, ${frDate(date)}, référence ${reference || 'aucune'}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Réception paiement:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/:id(\\d+)/relancer', isFinance, async (req, res) => {
  try {
    const { rows } = await db.query(`${SELECT} WHERE p.id = $1 AND p.statut = 'a_payer'`, [req.params.id]);
    if (!rows.length) return res.status(409).json({ error: 'Cette demande n\'est plus à payer.' });
    const sent = await sendRequestEmail(rows[0], true);
    await db.query('UPDATE demandes_paiement SET relance_at = now() WHERE id = $1', [req.params.id]);
    audit(req, 'paiement_relance', `${numero(req.params.id)}, ${rows[0].destinataire_email}, ${sent ? 'envoyée' : 'échec'}`);
    if (!sent) return res.status(502).json({ error: 'L\'email n\'a pas pu partir.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Relance paiement:', err.message);
    res.status(500).json({ error: 'Relance impossible.' });
  }
});

router.post('/:id(\\d+)/annuler', isFinance, async (req, res) => {
  try {
    const found = await db.query('SELECT destinataire_id FROM demandes_paiement WHERE id = $1', [req.params.id]);
    if (!found.rows.length) return res.status(404).json({ error: 'Demande introuvable.' });
    if (found.rows[0].destinataire_id === req.user.id && await hasOtherFinanceMember(req.user.id)) {
      return res.status(403).json({ error: 'Cette action revient à une autre personne.' });
    }
    const { rowCount } = await db.query(
      `UPDATE demandes_paiement SET statut = 'annule', traite_par_id = $2, traite_par_nom = $3, updated_at = now()
        WHERE id = $1 AND statut IN ('a_payer', 'declare_paye')`,
      [req.params.id, req.user.id, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette demande a déjà été traitée.' });
    audit(req, 'paiement_annule', numero(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Annulation paiement:', err.message);
    res.status(500).json({ error: 'Annulation impossible.' });
  }
});

router.post('/:id(\\d+)/rouvrir', isFinance, async (req, res) => {
  try {
    const found = await db.query('SELECT destinataire_id, statut, recu_le, reference FROM demandes_paiement WHERE id = $1', [req.params.id]);
    if (!found.rows.length) return res.status(404).json({ error: 'Demande introuvable.' });
    if (found.rows[0].destinataire_id === req.user.id && await hasOtherFinanceMember(req.user.id)) {
      return res.status(403).json({ error: 'Cette action revient à une autre personne.' });
    }
    const { rowCount } = await db.query(
      `UPDATE demandes_paiement SET statut = 'a_payer', recu_le = NULL, reference = NULL, declare_at = NULL, traite_par_id = NULL, traite_par_nom = NULL, updated_at = now()
        WHERE id = $1 AND statut IN ('recu', 'annule')`,
      [req.params.id]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette demande est déjà ouverte.' });
    audit(req, 'paiement_reouverture', `${numero(req.params.id)}, statut précédent : ${STATUTS[found.rows[0].statut].label}, référence ${found.rows[0].reference || 'aucune'}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Réouverture paiement:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

module.exports = router;
