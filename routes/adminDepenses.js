const express   = require('express');
const errorLog = require('../utils/errorLog');
const crypto    = require('crypto');
const fs        = require('fs');
const path      = require('path');
const multer    = require('multer');
const sharp     = require('sharp');
const { sendCsv } = require('../utils/csvSafe');
const router    = express.Router();
const db        = require('../app');
const isFinance = require('../middlewares/isFinance');
const auditLog  = require('../utils/auditLog');
const editions  = require('../utils/editions');
const sendEmail = require('../utils/sendEmail');
const { emailLayout, button, infoBox, paragraph, esc } = require('../utils/emailLayout');
const { normalizeIban, isValidIban, formatIban } = require('../utils/iban');

const TZ = 'Europe/Brussels';
// Hors de /files : un justificatif n'est lisible que par la route protégée.
const FILE_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'depenses');
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_TYPES = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const CATEGORIES = ['Hébergement et logiciels', 'Matériel', 'Artistes', 'Communication', 'Logistique', 'Sécurité', 'Restauration', 'Administratif', 'Autre'];
const STATUTS = {
  a_rembourser: { label: 'À rembourser', badge: 'badge-pending' },
  rembourse:    { label: 'Remboursé',    badge: 'badge-success' },
  refuse:       { label: 'Refusé',       badge: 'badge-danger' },
};
const MOYENS = { virement: 'Virement', especes: 'Espèces', autre: 'Autre' };

fs.mkdirSync(FILE_DIR, { recursive: true });
const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

function uploadJustificatif(req, res, next) {
  upload.single('justificatif')(req, res, err => {
    if (!err) return next();
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Justificatif trop lourd : 10 Mo maximum.' : 'Envoi du fichier impossible.' });
  });
}

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const displayName = user => user.displayName || user.username;
const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const numero = id => `D-${String(id).padStart(4, '0')}`;
const euro = value => Number(value).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });
const frDate = iso => (iso ? iso.split('-').reverse().join('/') : '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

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

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

function parseDepense(body) {
  const fields = {
    objet: text(body.objet, 200),
    fournisseur: text(body.fournisseur, 200),
    categorie: text(body.categorie, 60),
    montant: parseAmount(body.montant),
    date_depense: text(body.date_depense, 10),
    titulaire: text(body.titulaire, 200),
    iban: normalizeIban(text(body.iban, 50)),
    note: text(body.note, 2000) || null,
  };
  if (!fields.objet) throw new Error('Objet obligatoire.');
  if (!fields.fournisseur) throw new Error('Fournisseur obligatoire.');
  if (!CATEGORIES.includes(fields.categorie)) throw new Error('Catégorie invalide.');
  if (!fields.montant) throw new Error('Montant invalide.');
  if (!isRealDate(fields.date_depense) || fields.date_depense > today()) throw new Error('Date de la dépense invalide.');
  if (!fields.titulaire) throw new Error('Titulaire du compte obligatoire.');
  if (!isValidIban(fields.iban)) throw new Error('IBAN invalide.');
  return fields;
}

// Le contenu fait foi, pas l'extension : un fichier renommé est refusé.
async function validateFile(file) {
  const extension = path.extname(file.originalname || '').toLowerCase();
  if (!FILE_TYPES[extension]) throw new Error('Justificatif : PDF, JPG, PNG ou WebP.');
  if (extension === '.pdf') {
    if (file.buffer.subarray(0, 1024).indexOf('%PDF-') === -1) throw new Error('Ce fichier n\'est pas un PDF valide.');
    return extension;
  }
  try {
    await sharp(file.buffer).metadata();
  } catch {
    throw new Error('Cette image est invalide ou corrompue.');
  }
  return extension;
}

function storeFile(file, extension) {
  const name = `${crypto.randomBytes(16).toString('hex')}${extension}`;
  fs.writeFileSync(path.join(FILE_DIR, name), file.buffer);
  return name;
}

const removeFile = name => {
  if (name) fs.rm(path.join(FILE_DIR, path.basename(name)), { force: true }, () => {});
};

// Uniquement si la personne l'a coché : un IBAN ne se mémorise pas à son insu.
async function saveIbanIfAsked(body, fields, userId) {
  if (body.enregistrer_iban !== 'on') return false;
  await db.query('UPDATE users SET iban = $2, iban_titulaire = $3 WHERE id = $1', [userId, fields.iban, fields.titulaire]);
  return true;
}

const SELECT = `
  SELECT d.*, e.nom AS edition_nom,
         to_char(d.date_depense, 'YYYY-MM-DD') AS date_iso,
         to_char(d.rembourse_le, 'YYYY-MM-DD') AS rembourse_iso,
         to_char(d.created_at AT TIME ZONE '${TZ}', 'DD/MM/YYYY HH24:MI') AS cree_fmt,
         to_char(d.traite_at AT TIME ZONE '${TZ}', 'DD/MM/YYYY HH24:MI') AS traite_fmt
    FROM depenses d LEFT JOIN editions e ON e.id = d.edition_id`;

function present(row) {
  const statut = STATUTS[row.statut];
  return {
    ...row,
    numero: numero(row.id),
    statutLabel: statut.label,
    statutBadge: statut.badge,
    montantFmt: euro(row.montant),
    montantRembourseFmt: row.montant_rembourse === null ? null : euro(row.montant_rembourse),
    partiel: row.montant_rembourse !== null && Number(row.montant_rembourse) < Number(row.montant),
    dateFmt: frDate(row.date_iso),
    rembourseFmt: frDate(row.rembourse_iso),
    moyenLabel: MOYENS[row.moyen] || null,
    ibanFmt: formatIban(row.iban),
    enAttente: row.statut === 'a_rembourser',
    estRembourse: row.statut === 'rembourse',
    estRefuse: row.statut === 'refuse',
  };
}

async function financeMembers() {
  const { rows } = await db.query(
    `SELECT id, email, role FROM users WHERE role IN ('tresorier', 'admin')`
  );
  return rows;
}

// Personne ne valide sa propre dépense, sauf si personne d'autre n'en a le droit.
function canProcess(depense, user, members) {
  if (depense.demandeur_id !== user.id) return true;
  return !members.some(member => member.id !== user.id);
}

function notifyFinance(depense, members, requesterId) {
  // Un trésorier qui déclare sa propre dépense la fait traiter par les administrateurs.
  const others = members.filter(member => member.id !== requesterId && member.email);
  const treasurers = others.filter(member => member.role === 'tresorier');
  const targets = treasurers.length ? treasurers : others;
  const url = `${baseUrl()}/admin/depenses/${depense.id}`;
  const html = emailLayout({
    title: `Dépense à rembourser : ${numero(depense.id)}`,
    badge: 'DÉPENSE',
    badgeIcon: '',
    greeting: 'Bonjour,',
    bodyHtml:
      paragraph(`${esc(depense.demandeur_nom)} demande le remboursement de <strong>${esc(euro(depense.montant))}</strong> pour « ${esc(depense.objet)} » (${esc(depense.fournisseur)}).`)
      + button(esc(url), 'Ouvrir la dépense'),
  });
  for (const target of targets) {
    sendEmail(target.email, `Dépense à rembourser : ${depense.objet}`, `${depense.demandeur_nom} : ${euro(depense.montant)}\n${url}`, null, html).catch(() => {});
  }
}

function notifyRequester(depense) {
  if (!depense.demandeur_email) return;
  const url = `${baseUrl()}/admin/depenses/${depense.id}`;
  const refused = depense.statut === 'refuse';
  const details = refused
    ? `Motif : ${esc(depense.motif_refus)}`
    : `Montant : <strong>${esc(euro(depense.montant_rembourse))}</strong><br>Date : ${esc(frDate(depense.rembourse_iso))}<br>Moyen : ${esc(MOYENS[depense.moyen])}${depense.reference ? `<br>Référence : ${esc(depense.reference)}` : ''}`;
  const html = emailLayout({
    title: `Dépense ${numero(depense.id)}`,
    badge: refused ? 'REFUSÉE' : 'REMBOURSÉE',
    badgeIcon: '',
    greeting: `Bonjour ${esc(depense.demandeur_nom)},`,
    bodyHtml:
      paragraph(`La dépense « ${esc(depense.objet)} » a été ${refused ? 'refusée' : 'remboursée'} par ${esc(depense.traite_par_nom)}.`)
      + infoBox(details)
      + button(esc(url), 'Ouvrir la dépense'),
  });
  sendEmail(depense.demandeur_email, `Dépense ${refused ? 'refusée' : 'remboursée'} : ${depense.objet}`, `${depense.objet}\n${url}`, null, html).catch(() => {});
}

router.get('/', isFinance, async (req, res, next) => {
  try {
    const edition = editions.selected(req);
    const [list, account] = await Promise.all([
      db.query(`${SELECT} WHERE d.edition_id = $1 ORDER BY (d.statut = 'a_rembourser') DESC, d.date_depense DESC, d.id DESC`, [edition.id]),
      db.query('SELECT iban, iban_titulaire FROM users WHERE id = $1', [req.user.id]),
    ]);
    const sum = statut => list.rows.filter(r => r.statut === statut).reduce((total, r) => total + Number(r.statut === 'rembourse' ? r.montant_rembourse : r.montant), 0);
    const pending = list.rows.filter(r => r.statut === 'a_rembourser');
    res.render('depenses.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Dépenses',
      depenses: list.rows.map(row => ({
        ...present(row),
        mine: row.demandeur_id === req.user.id,
        recherche: [numero(row.id), row.objet, row.fournisseur, row.demandeur_nom, row.reference].filter(Boolean).join(' ').toLowerCase(),
      })),
      categories: CATEGORIES,
      aRembourserFmt: euro(sum('a_rembourser')),
      aRembourserCount: pending.length,
      rembourseFmt: euro(sum('rembourse')),
      today: today(),
      accountTitulaire: account.rows[0]?.iban_titulaire || req.user.displayName || '',
      accountIban: formatIban(account.rows[0]?.iban),
    });
  } catch (err) { next(err); }
});

router.get('/export', isFinance, async (req, res) => {
  const edition = editions.selected(req);
  try {
    const { rows } = await db.query(`${SELECT} WHERE d.edition_id = $1 ORDER BY d.date_depense, d.id`, [edition.id]);
    const fields = [
        { label: 'Numéro', value: 'numero' }, { label: 'Date', value: 'date' }, { label: 'Objet', value: 'objet' }, { label: 'Fournisseur', value: 'fournisseur' },
        { label: 'Catégorie', value: 'categorie' }, { label: 'Montant (€)', value: 'montant' }, { label: 'Justificatif', value: 'justificatif' }, { label: 'Demandeur', value: 'demandeur' }, { label: 'Statut', value: 'statut' },
        { label: 'Remboursé (€)', value: 'rembourse' }, { label: 'Remboursé le', value: 'rembourse_le' }, { label: 'Moyen', value: 'moyen' }, { label: 'Référence', value: 'reference' },
        { label: 'Traité par', value: 'traite_par' }, { label: 'Motif de refus', value: 'motif' },
    ];
    const lines = rows.map(row => ({
      numero: numero(row.id),
      date: frDate(row.date_iso),
      objet: row.objet,
      fournisseur: row.fournisseur,
      categorie: row.categorie,
      montant: String(row.montant).replace('.', ','),
      justificatif: row.justificatif_fichier ? 'Oui' : 'Non',
      demandeur: row.demandeur_nom,
      statut: STATUTS[row.statut].label,
      rembourse: row.montant_rembourse === null ? '' : String(row.montant_rembourse).replace('.', ','),
      rembourse_le: frDate(row.rembourse_iso),
      moyen: MOYENS[row.moyen] || '',
      reference: row.reference || '',
      traite_par: row.traite_par_nom || '',
      motif: row.motif_refus || '',
    }));
    audit(req, 'export', `Export des dépenses « ${edition.nom} » (${rows.length} lignes)`);
    sendCsv(res, `gertrude_depenses_${edition.annee}.csv`, fields, lines);
  } catch (err) {
    console.error('❌ Export dépenses:', err.message);
    errorLog.record('internal', `Export dépenses — ${err.message || err}`, req.originalUrl);
    res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

router.post('/', isFinance, uploadJustificatif, async (req, res) => {
  let stored = null;
  try {
    const fields = parseDepense(req.body || {});
    if (req.file) stored = storeFile(req.file, await validateFile(req.file));
    const { rows } = await db.query(
      `INSERT INTO depenses (edition_id, demandeur_id, demandeur_nom, demandeur_email, objet, fournisseur, categorie, montant, date_depense,
                             titulaire, iban, note, justificatif_fichier, justificatif_nom)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [editions.current().id, req.user.id, displayName(req.user), req.user.email || null, fields.objet, fields.fournisseur, fields.categorie, fields.montant,
        fields.date_depense, fields.titulaire, fields.iban, fields.note, stored, req.file ? text(req.file.originalname, 200) : null]
    );
    if (await saveIbanIfAsked(req.body, fields, req.user.id)) audit(req, 'iban_update', 'IBAN enregistré sur le compte');
    audit(req, 'depense_create', `${numero(rows[0].id)} « ${fields.objet} », ${euro(fields.montant)}`);
    notifyFinance(rows[0], await financeMembers(), req.user.id);
    res.json({ ok: true, id: rows[0].id });
  } catch (err) {
    if (stored) removeFile(stored);
    if (err.code) console.error('❌ Création dépense:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  }
});

router.get('/:id(\\d+)', isFinance, async (req, res, next) => {
  try {
    const [found, members] = await Promise.all([db.query(`${SELECT} WHERE d.id = $1`, [req.params.id]), financeMembers()]);
    if (!found.rows.length) return next();
    const row = found.rows[0];
    res.render('depense-fiche.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: numero(row.id),
      depense: present(row),
      montantBrut: row.montant,
      isMine: row.demandeur_id === req.user.id,
      canProcess: canProcess(row, req.user, members),
      categories: CATEGORIES.map(value => ({ value, selected: value === row.categorie })),
      today: today(),
      communication: `Remboursement ${numero(row.id)}`,
    });
  } catch (err) { next(err); }
});

router.get('/:id(\\d+)/justificatif', isFinance, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT justificatif_fichier, justificatif_nom FROM depenses WHERE id = $1', [req.params.id]);
    if (!rows.length || !rows[0].justificatif_fichier) return next();
    const name = path.basename(rows[0].justificatif_fichier);
    res.sendFile(path.join(FILE_DIR, name), {
      dotfiles: 'allow',
      cacheControl: false,
      headers: {
        'Content-Type': FILE_TYPES[path.extname(name)],
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(rows[0].justificatif_nom)}`,
        'Cache-Control': 'private, no-store',
      },
    }, err => { if (err && !res.headersSent) next(); });
  } catch (err) { next(err); }
});

router.post('/:id(\\d+)', isFinance, uploadJustificatif, async (req, res) => {
  let stored = null;
  try {
    const fields = parseDepense(req.body || {});
    if (req.file) stored = storeFile(req.file, await validateFile(req.file));
    const previous = await db.query('SELECT justificatif_fichier FROM depenses WHERE id = $1 AND demandeur_id = $2 AND statut = $3', [req.params.id, req.user.id, 'a_rembourser']);
    const { rowCount } = await db.query(
      `UPDATE depenses
          SET objet = $3, fournisseur = $4, categorie = $5, montant = $6, date_depense = $7, titulaire = $8, iban = $9, note = $10,
              justificatif_fichier = COALESCE($11, justificatif_fichier), justificatif_nom = COALESCE($12, justificatif_nom), updated_at = now()
        WHERE id = $1 AND demandeur_id = $2 AND statut = 'a_rembourser'`,
      [req.params.id, req.user.id, fields.objet, fields.fournisseur, fields.categorie, fields.montant, fields.date_depense, fields.titulaire, fields.iban, fields.note,
        stored, req.file ? text(req.file.originalname, 200) : null]
    );
    if (!rowCount) {
      if (stored) removeFile(stored);
      return res.status(409).json({ error: 'Cette dépense ne peut plus être modifiée.' });
    }
    if (stored && previous.rows[0]) removeFile(previous.rows[0].justificatif_fichier);
    if (await saveIbanIfAsked(req.body, fields, req.user.id)) audit(req, 'iban_update', 'IBAN enregistré sur le compte');
    audit(req, 'depense_update', `${numero(req.params.id)} « ${fields.objet} », ${euro(fields.montant)}`);
    res.json({ ok: true });
  } catch (err) {
    if (stored) removeFile(stored);
    if (err.code) console.error('❌ Modification dépense:', err.message);
    res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
  }
});

router.post('/:id(\\d+)/annuler', isFinance, async (req, res) => {
  try {
    const { rows } = await db.query(
      `DELETE FROM depenses WHERE id = $1 AND demandeur_id = $2 AND statut = 'a_rembourser' RETURNING objet, justificatif_fichier`,
      [req.params.id, req.user.id]
    );
    if (!rows.length) return res.status(409).json({ error: 'Cette demande ne peut plus être retirée.' });
    removeFile(rows[0].justificatif_fichier);
    audit(req, 'depense_delete', `${numero(req.params.id)} « ${rows[0].objet} »`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Annulation dépense:', err.message);
    res.status(500).json({ error: 'Annulation impossible.' });
  }
});

async function loadForProcessing(req, res) {
  const [found, members] = await Promise.all([db.query(`${SELECT} WHERE d.id = $1`, [req.params.id]), financeMembers()]);
  if (!found.rows.length) {
    res.status(404).json({ error: 'Dépense introuvable.' });
    return null;
  }
  if (!canProcess(found.rows[0], req.user, members)) {
    res.status(403).json({ error: 'Le traitement de sa propre dépense revient à une autre personne.' });
    return null;
  }
  return found.rows[0];
}

// La condition sur le statut empêche deux personnes de rembourser la même dépense.
router.post('/:id(\\d+)/rembourser', isFinance, async (req, res) => {
  try {
    const depense = await loadForProcessing(req, res);
    if (!depense) return;
    const amount = parseAmount(req.body?.montant);
    const date = text(req.body?.date, 10);
    const moyen = req.body?.moyen;
    const reference = text(req.body?.reference, 200) || null;
    if (!amount || Number(amount) > Number(depense.montant)) return res.status(400).json({ error: 'Montant remboursé invalide.' });
    if (!isRealDate(date) || date > today()) return res.status(400).json({ error: 'Date de remboursement invalide.' });
    if (!MOYENS[moyen]) return res.status(400).json({ error: 'Moyen de remboursement invalide.' });

    const { rowCount } = await db.query(
      `UPDATE depenses
          SET statut = 'rembourse', montant_rembourse = $2, rembourse_le = $3, moyen = $4, reference = $5,
              traite_par_id = $6, traite_par_nom = $7, traite_at = now(), updated_at = now()
        WHERE id = $1 AND statut = 'a_rembourser'`,
      [depense.id, amount, date, moyen, reference, req.user.id, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette dépense a déjà été traitée. Recharger la page.' });
    audit(req, 'depense_rembourse', `${numero(depense.id)}, ${euro(amount)}, ${MOYENS[moyen]}, référence ${reference || 'aucune'}`);
    const updated = await db.query(`${SELECT} WHERE d.id = $1`, [depense.id]);
    notifyRequester(updated.rows[0]);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Remboursement dépense:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/:id(\\d+)/refuser', isFinance, async (req, res) => {
  try {
    const depense = await loadForProcessing(req, res);
    if (!depense) return;
    const motif = text(req.body?.motif, 1000);
    if (!motif) return res.status(400).json({ error: 'Motif obligatoire.' });
    const { rowCount } = await db.query(
      `UPDATE depenses SET statut = 'refuse', motif_refus = $2, traite_par_id = $3, traite_par_nom = $4, traite_at = now(), updated_at = now()
        WHERE id = $1 AND statut = 'a_rembourser'`,
      [depense.id, motif, req.user.id, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette dépense a déjà été traitée. Recharger la page.' });
    audit(req, 'depense_refus', `${numero(depense.id)}, motif : ${motif}`);
    const updated = await db.query(`${SELECT} WHERE d.id = $1`, [depense.id]);
    notifyRequester(updated.rows[0]);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Refus dépense:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

// Corrige une erreur de saisie ; l'ancien traitement reste dans le journal d'audit.
router.post('/:id(\\d+)/rouvrir', isFinance, async (req, res) => {
  try {
    const depense = await loadForProcessing(req, res);
    if (!depense) return;
    const { rowCount } = await db.query(
      `UPDATE depenses
          SET statut = 'a_rembourser', montant_rembourse = NULL, rembourse_le = NULL, moyen = NULL, reference = NULL, motif_refus = NULL,
              traite_par_id = NULL, traite_par_nom = NULL, traite_at = NULL, updated_at = now()
        WHERE id = $1 AND statut <> 'a_rembourser'`,
      [depense.id]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cette dépense est déjà à rembourser.' });
    audit(req, 'depense_reouverture', `${numero(depense.id)}, statut précédent : ${STATUTS[depense.statut].label}, montant ${depense.montant_rembourse || 'aucun'}, référence ${depense.reference || 'aucune'}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Réouverture dépense:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/mon-iban', isFinance, async (req, res) => {
  const iban = normalizeIban(text(req.body?.iban, 50));
  const titulaire = text(req.body?.titulaire, 200);
  if (!titulaire) return res.status(400).json({ error: 'Titulaire du compte obligatoire.' });
  if (!isValidIban(iban)) return res.status(400).json({ error: 'IBAN invalide.' });
  try {
    await db.query('UPDATE users SET iban = $2, iban_titulaire = $3 WHERE id = $1', [req.user.id, iban, titulaire]);
    audit(req, 'iban_update', 'IBAN enregistré sur le compte');
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ IBAN du compte:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/mon-iban/retirer', isFinance, async (req, res) => {
  try {
    await db.query('UPDATE users SET iban = NULL, iban_titulaire = NULL WHERE id = $1', [req.user.id]);
    audit(req, 'iban_delete', 'IBAN retiré du compte');
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ IBAN du compte:', err.message);
    res.status(500).json({ error: 'Suppression impossible.' });
  }
});

module.exports = router;
