// Comptabilité de l'ASBL : exercices, journal des pièces, budget, trésorerie et état du patrimoine.
// Réservée à l'administration et à la trésorerie. Rien ne se supprime : une erreur se corrige tant
// que l'exercice est ouvert, et chaque version reste dans l'historique de l'écriture.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const sharp = require('sharp');
const router = express.Router();
const db = require('../app');
const isFinance = require('../middlewares/isFinance');
const isAdmin = require('../middlewares/isAdmin');
const recentAuth = require('../middlewares/recentAuth');
const auditLog = require('../utils/auditLog');
const errorLog = require('../utils/errorLog');
const editions = require('../utils/editions');
const { sendCsv } = require('../utils/csvSafe');
const { normalizeIban, isValidIban, formatIban } = require('../utils/iban');
const C = require('../utils/compta');
const G = require('../utils/comptaGestion');
const B = require('../utils/comptaBanque');
const S = require('../utils/comptaSuivi');
const { buildComptaWorkbook, buildEditionWorkbook } = require('../utils/comptaWorkbook');
const { buildCloturePdf, buildAnneeCivilePdf } = require('../utils/comptaPdf');
const { createZip, slug } = require('../utils/zip');
const { Parser } = require('json2csv');
const csvSafe = require('../utils/csvSafe');

// Hors de /files : une pièce justificative n'est lisible que par la route protégée.
const FILE_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'compta');
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const FILE_TYPES = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

fs.mkdirSync(FILE_DIR, { recursive: true });
const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

function uploadJustificatif(req, res, next) {
  upload.single('justificatif')(req, res, err => {
    if (!err) return next();
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Justificatif trop lourd : 10 Mo maximum.' : 'Envoi du fichier impossible.' });
  });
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

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const displayName = user => user.displayName || user.username;
// Une erreur de validation a un message à montrer ; une erreur de base n'en a pas (elle a un code).
const userError = (res, err, label) => {
  if (err.code) {
    console.error(`❌ ${label}:`, err.message);
    errorLog.record('db', `${label} — ${err.message}`, null);
  }
  res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
};

// ── Données communes ──

async function loadPostes() {
  const { rows } = await db.query('SELECT id, code, libelle, sens, rubrique, actif, ordre, variable FROM compta_postes ORDER BY sens DESC, ordre, libelle');
  return rows;
}

async function loadComptes() {
  const { rows } = await db.query('SELECT id, nom, type, iban, actif, ordre FROM compta_comptes ORDER BY ordre, nom');
  return rows;
}

async function context(req) {
  const [exercices, postes, comptes, etiquettes] = await Promise.all([
    C.listExercices(db), loadPostes(), loadComptes(),
    db.query('SELECT DISTINCT etiquette FROM compta_ecritures WHERE etiquette IS NOT NULL ORDER BY etiquette'),
  ]);
  const exercice = C.selectedExercice(req, exercices);
  return { exercices, exercice, postes, comptes, etiquettes: etiquettes.rows.map(r => r.etiquette) };
}

// Sélecteurs de la vue : l'exercice consulté, les postes et comptes actifs (plus ceux déjà utilisés
// par l'écriture modifiée, pour qu'elle reste lisible après une désactivation).
function viewOptions({ exercices, exercice, postes, comptes, etiquettes }, keep = {}) {
  return {
    etiquettes,
    exercices: exercices.map(e => ({ ...e, selected: exercice && e.id === exercice.id, cloture: e.statut === 'cloture' })),
    postesOptions: postes.filter(p => p.actif || p.id === keep.poste_id)
      .map(p => ({ ...p, selected: p.id === keep.poste_id, sensLabel: C.SENS[p.sens] })),
    comptesOptions: comptes.filter(c => c.actif || c.id === keep.compte_id || c.id === keep.compte_dest_id)
      .map(c => ({ ...c, selected: c.id === keep.compte_id, selectedDest: c.id === keep.compte_dest_id })),
    editionsOptions: editions.list().map(e => ({ id: e.id, nom: e.nom, selected: keep.edition_id === undefined ? e.courante : e.id === keep.edition_id })),
  };
}

const exerciceView = exercice => exercice && ({
  ...exercice,
  cloture: exercice.statut === 'cloture',
  periode: `du ${C.frDate(exercice.debut)} au ${C.frDate(exercice.fin)}`,
});

const ECRITURE_SELECT = `
  SELECT e.*, x.code AS exercice_code, x.libelle AS exercice_libelle, x.statut AS exercice_statut,
         p.libelle AS poste_libelle, p.code AS poste_code, p.rubrique,
         c.nom AS compte_nom, d.nom AS compte_dest_nom, ed.nom AS edition_nom,
         to_char(e.date_piece, 'YYYY-MM-DD') AS piece_iso,
         to_char(e.date_reglement, 'YYYY-MM-DD') AS reglement_iso,
         to_char(e.date_echeance, 'YYYY-MM-DD') AS echeance_iso,
         to_char(e.created_at AT TIME ZONE '${C.TZ}', 'DD/MM/YYYY HH24:MI') AS cree_fmt,
         to_char(e.updated_at AT TIME ZONE '${C.TZ}', 'DD/MM/YYYY HH24:MI') AS modifie_fmt,
         to_char(e.annulee_at AT TIME ZONE '${C.TZ}', 'DD/MM/YYYY HH24:MI') AS annulee_fmt
    FROM compta_ecritures e
    JOIN compta_exercices x ON x.id = e.exercice_id
    LEFT JOIN compta_postes p ON p.id = e.poste_id
    LEFT JOIN compta_comptes c ON c.id = e.compte_id
    LEFT JOIN compta_comptes d ON d.id = e.compte_dest_id
    LEFT JOIN editions ed ON ed.id = e.edition_id`;

function present(row) {
  const now = C.today();
  const regle = !!row.reglement_iso;
  const echue = !regle && !row.annulee && row.echeance_iso && row.echeance_iso < now;
  let statut;
  if (row.annulee) statut = { label: 'Annulée', badge: 'badge-neutral', key: 'annulee' };
  else if (row.sens === 'virement') statut = { label: 'Virement', badge: 'badge-neutral', key: 'regle' };
  else if (regle) statut = { label: row.sens === 'recette' ? 'Encaissée' : 'Payée', badge: 'badge-success', key: 'regle' };
  else if (echue) statut = { label: 'Échue', badge: 'badge-danger', key: 'a_regler' };
  else statut = { label: row.sens === 'recette' ? 'À encaisser' : 'À payer', badge: 'badge-pending', key: 'a_regler' };
  const signe = row.sens === 'recette' ? '' : row.sens === 'depense' ? '−' : '';
  return {
    ...row,
    piece: C.pieceLabel(row.exercice_code, row.numero),
    sensLabel: C.SENS[row.sens],
    estRecette: row.sens === 'recette',
    estDepense: row.sens === 'depense',
    estVirement: row.sens === 'virement',
    montantFmt: `${signe}${C.euro(row.montant)}`,
    montantBrut: Number(row.montant).toFixed(2).replace('.', ','),
    pieceFmt: C.frDate(row.piece_iso),
    reglementFmt: C.frDate(row.reglement_iso),
    echeanceFmt: C.frDate(row.echeance_iso),
    regle,
    echue,
    statutLabel: statut.label,
    statutBadge: statut.badge,
    statutKey: statut.key,
    rubriqueLabel: row.rubrique ? C.RUBRIQUES[row.rubrique].label : '',
    modifiable: !row.annulee && row.exercice_statut === 'ouvert',
  };
}

const flash = (res, code) => res.json({ ok: true, flash: code });

// ── Exercice consulté ──

router.post('/exercice', isFinance, async (req, res) => {
  const wanted = parseInt(req.body.id, 10);
  const list = await C.listExercices(db);
  if (list.some(e => e.id === wanted)) req.session.comptaExerciceId = wanted;
  const back = String(req.body.back || '');
  res.redirect(303, /^\/admin\/comptabilite(\/[\w/-]*)?$/.test(back) ? back : '/admin/comptabilite');
});

// Suivi des modules du site, formaté pour les vues (état des comptes et vue par édition).
function presentSuivi(m) {
  const money = v => C.euro(v || 0);
  return {
    ...m,
    sponsors: {
      ...m.sponsors,
      liste: m.sponsors.liste.map(x => ({ ...x, montantFmt: x.montant === null ? '—' : money(x.montant) })),
      payeFmt: money(m.sponsors.paye), accordFmt: money(m.sponsors.accord), pipelineFmt: money(m.sponsors.pipeline),
    },
    notes: {
      ...m.notes,
      aRembourser: m.notes.aRembourser.map(x => ({ ...x, montantFmt: money(x.montant), dateFmt: C.frDate(x.date_depense), numero: `D-${String(x.id).padStart(4, '0')}` })),
      totalARembourserFmt: money(m.notes.totalARembourser), totalRembourseFmt: money(m.notes.totalRembourse),
    },
    demandes: {
      ...m.demandes,
      aRecevoir: m.demandes.aRecevoir.map(x => ({ ...x, montantFmt: money(x.montant), echeanceFmt: C.frDate(x.echeance), declare: x.statut === 'declare_paye', numero: `P-${String(x.id).padStart(4, '0')}` })),
      totalARecevoirFmt: money(m.demandes.totalARecevoir), totalRecuFmt: money(m.demandes.totalRecu),
    },
    billetterie: m.billetterie && { ...m.billetterie, netFmt: money(m.billetterie.net) },
  };
}

// ── Vue d'ensemble ──

const fmtPoste = p => {
  const ecart = C.round(p.realise - p.budget);
  return {
    ...p,
    realiseFmt: C.euro(p.realise),
    budgetFmt: p.budget ? C.euro(p.budget) : '—',
    ecartFmt: p.budget ? `${ecart > 0 ? '+' : ''}${C.euro(ecart)}` : '—',
    // Une recette au-dessus du budget est une bonne nouvelle, une dépense au-dessus non.
    ecartMauvais: p.budget > 0 && (p.sens === 'depense' ? ecart > 0 : ecart < 0),
    taux: p.budget > 0 ? Math.round((p.realise / p.budget) * 100) : null,
    nonRegleFmt: p.non_regle ? C.euro(p.non_regle) : '',
  };
};

router.get('/', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    if (!ctx.exercice) {
      return res.render('comptabilite.hbs', { hideNav: true, noIndex: true, pageTitle: 'Comptabilité', tab: 'apercu', vide: true });
    }
    for (const e of await C.editionsBudgetExercice(db, ctx.exercice)) await G.appliquerVariables(db, e.id);
    const [r, modules, repartition, alertes, reprendre, echeancesList, budgetEditions] = await Promise.all([
      C.rapport(db, ctx.exercice), C.suiviModules(db, null), C.repartitionEditions(db, ctx.exercice),
      G.alertes(db), G.aReprendre(db), G.echeances(db, { aVenir: true }), C.editionsBudgetExercice(db, ctx.exercice),
    ]);
    const nbReprendre = reprendre.notes.length + reprendre.sponsors.length + reprendre.demandes.length;
    const used = r.postes.filter(p => p.actif || p.realise || p.budget || p.non_regle);
    const suivi = presentSuivi(modules);
    res.render('comptabilite.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Comptabilité',
      tab: 'apercu',
      ...viewOptions(ctx),
      exercice: exerciceView(ctx.exercice),
      arretFmt: C.frDate(r.arret),
      enCours: r.enCours,
      recettesPostes: used.filter(p => p.sens === 'recette').map(fmtPoste),
      depensesPostes: used.filter(p => p.sens === 'depense').map(fmtPoste),
      recettes: { realiseFmt: C.euro(r.recettes.realise), budgetFmt: C.euro(r.recettes.budget) },
      depenses: { realiseFmt: C.euro(r.depenses.realise), budgetFmt: C.euro(r.depenses.budget) },
      resultat: { realiseFmt: C.euro(r.resultat.realise), budgetFmt: C.euro(r.resultat.budget), negatif: r.resultat.realise < 0, budgetNegatif: r.resultat.budget < 0 },
      rubriquesRecettes: r.rubriques.filter(x => x.sens === 'recette').map(x => ({ ...x, montantFmt: C.euro(x.montant) })),
      rubriquesDepenses: r.rubriques.filter(x => x.sens === 'depense').map(x => ({ ...x, montantFmt: C.euro(x.montant) })),
      comptes: r.comptes.filter(c => c.type !== 'membre' && (c.actif || c.solde || c.ouverture)).map(c => ({
        ...c, typeLabel: C.TYPES_COMPTE[c.type], ouvertureFmt: C.euro(c.ouverture), entreesFmt: C.euro(c.entrees), sortiesFmt: C.euro(c.sorties), soldeFmt: C.euro(c.solde), negatif: c.solde < 0,
      })),
      tresorerieFmt: C.euro(r.patrimoine.tresorerie),
      patrimoine: {
        ...r.patrimoine,
        tresorerieFmt: C.euro(r.patrimoine.tresorerie),
        creancesFmt: C.euro(r.patrimoine.totalCreances),
        dettesFmt: C.euro(r.patrimoine.totalDettes),
        dettesMembresFmt: C.euro(r.patrimoine.dettesMembres),
        avoirsFmt: C.euro(r.patrimoine.avoirs),
        biensParCategorie: r.patrimoine.biensParCategorie.map(c => ({ ...c, montantFmt: C.euro(c.montant) })),
        netFmt: C.euro(r.patrimoine.net),
        netNegatif: r.patrimoine.net < 0,
        creances: r.patrimoine.creances.map(o => ({ ...o, montantFmt: C.euro(o.montant), echeanceFmt: C.frDate(o.date_echeance), echue: o.date_echeance && o.date_echeance < C.today() })),
        dettes: r.patrimoine.dettes.map(o => ({ ...o, montantFmt: C.euro(o.montant), echeanceFmt: C.frDate(o.date_echeance), echue: o.date_echeance && o.date_echeance < C.today() })),
      },
      ecartTresorerie: r.ecartTresorerie ? C.euro(r.ecartTresorerie) : null,
      controles: r.controles,
      suivi,
      repartition: repartition.map(x => ({ ...x, recettesFmt: C.euro(x.recettes), depensesFmt: C.euro(x.depenses), resultatFmt: C.euro(x.resultat), negatif: x.resultat < 0 })),
      plusieursEditions: repartition.filter(x => x.edition_id).length > 1,
      alertes,
      nbReprendre,
      reprendreDetail: [
        reprendre.notes.length && `${reprendre.notes.length} note${reprendre.notes.length > 1 ? 's' : ''} de frais remboursée${reprendre.notes.length > 1 ? 's' : ''}`,
        reprendre.sponsors.length && `${reprendre.sponsors.length} sponsor${reprendre.sponsors.length > 1 ? 's' : ''}`,
        reprendre.demandes.length && `${reprendre.demandes.length} demande${reprendre.demandes.length > 1 ? 's' : ''} de paiement`,
      ].filter(Boolean).join(', '),
      echeances: echeancesList.slice(0, 5).map(e => ({ ...e, dateFmt: C.frDate(e.date_iso) })),
      resteARecevoirFmt: C.euro(r.patrimoine.totalCreances + modules.sponsors.accord + modules.demandes.totalARecevoir),
      resteAPayerFmt: C.euro(r.patrimoine.totalDettes + r.patrimoine.dettesMembres + modules.notes.totalARembourser),
      dettesMembresFmt: r.patrimoine.dettesMembres ? C.euro(r.patrimoine.dettesMembres) : null,
      budgetEditions,
    });
  } catch (err) { next(err); }
});

// ── Journal ──

router.get('/journal', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    if (!ctx.exercice) return res.redirect('/admin/comptabilite');
    const { rows } = await db.query(`${ECRITURE_SELECT} WHERE e.exercice_id = $1 ORDER BY e.numero DESC`, [ctx.exercice.id]);
    const ecritures = rows.map(row => {
      const e = present(row);
      return {
        ...e,
        recherche: [e.piece, e.libelle, e.tiers, e.reference, e.poste_libelle, e.compte_nom, e.etiquette].filter(Boolean).join(' ').toLowerCase(),
        mois: (e.reglement_iso || e.piece_iso).slice(0, 7),
      };
    });
    const mois = [...new Set(ecritures.map(e => e.mois))].sort().reverse()
      .map(m => ({ value: m, label: new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-BE', { month: 'long', year: 'numeric', timeZone: 'UTC' }) }));
    res.render('compta-journal.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: 'Journal',
      tab: 'journal',
      ...viewOptions(ctx),
      exercice: exerciceView(ctx.exercice),
      ecritures,
      mois,
      today: C.today(),
      ouvert: ctx.exercice.statut === 'ouvert',
    });
  } catch (err) { next(err); }
});

const JOURNAL_FIELDS = [
  { label: 'Pièce', value: 'piece' }, { label: 'Date de la pièce', value: 'date_piece' }, { label: 'Type', value: 'type' },
  { label: 'Libellé', value: 'libelle' }, { label: 'Tiers', value: 'tiers' }, { label: 'Poste', value: 'poste' }, { label: 'Rubrique', value: 'rubrique' },
  { label: 'Recette (€)', value: 'recette' }, { label: 'Dépense (€)', value: 'depense' }, { label: 'Virement (€)', value: 'virement' },
  { label: 'Compte', value: 'compte' }, { label: 'Vers le compte', value: 'compte_dest' }, { label: 'Réglée le', value: 'date_reglement' },
  { label: 'Échéance', value: 'date_echeance' }, { label: 'Référence', value: 'reference' }, { label: 'Étiquette', value: 'etiquette' },
  { label: 'Édition', value: 'edition' }, { label: 'Justificatif', value: 'justificatif' }, { label: 'Statut', value: 'statut' },
];

function journalLine(e) {
  const amount = String(Number(e.montant).toFixed(2)).replace('.', ',');
  return {
    piece: e.piece, date_piece: e.pieceFmt, type: e.sensLabel, libelle: e.libelle, tiers: e.tiers || '', poste: e.poste_libelle || '', rubrique: e.rubriqueLabel,
    recette: e.estRecette ? amount : '', depense: e.estDepense ? amount : '', virement: e.estVirement ? amount : '',
    compte: e.compte_nom || '', compte_dest: e.compte_dest_nom || '', date_reglement: e.reglementFmt, date_echeance: e.echeanceFmt,
    reference: e.reference || '', etiquette: e.etiquette || '', edition: e.edition_nom || '', justificatif: e.justificatif_fichier ? 'Oui' : 'Non',
    statut: e.statutLabel,
  };
}

router.get('/journal/export', isFinance, async (req, res) => {
  try {
    const ctx = await context(req);
    if (!ctx.exercice) return res.redirect('/admin/comptabilite');
    const { rows } = await db.query(`${ECRITURE_SELECT} WHERE e.exercice_id = $1 ORDER BY e.numero`, [ctx.exercice.id]);
    audit(req, 'export', `Journal comptable « ${ctx.exercice.libelle} » (${rows.length} écritures)`);
    sendCsv(res, `gertrude_journal_${ctx.exercice.code}.csv`, JOURNAL_FIELDS, rows.map(row => journalLine(present(row))));
  } catch (err) {
    console.error('❌ Export journal:', err.message);
    errorLog.record('internal', `Export journal — ${err.message || err}`, req.originalUrl);
    res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// Classeur de l'exercice pour l'assemblée générale et le comptable.
router.get('/export', isFinance, async (req, res) => {
  try {
    const ctx = await context(req);
    if (!ctx.exercice) return res.redirect('/admin/comptabilite');
    const [r, journal] = await Promise.all([
      C.rapport(db, ctx.exercice),
      db.query(`${ECRITURE_SELECT} WHERE e.exercice_id = $1 ORDER BY e.numero`, [ctx.exercice.id]),
    ]);
    const workbook = buildComptaWorkbook({ exercice: ctx.exercice, rapport: r, journal: journal.rows.map(row => present(row)) });
    audit(req, 'export', `Comptes « ${ctx.exercice.libelle} » (${journal.rows.length} écritures)`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_comptes_${ctx.exercice.code}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('❌ Export comptes:', err.message);
    errorLog.record('internal', `Export comptes — ${err.message || err}`, req.originalUrl);
    if (res.headersSent) return res.destroy();
    res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Archives de l'exercice ──
// Un seul fichier ZIP à garder ou à remettre au comptable : dossier de clôture, comptes Excel, journal,
// extraits bancaires, dossier d'AG s'il est préparé, comptes des années civiles, et tous les justificatifs
// renommés par numéro de pièce.
const pdfBuffer = doc => new Promise((resolve, reject) => {
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
  doc.end();
});
const csvTexte = (fields, rows) => '\uFEFF' + new Parser({ fields, delimiter: ';' }).parse(csvSafe(rows));

async function archiveExercice(exercice) {
  const [r, journal, banque, nom, agRaw] = await Promise.all([
    C.rapport(db, exercice),
    db.query(`${ECRITURE_SELECT} WHERE e.exercice_id = $1 ORDER BY e.numero`, [exercice.id]),
    db.query(
      `SELECT c.nom AS compte, to_char(l.date_operation, 'YYYY-MM-DD') AS date_operation, l.montant::float AS montant, l.contrepartie_nom, l.communication, l.libelle,
              l.statut, string_agg(x.code || '/' || lpad(e.numero::text, 4, '0'), ' ' ORDER BY e.numero) AS pieces
         FROM compta_banque_lignes l JOIN compta_comptes c ON c.id = l.compte_id
         LEFT JOIN compta_rapprochements rp ON rp.ligne_id = l.id
         LEFT JOIN compta_ecritures e ON e.id = rp.ecriture_id
         LEFT JOIN compta_exercices x ON x.id = e.exercice_id
        WHERE l.date_operation BETWEEN $1 AND $2
        GROUP BY l.id, c.nom ORDER BY c.nom, l.date_operation, l.id`, [exercice.debut, exercice.fin]),
    G.parametre(db, 'nom_asbl', 'Gertrude Festival ASBL'),
    G.parametre(db, `ag_${exercice.id}`, null),
  ]);
  const entries = [];
  const lignes = journal.rows.map(row => present(row));
  entries.push({ name: '1-dossier-de-cloture.pdf', data: await pdfBuffer(await buildCloturePdf(db, exercice)) });
  entries.push({ name: '2-comptes.xlsx', data: Buffer.from(await buildComptaWorkbook({ exercice, rapport: r, journal: lignes }).xlsx.writeBuffer()) });
  entries.push({ name: '3-journal.csv', data: csvTexte(JOURNAL_FIELDS, lignes.map(journalLine)) });
  entries.push({ name: '4-extraits-bancaires.csv', data: csvTexte(
    [{ label: 'Compte', value: 'compte' }, { label: 'Date', value: 'date_operation' }, { label: 'Montant', value: 'montant' }, { label: 'Contrepartie', value: 'contrepartie_nom' },
      { label: 'Communication', value: 'communication' }, { label: 'Libellé', value: 'libelle' }, { label: 'Statut', value: 'statut' }, { label: 'Pièces du journal', value: 'pieces' }],
    banque.rows) });
  let ag = null;
  try { ag = agRaw ? JSON.parse(agRaw) : null; } catch { ag = null; }
  if (ag) entries.push({ name: '5-assemblee-generale.pdf', data: await pdfBuffer(await buildCloturePdf(db, exercice, { ag })) });
  // Comptes de chaque année civile couverte par l'exercice (période imposable à l'IPM)
  for (let y = Number(exercice.debut.slice(0, 4)); y <= Number(exercice.fin.slice(0, 4)) && `${y}-01-01` <= C.today(); y++) {
    entries.push({ name: `6-annee-civile-${y}.pdf`, data: await pdfBuffer(await buildAnneeCivilePdf(db, y)) });
  }
  // Justificatifs, renommés par numéro de pièce
  const index = [];
  const manquants = [];
  let sansPiece = 0;
  for (const e of lignes) {
    if (!e.justificatif_fichier) {
      if (e.sens === 'depense' && !e.annulee && e.reglement_iso) sansPiece++;
      continue;
    }
    const file = path.join(FILE_DIR, path.basename(e.justificatif_fichier));
    const ext = path.extname(e.justificatif_fichier).toLowerCase();
    const nomFichier = `justificatifs/${slug(e.piece, 20)}_${e.piece_iso || ''}_${slug(e.libelle, 50)}${e.annulee ? '_ANNULEE' : ''}${ext}`;
    if (!fs.existsSync(file)) { manquants.push(`${e.piece} ${e.libelle}`); continue; }
    entries.push({ name: nomFichier, data: fs.readFileSync(file) });
    index.push(`${e.piece}  ${e.piece_iso || ''}  ${C.euro(e.montant)}  ${e.libelle}  →  ${nomFichier}`);
  }
  const lisezMoi = [
    `${nom} : archives de l'exercice ${exercice.libelle} (du ${C.frDate(exercice.debut)} au ${C.frDate(exercice.fin)})`,
    `Archive créée le ${C.frDate(C.today())}${r.enCours ? `, exercice en cours : chiffres arrêtés au ${C.frDate(r.arret)}` : ''}.`,
    '',
    'Contenu',
    '- 1-dossier-de-cloture.pdf : état des recettes et dépenses, compte de résultat, trésorerie, patrimoine',
    '- 2-comptes.xlsx : les mêmes comptes en tableur, avec le journal',
    `- 3-journal.csv : les ${lignes.length} écritures de l'exercice (annulées comprises, marquées comme telles)`,
    `- 4-extraits-bancaires.csv : les ${banque.rows.length} mouvements importés des extraits, avec les pièces associées`,
    ag ? '- 5-assemblee-generale.pdf : convocation, procuration, rapport d\'activité, comptes et budget' : '- (pas de dossier d\'assemblée générale préparé pour cet exercice)',
    '- 6-annee-civile-AAAA.pdf : comptes de chaque année civile, pour l\'impôt des personnes morales',
    `- justificatifs/ : ${index.length} pièce(s) justificative(s), nommées « pièce_date_libellé »`,
    '',
    `Résultat de l'exercice : ${C.euro(r.resultat.realise)} · trésorerie : ${C.euro(r.patrimoine.tresorerie)} · patrimoine net : ${C.euro(r.patrimoine.net)}`,
    `Dépenses payées sans justificatif : ${sansPiece}`,
    ...(manquants.length ? ['', `Fichiers introuvables sur le serveur (${manquants.length}) :`, ...manquants.map(m => `- ${m}`)] : []),
    '',
    'Index des justificatifs',
    ...(index.length ? index : ['(aucun)']),
  ].join('\r\n');
  entries.unshift({ name: 'LISEZ-MOI.txt', data: '\uFEFF' + lisezMoi });
  return { zip: createZip(entries), fichiers: entries.length, justificatifs: index.length, manquants: manquants.length };
}

router.get('/archive.zip', isFinance, async (req, res) => {
  try {
    const ctx = await context(req);
    if (!ctx.exercice) return res.redirect('/admin/comptabilite');
    const a = await archiveExercice(ctx.exercice);
    audit(req, 'export', `Archives de l'exercice « ${ctx.exercice.libelle} » (${a.justificatifs} justificatifs)`);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_archives_${ctx.exercice.code}.zip"`);
    res.send(a.zip);
  } catch (err) {
    console.error('❌ Archives:', err);
    errorLog.record('internal', `Archives de l'exercice — ${err.message || err}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Écritures ──

// Règlement sur un compte bancaire dont l'extrait est importé : le mouvement doit y figurer.
// Un seul mouvement libre du même montant → il sera rapproché et donne la date. Aucun alors que l'extrait
// couvre la période → la pièce est sans doute déjà payée autrement (par un membre, en espèces) ou en
// double : on demande une confirmation plutôt que de fausser le solde du compte.
async function mouvementBancaire(client, { compte, sens, montant, pieceIso, confirmer }) {
  if (!compte || compte.type !== 'banque' || sens === 'virement') return {};
  const signe = sens === 'recette' ? 1 : -1;
  const fin = (await client.query(
    `SELECT to_char(MAX(date_operation), 'YYYY-MM-DD') AS fin FROM compta_banque_lignes WHERE compte_id = $1`, [compte.id])).rows[0].fin;
  if (!fin) return {};
  const libres = (await client.query(
    `SELECT id, to_char(date_operation, 'YYYY-MM-DD') AS date_iso FROM compta_banque_lignes
      WHERE compte_id = $1 AND statut = 'a_traiter' AND montant = $2::numeric AND date_operation >= $3::date - 30
      ORDER BY date_operation`,
    [compte.id, (signe * Number(montant)).toFixed(2), pieceIso])).rows;
  if (libres.length === 1) return { ligne: libres[0] };
  if (!libres.length && fin >= pieceIso && !confirmer) {
    return {
      confirmer: `Aucun mouvement de ${C.euro(signe * Number(montant))} n'apparaît sur l'extrait de « ${compte.nom} » (importé jusqu'au ${C.frDate(fin)}). `
        + `Si la dépense a été payée par un membre, choisir son compte ; si elle figure déjà dans le journal, l'annuler comme doublon. `
        + `L'enregistrer quand même sur « ${compte.nom} » ?`,
    };
  }
  return {};
}

async function rapprocherLigne(client, ligne, ecritureId, auteur) {
  await client.query('INSERT INTO compta_rapprochements (ligne_id, ecriture_id) VALUES ($1, $2)', [ligne.id, ecritureId]);
  await client.query(`UPDATE compta_banque_lignes SET statut = 'rapproche', traite_par_nom = $2 WHERE id = $1`, [ligne.id, auteur]);
}

const estConfirme = v => v === true || v === 'true' || v === '1' || v === 'on';

async function insertHistorique(client, ecritureId, action, auteur, avant, apres) {
  await client.query(
    'INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
    [ecritureId, action, auteur, avant ? JSON.stringify(avant) : null, apres ? JSON.stringify(apres) : null]
  );
}

router.post('/ecritures', isFinance, uploadJustificatif, async (req, res) => {
  let stored = null;
  const client = await db.connect();
  try {
    const [exercices, postes, comptes] = await Promise.all([C.listExercices(db), loadPostes(), loadComptes()]);
    const fields = C.parseEcriture(req.body || {}, {
      postes: postes.filter(p => p.actif), comptes: comptes.filter(c => c.actif), editionIds: editions.list().map(e => e.id),
    });
    const exercice = C.checkDates(exercices, fields);
    if (req.file) stored = storeFile(req.file, await validateFile(req.file));

    await client.query('BEGIN');
    const banque = fields.date_reglement
      ? await mouvementBancaire(client, { compte: comptes.find(c => c.id === fields.compte_id), sens: fields.sens, montant: fields.montant, pieceIso: fields.date_piece, confirmer: estConfirme(req.body.confirmer) })
      : {};
    if (banque.confirmer) {
      await client.query('ROLLBACK');
      if (stored) removeFile(stored);
      return res.json({ confirmer: banque.confirmer });
    }
    const numero = await C.nextNumero(client, exercice.id);
    const { rows } = await client.query(
      `INSERT INTO compta_ecritures (exercice_id, numero, sens, poste_id, compte_id, compte_dest_id, montant, libelle, tiers, date_piece,
                                     date_reglement, date_echeance, reference, etiquette, edition_id, note, justificatif_fichier, justificatif_nom,
                                     cree_par_id, cree_par_nom)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING *`,
      [exercice.id, numero, fields.sens, fields.poste_id, fields.compte_id, fields.compte_dest_id, fields.montant, fields.libelle, fields.tiers,
        fields.date_piece, fields.date_reglement, fields.date_echeance, fields.reference, fields.etiquette, fields.edition_id, fields.note,
        stored, req.file ? C.text(req.file.originalname, 200) : null, req.user.id, displayName(req.user)]
    );
    await insertHistorique(client, rows[0].id, 'creation', displayName(req.user), null, C.snapshot(rows[0]));
    if (banque.ligne) await rapprocherLigne(client, banque.ligne, rows[0].id, displayName(req.user));
    await client.query('COMMIT');
    audit(req, 'compta_ecriture', `${C.pieceLabel(exercice.code, numero)} ${C.SENS[fields.sens].toLowerCase()} « ${fields.libelle} », ${C.euro(fields.montant)}`);
    res.json({ ok: true, id: rows[0].id, piece: C.pieceLabel(exercice.code, numero) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (stored) removeFile(stored);
    userError(res, err, 'Création écriture');
  } finally {
    client.release();
  }
});

router.get('/ecritures/:id(\\d+)', isFinance, async (req, res, next) => {
  try {
    const [found, ctx, historique] = await Promise.all([
      db.query(`${ECRITURE_SELECT} WHERE e.id = $1`, [req.params.id]),
      context(req),
      db.query(
        `SELECT action, auteur_nom, avant, apres, to_char(created_at AT TIME ZONE '${C.TZ}', 'DD/MM/YYYY HH24:MI') AS quand
           FROM compta_historique WHERE ecriture_id = $1 ORDER BY id DESC`,
        [req.params.id]
      ),
    ]);
    if (!found.rows.length) return next();
    const row = found.rows[0];
    const e = present(row);
    const names = {
      poste_id: id => (ctx.postes.find(p => p.id === id) || {}).libelle,
      compte_id: id => (ctx.comptes.find(c => c.id === id) || {}).nom,
      compte_dest_id: id => (ctx.comptes.find(c => c.id === id) || {}).nom,
      edition_id: id => (editions.list().find(x => x.id === id) || {}).nom,
    };
    const LABELS = {
      sens: 'Type', poste_id: 'Poste', compte_id: 'Compte', compte_dest_id: 'Vers le compte', montant: 'Montant', libelle: 'Libellé', tiers: 'Tiers',
      date_piece: 'Date de la pièce', date_reglement: 'Réglée le', date_echeance: 'Échéance', reference: 'Référence', etiquette: 'Étiquette',
      edition_id: 'Édition', note: 'Note', justificatif_nom: 'Justificatif', annulee: 'Annulée', motif_annulation: 'Motif d\'annulation', periode_cotisation: 'Cotisation pour',
    };
    const show = (key, value) => {
      if (value === null || value === undefined || value === '') return '—';
      if (names[key]) return names[key](value) || `#${value}`;
      if (key === 'montant') return C.euro(value);
      if (key.startsWith('date_')) return C.frDate(value);
      if (key === 'sens') return C.SENS[value] || value;
      if (key === 'annulee') return value ? 'Oui' : 'Non';
      return String(value);
    };
    const ACTIONS = { creation: 'Création', modification: 'Modification', reglement: 'Règlement', annulation: 'Annulation' };
    const histo = historique.rows.map(h => ({
      ...h,
      actionLabel: ACTIONS[h.action] || h.action,
      changes: h.avant && h.apres
        ? Object.keys(LABELS).filter(k => JSON.stringify(h.avant[k] ?? null) !== JSON.stringify(h.apres[k] ?? null))
          .map(k => ({ label: LABELS[k], avant: show(k, h.avant[k]), apres: show(k, h.apres[k]) }))
        : [],
    }));
    res.render('compta-ecriture.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: e.piece,
      tab: 'journal',
      ...viewOptions(ctx, row),
      e,
      historique: histo,
      today: C.today(),
      dateReglementDefaut: e.reglement_iso || (e.piece_iso && e.piece_iso < C.today() ? e.piece_iso : C.today()),
    });
  } catch (err) { next(err); }
});

router.get('/ecritures/:id(\\d+)/justificatif', isFinance, async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT justificatif_fichier, justificatif_nom FROM compta_ecritures WHERE id = $1', [req.params.id]);
    if (!rows.length || !rows[0].justificatif_fichier) return next();
    const name = path.basename(rows[0].justificatif_fichier);
    res.sendFile(path.join(FILE_DIR, name), {
      dotfiles: 'allow',
      cacheControl: false,
      headers: {
        'Content-Type': FILE_TYPES[path.extname(name)],
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(rows[0].justificatif_nom || name)}`,
        'Cache-Control': 'private, no-store',
      },
    }, err => { if (err && !res.headersSent) next(); });
  } catch (err) { next(err); }
});

// Charge l'écriture pour une modification : ouverte, non annulée, et à la version attendue.
async function loadWritable(client, id, version) {
  const { rows } = await client.query(
    `SELECT e.*, x.statut AS exercice_statut, to_char(e.date_piece, 'YYYY-MM-DD') AS piece_iso, to_char(e.date_reglement, 'YYYY-MM-DD') AS reglement_iso
       FROM compta_ecritures e JOIN compta_exercices x ON x.id = e.exercice_id WHERE e.id = $1 FOR UPDATE OF e`,
    [id]
  );
  const row = rows[0];
  if (!row) throw new Error('Écriture introuvable.');
  if (row.annulee) throw new Error('Cette écriture est annulée.');
  if (row.exercice_statut === 'cloture') throw new Error('L\'exercice de cette écriture est clôturé.');
  if (version !== undefined && Number(version) !== row.version) throw new Error('Cette écriture a été modifiée entre-temps. Recharger la page.');
  return row;
}

router.post('/ecritures/:id(\\d+)', isFinance, uploadJustificatif, async (req, res) => {
  let stored = null;
  const client = await db.connect();
  try {
    const [exercices, postes, comptes] = await Promise.all([C.listExercices(db), loadPostes(), loadComptes()]);
    await client.query('BEGIN');
    const before = await loadWritable(client, req.params.id, req.body.version);
    // Le poste ou le compte d'origine reste choisissable même s'il a été désactivé depuis.
    const fields = C.parseEcriture(req.body || {}, {
      postes: postes.filter(p => p.actif || p.id === before.poste_id),
      comptes: comptes.filter(c => c.actif || c.id === before.compte_id || c.id === before.compte_dest_id),
      editionIds: editions.list().map(e => e.id),
    });
    if (fields.sens !== before.sens) throw new Error('Le type d\'une écriture ne change pas : l\'annuler et en saisir une nouvelle.');
    if (before.reglement_iso) C.checkDateWritable(exercices, before.reglement_iso, 'Règlement d\'origine');
    const exercice = C.checkDates(exercices, fields);
    if (exercice.id !== before.exercice_id) throw new Error('La nouvelle date de pièce tombe dans un autre exercice : annuler cette écriture et la ressaisir.');
    if (req.file) stored = storeFile(req.file, await validateFile(req.file));
    // Pièce qui devient réglée (ou change de compte) sans rapprochement : même contrôle que le règlement.
    const dejaRapprochee = (await client.query('SELECT 1 FROM compta_rapprochements WHERE ecriture_id = $1', [before.id])).rows.length > 0;
    const banque = fields.date_reglement && !dejaRapprochee && (!before.reglement_iso || fields.compte_id !== before.compte_id)
      ? await mouvementBancaire(client, { compte: comptes.find(c => c.id === fields.compte_id), sens: fields.sens, montant: fields.montant, pieceIso: fields.date_piece, confirmer: estConfirme(req.body.confirmer) })
      : {};
    if (banque.confirmer) {
      await client.query('ROLLBACK');
      if (stored) removeFile(stored);
      return res.json({ confirmer: banque.confirmer });
    }

    const { rows } = await client.query(
      `UPDATE compta_ecritures
          SET poste_id = $2, compte_id = $3, compte_dest_id = $4, montant = $5, libelle = $6, tiers = $7, date_piece = $8, date_reglement = $9,
              date_echeance = $10, reference = $11, etiquette = $12, edition_id = $13, note = $14,
              justificatif_fichier = COALESCE($15, justificatif_fichier), justificatif_nom = COALESCE($16, justificatif_nom),
              version = version + 1, modifie_par_nom = $17, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [before.id, fields.poste_id, fields.compte_id, fields.compte_dest_id, fields.montant, fields.libelle, fields.tiers, fields.date_piece,
        fields.date_reglement, fields.date_echeance, fields.reference, fields.etiquette, fields.edition_id, fields.note,
        stored, req.file ? C.text(req.file.originalname, 200) : null, displayName(req.user)]
    );
    await insertHistorique(client, before.id, 'modification', displayName(req.user), C.snapshot(before), C.snapshot(rows[0]));
    if (banque.ligne) await rapprocherLigne(client, banque.ligne, before.id, displayName(req.user));
    // Rapprochée, puis modifiée sur ce qui la relie au mouvement : le rapprochement est défait
    if (dejaRapprochee && (!fields.date_reglement || fields.compte_id !== before.compte_id || fields.compte_dest_id !== before.compte_dest_id
        || Math.round(Number(fields.montant) * 100) !== Math.round(Number(before.montant) * 100))) {
      await B.liberer(client, before.id, displayName(req.user));
    }
    await client.query('COMMIT');
    // L'ancien justificatif est gardé sur le disque : l'historique peut y renvoyer en cas de contrôle.
    audit(req, 'compta_ecriture_modif', `Écriture #${before.id} « ${fields.libelle} », ${C.euro(fields.montant)}`);
    flash(res, 'updated');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (stored) removeFile(stored);
    userError(res, err, 'Modification écriture');
  } finally {
    client.release();
  }
});

// Justificatif seul (photo prise au téléphone, PDF) ajouté à une écriture, sans toucher au reste.
// Une photo est remise droite, réduite à 2000 px et réenregistrée en JPEG : plus légère, et sans les
// métadonnées du téléphone (lieu de la prise de vue).
router.post('/ecritures/:id(\\d+)/justificatif', isFinance, uploadJustificatif, async (req, res) => {
  let stored = null;
  const client = await db.connect();
  try {
    if (!req.file) throw new Error('Choisissez une photo ou un PDF.');
    const extension = await validateFile(req.file);
    let file = req.file;
    let ext = extension;
    if (extension !== '.pdf') {
      const buffer = await sharp(req.file.buffer).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
      file = { ...req.file, buffer };
      ext = '.jpg';
    }
    await client.query('BEGIN');
    const before = await loadWritable(client, req.params.id);
    stored = storeFile(file, ext);
    const nom = C.text(req.file.originalname, 200) || `justificatif${ext}`;
    const { rows } = await client.query(
      `UPDATE compta_ecritures SET justificatif_fichier = $2, justificatif_nom = $3, version = version + 1, modifie_par_nom = $4, updated_at = now()
        WHERE id = $1 RETURNING *`, [before.id, stored, ext === '.jpg' && !/\.jpe?g$/i.test(nom) ? `${nom.replace(/\.[^.]+$/, '')}.jpg` : nom, displayName(req.user)]);
    await insertHistorique(client, before.id, 'modification', displayName(req.user), C.snapshot(before), C.snapshot(rows[0]));
    await client.query('COMMIT');
    audit(req, 'compta_ecriture_modif', `Écriture #${before.id} : justificatif ajouté`);
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (stored) removeFile(stored);
    userError(res, err, 'Justificatif');
  } finally {
    client.release();
  }
});

// Période d'une cotisation (ex. une cotisation payée en retard, rattachée à la mauvaise année)
router.post('/ecritures/:id(\\d+)/periode', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const before = await loadWritable(client, req.params.id, req.body.version);
    const periode = C.text(req.body.periode, 20);
    if (!periode || !/^\d{4}-\d{2}$/.test(periode)) throw new Error('Période attendue sous la forme 2026-27.');
    const { rows } = await client.query(
      `UPDATE compta_ecritures SET periode_cotisation = $2::varchar, libelle = CASE WHEN libelle ~ '^Cotisation [0-9]{4}-[0-9]{2}' THEN regexp_replace(libelle, '^Cotisation [0-9]{4}-[0-9]{2}', 'Cotisation ' || $2::varchar) ELSE libelle END,
              version = version + 1, modifie_par_nom = $3, updated_at = now() WHERE id = $1 RETURNING *`,
      [before.id, periode, displayName(req.user)]
    );
    await insertHistorique(client, before.id, 'modification', displayName(req.user), C.snapshot(before), C.snapshot(rows[0]));
    await client.query('COMMIT');
    audit(req, 'compta_ecriture_modif', `Écriture #${before.id} : cotisation pour ${periode}`);
    flash(res, 'updated');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Période de cotisation');
  } finally {
    client.release();
  }
});

// Règlement rapide d'une pièce à payer ou à encaisser.
router.post('/ecritures/:id(\\d+)/regler', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    const [exercices, comptes] = await Promise.all([C.listExercices(db), loadComptes()]);
    await client.query('BEGIN');
    const before = await loadWritable(client, req.params.id, req.body.version);
    if (before.sens === 'virement' || before.reglement_iso) throw new Error('Cette écriture est déjà réglée.');
    const date = C.text(req.body.date_reglement, 10);
    const compteId = parseInt(req.body.compte_id, 10);
    if (!C.isRealDate(date)) throw new Error('Date de règlement invalide.');
    if (date > C.today()) throw new Error('Le règlement ne peut pas être daté dans le futur.');
    if (!comptes.some(c => c.id === compteId && c.actif)) throw new Error('Compte de règlement invalide.');
    C.checkDateWritable(exercices, date, 'Date de règlement');
    const compte = comptes.find(c => c.id === compteId);
    const banque = await mouvementBancaire(client, { compte, sens: before.sens, montant: before.montant, pieceIso: before.piece_iso, confirmer: estConfirme(req.body.confirmer) });
    if (banque.confirmer) {
      await client.query('ROLLBACK');
      return res.json({ confirmer: banque.confirmer });
    }
    const ligne = banque.ligne || null;
    if (ligne) C.checkDateWritable(exercices, ligne.date_iso, 'Date du mouvement bancaire');
    const reference = C.text(req.body.reference, 200) || before.reference;
    const { rows } = await client.query(
      `UPDATE compta_ecritures SET date_reglement = $2, compte_id = $3, reference = $4, version = version + 1, modifie_par_nom = $5, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [before.id, ligne ? ligne.date_iso : date, compteId, reference, displayName(req.user)]
    );
    await insertHistorique(client, before.id, 'reglement', displayName(req.user), C.snapshot(before), C.snapshot(rows[0]));
    if (ligne) await rapprocherLigne(client, ligne, before.id, displayName(req.user));
    await client.query('COMMIT');
    audit(req, 'compta_reglement', `Écriture #${before.id} réglée le ${C.frDate(ligne ? ligne.date_iso : date)}, ${C.euro(before.montant)}${ligne ? ', rapprochée de l\'extrait' : ''}`);
    res.json({ ok: true, rapprochee: !!ligne });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Règlement écriture');
  } finally {
    client.release();
  }
});

router.post('/ecritures/:id(\\d+)/annuler', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    const exercices = await C.listExercices(db);
    const motif = C.text(req.body.motif, 1000);
    if (!motif) throw new Error('Motif obligatoire.');
    await client.query('BEGIN');
    const before = await loadWritable(client, req.params.id, req.body.version);
    if (before.reglement_iso) C.checkDateWritable(exercices, before.reglement_iso, 'Date de règlement');
    const { rows } = await client.query(
      `UPDATE compta_ecritures SET annulee = true, motif_annulation = $2, annulee_par_nom = $3, annulee_at = now(),
              version = version + 1, modifie_par_nom = $3, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [before.id, motif, displayName(req.user)]
    );
    await insertHistorique(client, before.id, 'annulation', displayName(req.user), C.snapshot(before), C.snapshot(rows[0]));
    await B.liberer(client, before.id, displayName(req.user));
    await client.query('COMMIT');
    audit(req, 'compta_annulation', `Écriture #${before.id} « ${before.libelle} », motif : ${motif}`);
    flash(res, 'cancelled');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Annulation écriture');
  } finally {
    client.release();
  }
});

// ── Vue par édition ──

// Édition consultée : choisie dans la page, sinon la dernière consultée, sinon l'édition courante.
function selectedEdition(req) {
  const list = editions.list();
  const wanted = parseInt(req.query.edition, 10) || req.session.comptaEditionId;
  const edition = list.find(e => e.id === wanted) || list.find(e => e.courante) || list[0] || null;
  if (edition) req.session.comptaEditionId = edition.id;
  const previous = edition
    ? list.filter(e => e.annee < edition.annee).sort((a, b) => b.annee - a.annee || b.id - a.id)[0] || null
    : null;
  return { list, edition, previous };
}

function fmtEditionLine(l, withPrevious) {
  const ecart = C.round(l.total - l.budget);
  const variation = withPrevious && l.precedent ? Math.round(((l.total - l.precedent) / l.precedent) * 100) : null;
  return {
    ...l,
    regleFmt: C.euro(l.regle),
    aReglerFmt: l.a_regler ? C.euro(l.a_regler) : '',
    horsJournalFmt: l.hors_journal ? C.euro(l.hors_journal) : '',
    horsJournalValue: l.hors_journal ? l.hors_journal.toFixed(2).replace('.', ',') : '',
    totalFmt: C.euro(l.total),
    budgetFmt: l.budget ? C.euro(l.budget) : '—',
    budgetValue: l.budget ? l.budget.toFixed(2).replace('.', ',') : '',
    ecartFmt: l.budget ? `${ecart > 0 ? '+' : ''}${C.euro(ecart)}` : '—',
    ecartMauvais: l.budget > 0 && (l.sens === 'depense' ? ecart > 0 : ecart < 0),
    taux: l.budget > 0 ? Math.round((l.total / l.budget) * 100) : null,
    precedentFmt: withPrevious ? (l.precedent ? C.euro(l.precedent) : '—') : '',
    variationFmt: variation === null ? '' : `${variation > 0 ? '+' : ''}${variation} %`,
  };
}

const fmtTotals = (t, withPrevious) => ({
  ...t,
  regleFmt: C.euro(t.regle), aReglerFmt: C.euro(t.a_regler), horsJournalFmt: C.euro(t.hors_journal || 0), totalFmt: C.euro(t.total), budgetFmt: C.euro(t.budget),
  precedentFmt: withPrevious ? C.euro(t.precedent) : '', negatif: t.total < 0, budgetNegatif: t.budget < 0,
});

router.get('/edition', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    const { list, edition, previous } = selectedEdition(req);
    if (!edition) {
      return res.render('compta-edition.hbs', { hideNav: true, noIndex: true, pageTitle: 'Comptes par édition', tab: 'edition', editionView: true, vide: true });
    }
    await G.appliquerVariables(db, edition.id);
    const versionsList = await G.versions(db, edition.id);
    const reference = versionsList.find(v => v.reference) || null;
    const version = versionsList.find(v => v.id === parseInt(req.query.version, 10)) || reference;
    const [r, modules, freq, caissesList, lignesBudget] = await Promise.all([
      C.rapportEdition(db, edition.id, previous && previous.id, version && version.id),
      C.suiviModules(db, edition.id),
      G.frequentation(db, edition.id),
      G.caisses(db, edition.id),
      version ? G.lignesVersion(db, version.id) : {},
    ]);
    const withPrevious = !!previous;
    const suivi = presentSuivi(modules);
    // Seuil de rentabilité prévu (version de budget) et constaté (comptes et fréquentation de l'édition)
    const seuilPrevu = version ? G.seuil({ lignes: lignesBudget, postes: ctx.postes.map(p => ({ ...p, variable: (r.lignes.find(l => l.id === p.id) || {}).variable })), participants: version.participants }) : null;
    const seuilReel = G.seuil({ lignes: Object.fromEntries(r.lignes.map(l => [l.id, l.total])), postes: r.lignes, participants: freq.payants });
    const parPersonne = (montant, n) => (n ? C.euro(montant / n) : '—');
    const fmtSeuil = s => s && { ...s, recetteParPersonneFmt: C.euro(s.recetteParPersonne), coutParPersonneFmt: C.euro(s.coutParPersonne),
      margeParPersonneFmt: C.euro(s.margeParPersonne), aCouvrirFmt: C.euro(s.aCouvrir), fixesRFmt: C.euro(s.fixesR), fixesDFmt: C.euro(s.fixesD) };
    const posteTotal = code => (r.lignes.find(l => l.code === code) || { total: 0 }).total;
    const sponsoringCompta = posteTotal('R-SPON');
    const billetterieCompta = posteTotal('R-BILL');
    const shown = r.lignes.filter(l => l.actif || l.total || l.budget || l.precedent);
    const pieceLine = p => ({
      ...p, montantFmt: `${p.sens === 'depense' ? '−' : ''}${C.euro(p.montant)}`, dateFmt: C.frDate(p.date_piece),
      reglementFmt: C.frDate(p.date_reglement), echeanceFmt: C.frDate(p.date_echeance), echue: !p.date_reglement && p.date_echeance && p.date_echeance < C.today(),
    });
    res.render('compta-edition.hbs', {
      hideNav: true,
      noIndex: true,
      pageTitle: `Comptes · ${edition.nom}`,
      tab: 'edition',
      editionView: true,
      ...viewOptions(ctx),
      editionsPicker: list.map(e => ({ id: e.id, nom: e.nom, selected: e.id === edition.id })),
      edition: { ...edition, dateFmt: edition.date_event ? new Date(edition.date_event).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' }) : '' },
      previous,
      withPrevious,
      recettesLignes: shown.filter(l => l.sens === 'recette').map(l => fmtEditionLine(l, withPrevious)),
      depensesLignes: shown.filter(l => l.sens === 'depense').map(l => fmtEditionLine(l, withPrevious)),
      recettes: fmtTotals(r.recettes, withPrevious),
      depenses: fmtTotals(r.depenses, withPrevious),
      resultat: fmtTotals(r.resultat, withPrevious),
      pieces: r.pieces.map(pieceLine),
      aRegler: r.aRegler.map(pieceLine),
      sansJustificatif: r.sansJustificatif,
      exercicesCouverts: r.exercices.join(', '),
      hasBudget: r.recettes.budget > 0 || r.depenses.budget > 0,
      horsJournal: r.horsJournal,
      noteHorsJournal: (r.lignes.find(l => l.note_hors_journal) || {}).note_hors_journal || '',
      colonnes: 6 + (r.horsJournal ? 1 : 0) + (withPrevious ? 2 : 0),
      suivi,
      resteARecevoirFmt: C.euro(r.recettes.a_regler + modules.sponsors.accord + modules.demandes.totalARecevoir),
      resteAPayerFmt: C.euro(r.depenses.a_regler + modules.notes.totalARembourser),
      creancesComptaFmt: C.euro(r.recettes.a_regler),
      dettesComptaFmt: C.euro(r.depenses.a_regler),
      sponsoringComptaFmt: C.euro(sponsoringCompta),
      retroFmt: posteTotal('D-RETR') ? C.euro(posteTotal('D-RETR')) : null,
      sponsoringNetFmt: C.euro(C.round(sponsoringCompta - posteTotal('D-RETR'))),
      ecartSponsoring: modules.sponsors.paye !== sponsoringCompta ? C.euro(C.round(modules.sponsors.paye - sponsoringCompta)) : null,
      billetterieComptaFmt: C.euro(billetterieCompta),
      versions: versionsList.map(v => ({ ...v, simulation: undefined, simulee: !!v.simulation, selected: version && v.id === version.id, recettesFmt: C.euro(v.recettes), depensesFmt: C.euro(v.depenses),
        resultatFmt: C.euro(v.resultat), negatif: v.resultat < 0 })),
      version,
      versionNonReference: version && !version.reference,
      frequentation: { ...freq, lignes: freq.lignes },
      ratios: {
        entrees: parPersonne((r.lignes.find(l => l.code === 'R-BILL') || { total: 0 }).total, freq.payants),
        bar: parPersonne((r.lignes.find(l => l.code === 'R-BAR') || { total: 0 }).total, freq.total),
        depenses: parPersonne(r.depenses.total, freq.total),
        resultat: parPersonne(r.resultat.total, freq.total),
      },
      seuilPrevu: fmtSeuil(seuilPrevu),
      seuilReel: freq.payants ? fmtSeuil(seuilReel) : null,
      caisses: caissesList.map(k => ({ ...k, ventesFmt: k.ventes === null ? '—' : C.euro(k.ventes), cloturee: k.statut === 'cloturee' })),
    });
  } catch (err) { next(err); }
});

router.post('/edition/budget', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    const edition = editions.list().find(e => e.id === parseInt(req.body.edition_id, 10));
    if (!edition) throw new Error('Édition introuvable.');
    const postes = await loadPostes();
    const montants = req.body.montants && typeof req.body.montants === 'object' ? req.body.montants : {};
    const lines = [];
    for (const [id, raw] of Object.entries(montants)) {
      const poste = postes.find(p => p.id === parseInt(id, 10));
      if (!poste) continue;
      const value = String(raw).trim() === '' ? '0.00' : C.parseAmount(raw, { allowZero: true });
      if (value === null) throw new Error(`Montant invalide pour « ${poste.libelle} ».`);
      lines.push([poste.id, value]);
    }
    // Montants par participant imposés (postes variables) : vide = celui de l'édition précédente
    const parPersonne = req.body.par_personne && typeof req.body.par_personne === 'object' ? req.body.par_personne : {};
    const imposes = new Map();
    for (const [id, raw] of Object.entries(parPersonne)) {
      const poste = postes.find(p => p.id === parseInt(id, 10) && p.variable);
      if (!poste) continue;
      if (String(raw ?? '').trim() === '') { imposes.set(poste.id, null); continue; }
      const value = C.parseAmount(raw, { allowZero: true });
      if (value === null) throw new Error(`Montant par participant invalide pour « ${poste.libelle} ».`);
      imposes.set(poste.id, value);
    }
    let participants;
    if (req.body.participants !== undefined) {
      const raw = String(req.body.participants ?? '').trim();
      participants = raw === '' ? null : parseInt(raw, 10);
      if (participants !== null && (!Number.isInteger(participants) || participants < 0 || String(participants) !== raw)) throw new Error('Nombre de participants invalide.');
    }
    await client.query('BEGIN');
    // Version modifiée : celle choisie dans la page, sinon la version de référence (créée au besoin)
    let versionId = parseInt(req.body.version_id, 10) || null;
    if (versionId) {
      const ok = await client.query('SELECT 1 FROM compta_budget_versions WHERE id = $1 AND edition_id = $2', [versionId, edition.id]);
      if (!ok.rows.length) throw new Error('Version de budget introuvable.');
    } else {
      versionId = await G.referenceId(client, edition.id, { creer: true });
    }
    const verrou = (await client.query('SELECT nom, verrouillee FROM compta_budget_versions WHERE id = $1', [versionId])).rows[0];
    if (verrou && verrou.verrouillee) throw new Error(`La version « ${verrou.nom} » est verrouillée : la déverrouiller, ou en créer une copie, pour la modifier.`);
    if (participants !== undefined) await client.query('UPDATE compta_budget_versions SET participants = $2 WHERE id = $1', [versionId, participants]);
    if (req.body.auto_variables !== undefined) {
      await client.query('UPDATE compta_budget_versions SET auto_variables = $2 WHERE id = $1', [versionId, req.body.auto_variables === true || req.body.auto_variables === 'true']);
    }
    for (const [posteId, value] of lines) {
      await client.query(
        `INSERT INTO compta_budget_lignes (version_id, poste_id, montant) VALUES ($1, $2, $3)
         ON CONFLICT (version_id, poste_id) DO UPDATE SET montant = EXCLUDED.montant`,
        [versionId, posteId, value]
      );
    }
    for (const [posteId, pp] of imposes) {
      await client.query(
        `INSERT INTO compta_budget_lignes (version_id, poste_id, montant, par_personne) VALUES ($1, $2, 0, $3)
         ON CONFLICT (version_id, poste_id) DO UPDATE SET par_personne = EXCLUDED.par_personne`,
        [versionId, posteId, pp]
      );
    }
    await client.query('COMMIT');
    await G.appliquerVariables(db, edition.id, versionId);
    audit(req, 'compta_budget_edition', `Budget « ${edition.nom} » (${lines.length} postes)`);
    flash(res, 'budget');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Budget édition');
  } finally {
    client.release();
  }
});

// Montants hors journal d'une édition, par poste (édition antérieure à la comptabilité du site, ou
// argent passé par des avances et du liquide sans toucher le compte de l'ASBL).
router.post('/edition/hors-journal', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    const edition = editions.list().find(e => e.id === parseInt(req.body.edition_id, 10));
    if (!edition) throw new Error('Édition introuvable.');
    const postes = await loadPostes();
    const montants = req.body.montants && typeof req.body.montants === 'object' ? req.body.montants : {};
    const note = C.text(req.body.note, 1000) || null;
    const lines = [];
    for (const [id, raw] of Object.entries(montants)) {
      const poste = postes.find(p => p.id === parseInt(id, 10));
      if (!poste) continue;
      const value = String(raw).trim() === '' ? '0.00' : C.parseAmount(raw, { allowZero: true });
      if (value === null) throw new Error(`Montant invalide pour « ${poste.libelle} ».`);
      lines.push([poste.id, value]);
    }
    await client.query('BEGIN');
    for (const [posteId, value] of lines) {
      await client.query(
        `INSERT INTO compta_edition_hors_journal (edition_id, poste_id, montant, note) VALUES ($1, $2, $3, $4)
         ON CONFLICT (edition_id, poste_id) DO UPDATE SET montant = EXCLUDED.montant, note = EXCLUDED.note`,
        [edition.id, posteId, value, note]
      );
    }
    await client.query('DELETE FROM compta_edition_hors_journal WHERE edition_id = $1 AND montant = 0', [edition.id]);
    await client.query('COMMIT');
    audit(req, 'compta_hors_journal', `Montants hors journal « ${edition.nom} » (${lines.length} postes)`);
    flash(res, 'saved');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Hors journal édition');
  } finally {
    client.release();
  }
});

router.get('/edition/export', isFinance, async (req, res) => {
  try {
    const { edition, previous } = selectedEdition(req);
    if (!edition) return res.redirect('/admin/comptabilite/edition');
    const [r, modules] = await Promise.all([C.rapportEdition(db, edition.id, previous && previous.id), C.suiviModules(db, edition.id)]);
    const workbook = buildEditionWorkbook({ edition, previous, rapport: r, modules });
    audit(req, 'export', `Comptes de l'édition « ${edition.nom} » (${r.pieces.length} pièces)`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_comptes_edition_${edition.annee}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('❌ Export édition:', err.message);
    errorLog.record('internal', `Export édition — ${err.message || err}`, req.originalUrl);
    if (res.headersSent) return res.destroy();
    res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Budget : par édition, en versions (budget initial, révisé, scénarios) ──

router.get('/budget', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    const { list, edition } = selectedEdition(req);
    const base = { hideNav: true, noIndex: true, pageTitle: 'Budget', tab: 'budget', editionView: true, pickerAction: '/admin/comptabilite/budget' };
    if (!edition) return res.render('compta-budget.hbs', { ...base, vide: true });
    await G.appliquerVariables(db, edition.id);
    const [versionsList, base2] = await Promise.all([G.versions(db, edition.id), G.tauxParPersonne(db, edition.id)]);
    const version = versionsList.find(v => v.id === parseInt(req.query.version, 10)) || versionsList.find(v => v.reference) || null;
    const r = await C.rapportEdition(db, edition.id, null, version && version.id);
    const imposes = version ? Object.fromEntries((await db.query(
      'SELECT poste_id, par_personne::float AS pp FROM compta_budget_lignes WHERE version_id = $1 AND par_personne IS NOT NULL', [version.id])).rows.map(x => [x.poste_id, x.pp])) : {};
    const fr = v => (v === undefined || v === null ? '' : v.toFixed(2).replace('.', ','));
    const line = l => ({
      ...l, budgetValue: l.budget ? l.budget.toFixed(2).replace('.', ',') : '', totalFmt: l.total ? C.euro(l.total) : '—',
      tauxPrecedent: base2.taux[l.id], tauxPrecedentValue: fr(base2.taux[l.id]), tauxPrecedentFmt: base2.taux[l.id] !== undefined ? C.euro(base2.taux[l.id]) : '',
      parPersonneValue: fr(imposes[l.id]),
    });
    const shown = r.lignes.filter(l => l.actif || l.budget || l.total);
    // Version exportée du simulateur : hypothèses et résultat gardés avec elle
    let simulation = null;
    if (version && version.simulation && version.simulation.resume) {
      const z = version.simulation.resume;
      const pct = n => `${String(Math.round((n || 0) * 10) / 10).replace('.', ',')} %`;
      simulation = {
        exporteLe: version.simulation.exporte_le ? new Date(version.simulation.exporte_le).toLocaleString('fr-BE', { timeZone: C.TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '',
        exportePar: version.simulation.exporte_par || '',
        hypotheses: [
          ['Billets payés', String(z.payants)],
          ['Taux de présence', `${pct(z.presence)} (${z.personnes} personnes présentes, invités compris)`],
          ['Invités et bénévoles qui consomment', String(z.invites)],
          ['Prix moyen d\'entrée', C.euro(z.prix)],
          ['Boissons vendues par présent', `${C.euro(z.bar)} · achats ${pct(z.coutBar)} des ventes`],
          ['Nourriture vendue par présent', `${C.euro(z.resto)} · achats ${pct(z.coutResto)} des ventes`],
          ['Cotisations', `${z.membres} membres × ${C.euro(z.cotisation)}`],
        ].map(([label, valeur]) => ({ label, valeur })),
        libres: (version.simulation.libres || []).map(l => ({ ...l, montantFmt: C.euro(l.montant), sensLabel: l.sens === 'recette' ? 'Autres recettes' : 'Autres dépenses' })),
        dettes: (z.dettes || []).map(d => ({ nom: d.nom, montantFmt: C.euro(d.montant) })),
        totalDettesFmt: C.euro(z.totalDettes), tresorerieFmt: C.euro(z.tresorerie), reserveFmt: C.euro(z.reserve), reserve: z.reserve > 0,
        resultatFmt: C.euro(z.resultat), resultatNegatif: z.resultat < 0,
        objectifFmt: C.euro(z.objectif), resteFmt: C.euro(z.reste), resteNegatif: z.reste < 0,
      };
    }
    const suivi = version ? await S.suiviBudget(db, edition.id, version.id) : null;
    const pctFmt = n => (n === null || n === undefined ? '—' : `${String(n).replace('.', ',')} %`);
    const fmtSuivi = l => ({ ...l, budgetFmt: C.euro(l.budget), realiseFmt: C.euro(l.realise), resteFmt: C.euro(l.reste), pctFmt: l.budget ? pctFmt(l.pct) : 'hors budget',
      depasse: l.etat === 'depasse' || l.etat === 'hors_budget', proche: l.etat === 'proche', atteint: l.etat === 'atteint', resteNeg: l.reste < 0 });
    res.render('compta-budget.hbs', {
      ...base,
      suivi: suivi && {
        seuil: suivi.seuil,
        recettes: suivi.recettes.lignes.map(fmtSuivi), depenses: suivi.depenses.lignes.map(fmtSuivi),
        tr: { budgetFmt: C.euro(suivi.recettes.budget), realiseFmt: C.euro(suivi.recettes.realise), resteFmt: C.euro(suivi.recettes.reste), pctFmt: pctFmt(suivi.recettes.pct) },
        td: { budgetFmt: C.euro(suivi.depenses.budget), realiseFmt: C.euro(suivi.depenses.realise), resteFmt: C.euro(suivi.depenses.reste), pctFmt: pctFmt(suivi.depenses.pct) },
        resultatBudgetFmt: C.euro(suivi.resultat.budget), resultatRealiseFmt: C.euro(suivi.resultat.realise), resultatNeg: suivi.resultat.realise < 0,
        nbProches: suivi.proches.length, nbDepasses: suivi.depasses.length,
      },
      ...viewOptions(ctx),
      editionsPicker: list.map(e => ({ id: e.id, nom: e.nom, selected: e.id === edition.id })),
      edition: { ...edition, dateFmt: edition.date_event ? new Date(edition.date_event).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' }) : '' },
      versions: versionsList.map(v => ({ ...v, simulation: undefined, simulee: !!v.simulation, selected: version && v.id === version.id, recettesFmt: C.euro(v.recettes), depensesFmt: C.euro(v.depenses),
        resultatFmt: C.euro(v.resultat), negatif: v.resultat < 0 })),
      version: version && { ...version, simulation: undefined },
      simulation,
      verrouillee: !!(version && version.verrouillee),
      precedent: base2.precedent,
      calcul: !!(version ? version.auto_variables : true),
      recettes: shown.filter(l => l.sens === 'recette').map(line),
      depenses: shown.filter(l => l.sens === 'depense').map(line),
      totaux: { recettesFmt: C.euro(r.recettes.total), depensesFmt: C.euro(r.depenses.total), resultatFmt: C.euro(r.resultat.total), negatif: r.resultat.total < 0 },
    });
  } catch (err) { next(err); }
});

// ── Simulateur de budget ──
// Une simulation par édition, partagée par l'équipe : affluence, prix, recettes, dépenses et dettes
// réglables, au départ des comptes de l'édition précédente. Enregistrée dans compta_parametres.

router.get('/simulateur', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    const list = editions.list();
    const courante = list.find(e => e.courante);
    // Par défaut : la prochaine édition après la courante, sinon la courante
    const suivante = courante && list.filter(e => e.annee > courante.annee).sort((a, b) => a.annee - b.annee)[0];
    const wanted = parseInt(req.query.edition, 10) || req.session.comptaSimEditionId;
    const edition = list.find(e => e.id === wanted) || suivante || courante || list[0] || null;
    const base = { hideNav: true, noIndex: true, pageTitle: 'Simulateur de budget', tab: 'simulateur', editionView: true, pickerAction: '/admin/comptabilite/simulateur' };
    if (!edition) return res.render('compta-simulateur.hbs', { ...base, vide: true });
    req.session.comptaSimEditionId = edition.id;
    const [base2, etat, versionsList] = await Promise.all([G.simulateurBase(db, edition.id), G.simulateur(db, edition.id), G.versions(db, edition.id)]);
    const exports = versionsList.filter(v => v.simulation).map(v => ({
      id: v.id, nom: v.nom, reference: v.reference, verrouillee: v.verrouillee, resultatFmt: C.euro(v.resultat), negatif: v.resultat < 0,
      exporteLe: v.simulation.exporte_le ? new Date(v.simulation.exporte_le).toLocaleString('fr-BE', { timeZone: C.TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '',
      etat: JSON.stringify(v.simulation.etat || null),
    }));
    res.render('compta-simulateur.hbs', {
      ...base,
      ...viewOptions(ctx),
      editionsPicker: list.map(e => ({ id: e.id, nom: e.nom, selected: e.id === edition.id })),
      edition: { ...edition, dateFmt: edition.date_event ? new Date(edition.date_event).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' }) : '' },
      anneePrec: base2.precedent ? base2.precedent.annee : edition.annee - 1,
      precedentNom: base2.precedent ? base2.precedent.nom : null,
      precedentId: base2.precedent ? base2.precedent.id : null,
      arretFmt: C.frDate(base2.arret),
      exports,
      aReference: versionsList.some(v => v.reference),
      nomExport: `Simulation du ${C.frDate(C.today())}`,
      simData: {
        editionId: edition.id,
        annee: edition.annee,
        precedent: base2.precedent ? { id: base2.precedent.id, nom: base2.precedent.nom, annee: base2.precedent.annee } : null,
        ref: base2.ref, postes: base2.postes, dettes: base2.dettes,
        tresorerie: base2.tresorerie, tresorerieDetail: base2.tresorerieDetail, cotisations: base2.cotisations,
        etat: etat || base2.defaut, defaut: base2.defaut, enregistre: !!etat,
        exports: exports.map(x => ({ id: x.id, nom: x.nom, etat: x.etat })),
      },
    });
  } catch (err) { next(err); }
});

router.post('/simulateur', isFinance, async (req, res) => {
  try {
    const edition = editions.list().find(e => e.id === parseInt(req.body.edition_id, 10));
    if (!edition) throw new Error('Édition introuvable.');
    const cle = `simulateur_${edition.id}`;
    if (req.body.reinitialiser) {
      await db.query('DELETE FROM compta_parametres WHERE cle = $1', [cle]);
      audit(req, 'compta_simulateur', `Simulation « ${edition.nom} » réinitialisée`);
      return res.json({ ok: true });
    }
    const etat = G.simulateurValide(req.body.etat);
    await G.setParametre(db, cle, JSON.stringify(etat));
    res.json({ ok: true });
  } catch (err) {
    userError(res, err, 'Simulateur');
  }
});

// Export de la simulation dans le budget : nouvelle version (de référence et verrouillée au choix)
router.post('/simulateur/exporter', isFinance, async (req, res) => {
  try {
    const edition = editions.list().find(e => e.id === parseInt(req.body.edition_id, 10));
    if (!edition) throw new Error('Édition introuvable.');
    const nom = C.text(req.body.nom, 120);
    if (!nom) throw new Error('Nom de la version obligatoire.');
    const etat = G.simulateurValide(req.body.etat);
    await G.setParametre(db, `simulateur_${edition.id}`, JSON.stringify(etat));
    const vrai = v => v === true || v === 'true' || v === 'on';
    const r = await G.exporterSimulation(db, { editionId: edition.id, etat, nom, reference: vrai(req.body.reference), verrouiller: vrai(req.body.verrouiller), auteur: displayName(req.user) });
    audit(req, 'compta_budget_version', `${edition.nom} : simulation exportée dans le budget « ${nom} » (résultat ${C.euro(r.resume.resultat)})${vrai(req.body.verrouiller) ? ', verrouillée' : ''}${vrai(req.body.reference) ? ', de référence' : ''}`);
    res.json({ ok: true, id: r.id, resultat: r.resume.resultat });
  } catch (err) {
    userError(res, err, 'Export du simulateur');
  }
});

// Reprendre dans le simulateur les hypothèses d'une version exportée
router.post('/simulateur/reprendre', isFinance, async (req, res) => {
  try {
    const v = (await db.query('SELECT id, edition_id, nom, simulation FROM compta_budget_versions WHERE id = $1', [parseInt(req.body.version_id, 10)])).rows[0];
    if (!v || !v.simulation || !v.simulation.etat) throw new Error('Cette version ne vient pas du simulateur.');
    await G.setParametre(db, `simulateur_${v.edition_id}`, JSON.stringify(G.simulateurValide(v.simulation.etat)));
    audit(req, 'compta_simulateur', `Hypothèses de « ${v.nom} » reprises dans le simulateur`);
    res.json({ ok: true, edition_id: v.edition_id });
  } catch (err) {
    userError(res, err, 'Simulateur');
  }
});

// ── Paramètres ──

router.get('/parametres', isFinance, async (req, res, next) => {
  try {
    const ctx = await context(req);
    const usage = await db.query(
      `SELECT 'p' AS k, poste_id AS id, COUNT(*)::int AS n FROM compta_ecritures WHERE poste_id IS NOT NULL GROUP BY poste_id
       UNION ALL SELECT 'c', compte_id, COUNT(*)::int FROM compta_ecritures WHERE compte_id IS NOT NULL GROUP BY compte_id
       UNION ALL SELECT 'c', compte_dest_id, COUNT(*)::int FROM compta_ecritures WHERE compte_dest_id IS NOT NULL GROUP BY compte_dest_id
       UNION ALL SELECT 'x', exercice_id, COUNT(*)::int FROM compta_ecritures GROUP BY exercice_id`
    );
    const count = (k, id) => usage.rows.filter(u => u.k === k && u.id === id).reduce((t, u) => t + u.n, 0);
    let soldes = [];
    let precedent = null;
    if (ctx.exercice) {
      const { rows } = await db.query('SELECT compte_id, montant::float AS montant FROM compta_soldes_ouverture WHERE exercice_id = $1', [ctx.exercice.id]);
      soldes = ctx.comptes.filter(c => c.actif || rows.some(r => r.compte_id === c.id)).map(c => {
        const found = rows.find(r => r.compte_id === c.id);
        return { ...c, valeur: found ? found.montant.toFixed(2).replace('.', ',') : '' };
      });
      precedent = ctx.exercices.find(e => e.fin === C.shiftDate(ctx.exercice.debut, -1)) || null;
    }
    const last = ctx.exercices[0];
    const nextDebut = last ? C.shiftDate(last.fin, 1) : C.today();
    const nextFin = C.addYearsMinusDay(nextDebut, 1);
    const groupPostes = sens => ctx.postes.filter(p => p.sens === sens).map(p => ({
      ...p,
      rubriqueLabel: C.RUBRIQUES[p.rubrique].label,
      utilise: count('p', p.id),
      rubriques: Object.entries(C.RUBRIQUES).filter(([, r]) => r.sens === p.sens).map(([key, r]) => ({ key, label: r.label, selected: key === p.rubrique })),
    }));
    let ignores = 0;
    try { ignores = Object.values(JSON.parse(await G.parametre(db, 'reprise_ignores', '{}'))).reduce((t, l) => t + (Array.isArray(l) ? l.length : 0), 0); } catch { ignores = 0; }
    res.render('compta-parametres.hbs', {
      repriseIgnores: ignores,
      hideNav: true,
      noIndex: true,
      pageTitle: 'Paramètres comptables',
      tab: 'parametres',
      ...viewOptions(ctx),
      exercice: exerciceView(ctx.exercice),
      isAdmin: !!req.user.is_admin,
      exercicesListe: ctx.exercices.map(e => ({
        ...e, periode: `${C.frDate(e.debut)} – ${C.frDate(e.fin)}`, cloture: e.statut === 'cloture', ecritures: count('x', e.id),
      })),
      nextDebut,
      nextFin,
      nextCode: `${nextDebut.slice(0, 4)}-${nextFin.slice(2, 4)}`,
      comptesListe: ctx.comptes.map(c => ({
        ...c, typeLabel: C.TYPES_COMPTE[c.type], ibanFmt: formatIban(c.iban), utilise: count('c', c.id),
        types: Object.entries(C.TYPES_COMPTE).map(([key, label]) => ({ key, label, selected: key === c.type })),
      })),
      typesCompte: Object.entries(C.TYPES_COMPTE).map(([key, label]) => ({ key, label })),
      postesRecettes: groupPostes('recette'),
      postesDepenses: groupPostes('depense'),
      rubriquesRecettes: Object.entries(C.RUBRIQUES).filter(([, r]) => r.sens === 'recette').map(([key, r]) => ({ key, label: r.label })),
      rubriquesDepenses: Object.entries(C.RUBRIQUES).filter(([, r]) => r.sens === 'depense').map(([key, r]) => ({ key, label: r.label })),
      soldes,
      precedent,
      soldesModifiables: ctx.exercice && ctx.exercice.statut === 'ouvert',
      gestion: {
        seuil_tresorerie: await G.parametre(db, 'seuil_tresorerie', '200'),
        cotisation_montant: await G.parametre(db, 'cotisation_montant', '12'),
        alerte_sponsor_jours: await G.parametre(db, 'alerte_sponsor_jours', '30'),
        alerte_budget_pct: await G.parametre(db, 'alerte_budget_pct', '80'),
      },
      postesVariables: ctx.postes.filter(p => p.actif || p.variable),
    });
  } catch (err) { next(err); }
});

function parseCompte(body) {
  const fields = {
    nom: C.text(body.nom, 120),
    type: body.type,
    iban: normalizeIban(C.text(body.iban, 50)) || null,
  };
  if (!fields.nom) throw new Error('Nom du compte obligatoire.');
  if (!C.TYPES_COMPTE[fields.type]) throw new Error('Type de compte invalide.');
  if (fields.iban && !isValidIban(fields.iban)) throw new Error('IBAN invalide.');
  return fields;
}

const duplicate = err => err.code === '23505';

router.post('/parametres/comptes', isFinance, async (req, res) => {
  try {
    const fields = parseCompte(req.body || {});
    await db.query(
      'INSERT INTO compta_comptes (nom, type, iban, ordre) VALUES ($1, $2, $3, (SELECT COALESCE(MAX(ordre), 0) + 1 FROM compta_comptes))',
      [fields.nom, fields.type, fields.iban]
    );
    audit(req, 'compta_compte', `Compte créé : ${fields.nom}`);
    flash(res, 'saved');
  } catch (err) {
    if (duplicate(err)) return res.status(400).json({ error: 'Un compte porte déjà ce nom.' });
    userError(res, err, 'Création compte');
  }
});

router.post('/parametres/comptes/:id(\\d+)', isFinance, async (req, res) => {
  try {
    const fields = parseCompte(req.body || {});
    const actif = req.body.actif === true || req.body.actif === 'on' || req.body.actif === 'true';
    const { rowCount } = await db.query(
      'UPDATE compta_comptes SET nom = $2, type = $3, iban = $4, actif = $5 WHERE id = $1',
      [req.params.id, fields.nom, fields.type, fields.iban, actif]
    );
    if (!rowCount) return res.status(404).json({ error: 'Compte introuvable.' });
    audit(req, 'compta_compte', `Compte modifié : ${fields.nom}${actif ? '' : ' (désactivé)'}`);
    flash(res, 'saved');
  } catch (err) {
    if (duplicate(err)) return res.status(400).json({ error: 'Un compte porte déjà ce nom.' });
    userError(res, err, 'Modification compte');
  }
});

router.post('/parametres/postes', isFinance, async (req, res) => {
  try {
    const libelle = C.text(req.body.libelle, 120);
    const sens = req.body.sens;
    const rubrique = req.body.rubrique;
    if (!libelle) throw new Error('Libellé du poste obligatoire.');
    if (sens !== 'recette' && sens !== 'depense') throw new Error('Type de poste invalide.');
    if (!C.RUBRIQUES[rubrique] || C.RUBRIQUES[rubrique].sens !== sens) throw new Error('Rubrique invalide pour ce type de poste.');
    const prefix = sens === 'recette' ? 'R' : 'D';
    // Code stable et unique, sans saisie : le préfixe et le premier numéro libre.
    const { rows } = await db.query(
      `SELECT COALESCE(MAX(substring(code from '^[RD]-(\\d+)$')::int), 0) + 1 AS n FROM compta_postes`
    );
    const code = `${prefix}-${String(rows[0].n).padStart(3, '0')}`;
    await db.query(
      `INSERT INTO compta_postes (code, libelle, sens, rubrique, ordre)
       VALUES ($1, $2, $3::varchar, $4, (SELECT COALESCE(MAX(ordre), 0) + 10 FROM compta_postes WHERE sens = $3::varchar))`,
      [code, libelle, sens, rubrique]
    );
    audit(req, 'compta_poste', `Poste créé : ${libelle} (${C.SENS[sens].toLowerCase()})`);
    flash(res, 'saved');
  } catch (err) {
    userError(res, err, 'Création poste');
  }
});

router.post('/parametres/postes/:id(\\d+)', isFinance, async (req, res) => {
  try {
    const libelle = C.text(req.body.libelle, 120);
    const rubrique = req.body.rubrique;
    const actif = req.body.actif === true || req.body.actif === 'on' || req.body.actif === 'true';
    if (!libelle) throw new Error('Libellé du poste obligatoire.');
    const { rows } = await db.query('SELECT sens FROM compta_postes WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Poste introuvable.' });
    if (!C.RUBRIQUES[rubrique] || C.RUBRIQUES[rubrique].sens !== rows[0].sens) throw new Error('Rubrique invalide pour ce type de poste.');
    await db.query('UPDATE compta_postes SET libelle = $2, rubrique = $3, actif = $4 WHERE id = $1', [req.params.id, libelle, rubrique, actif]);
    audit(req, 'compta_poste', `Poste modifié : ${libelle}${actif ? '' : ' (désactivé)'}`);
    flash(res, 'saved');
  } catch (err) {
    userError(res, err, 'Modification poste');
  }
});

router.post('/parametres/soldes', isFinance, async (req, res) => {
  const client = await db.connect();
  try {
    const exercices = await C.listExercices(db);
    const exercice = exercices.find(e => e.id === parseInt(req.body.exercice_id, 10));
    if (!exercice) throw new Error('Exercice introuvable.');
    if (exercice.statut === 'cloture') throw new Error('L\'exercice est clôturé : ses soldes d\'ouverture ne changent plus.');
    const comptes = await loadComptes();
    let lines = [];
    if (req.body.reprendre) {
      // Soldes de clôture de l'exercice qui se termine la veille.
      const precedent = exercices.find(e => e.fin === C.shiftDate(exercice.debut, -1));
      if (!precedent) throw new Error('Aucun exercice ne se termine la veille de celui-ci.');
      const soldes = await C.soldesComptes(db, precedent, precedent.fin);
      lines = soldes.map(s => [s.id, s.solde.toFixed(2)]);
    } else {
      const montants = req.body.montants && typeof req.body.montants === 'object' ? req.body.montants : {};
      for (const [id, raw] of Object.entries(montants)) {
        const compte = comptes.find(c => c.id === parseInt(id, 10));
        if (!compte) continue;
        const value = String(raw).trim() === '' ? '0.00' : C.parseAmount(raw, { allowZero: true, allowNegative: true });
        if (value === null) throw new Error(`Solde invalide pour « ${compte.nom} ».`);
        lines.push([compte.id, value]);
      }
    }
    await client.query('BEGIN');
    for (const [compteId, value] of lines) {
      await client.query(
        `INSERT INTO compta_soldes_ouverture (exercice_id, compte_id, montant) VALUES ($1, $2, $3)
         ON CONFLICT (exercice_id, compte_id) DO UPDATE SET montant = EXCLUDED.montant`,
        [exercice.id, compteId, value]
      );
    }
    await client.query('COMMIT');
    audit(req, 'compta_soldes', `Soldes d'ouverture « ${exercice.libelle} »${req.body.reprendre ? ' repris de l\'exercice précédent' : ''}`);
    flash(res, 'saved');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    userError(res, err, 'Soldes d\'ouverture');
  } finally {
    client.release();
  }
});

// Deux exercices ne se chevauchent jamais : une date appartient à un seul exercice.
async function checkPeriode(debut, fin, exceptId) {
  if (!C.isRealDate(debut) || !C.isRealDate(fin)) throw new Error('Dates de l\'exercice invalides.');
  if (fin <= debut) throw new Error('La fin de l\'exercice doit suivre son début.');
  if (fin > C.addYearsMinusDay(debut, 2)) throw new Error('Un exercice ne dépasse pas 24 mois.');
  const { rows } = await db.query(
    'SELECT libelle FROM compta_exercices WHERE id <> $3 AND debut <= $2 AND fin >= $1 LIMIT 1',
    [debut, fin, exceptId || 0]
  );
  if (rows.length) throw new Error(`Ces dates chevauchent l'exercice « ${rows[0].libelle} ».`);
}

router.post('/parametres/exercices', isFinance, async (req, res) => {
  try {
    const code = C.text(req.body.code, 20);
    const libelle = C.text(req.body.libelle, 120);
    const debut = C.text(req.body.debut, 10);
    const fin = C.text(req.body.fin, 10);
    if (!code || !/^[\w-]+$/.test(code)) throw new Error('Code invalide : lettres, chiffres et tirets.');
    if (!libelle) throw new Error('Libellé obligatoire.');
    await checkPeriode(debut, fin);
    const { rows } = await db.query(
      'INSERT INTO compta_exercices (code, libelle, debut, fin) VALUES ($1, $2, $3, $4) RETURNING id',
      [code, libelle, debut, fin]
    );
    audit(req, 'compta_exercice', `Exercice créé : ${libelle} (${C.frDate(debut)} – ${C.frDate(fin)})`);
    req.session.comptaExerciceId = rows[0].id;
    flash(res, 'saved');
  } catch (err) {
    if (duplicate(err)) return res.status(400).json({ error: 'Ce code d\'exercice existe déjà.' });
    userError(res, err, 'Création exercice');
  }
});

router.post('/parametres/exercices/:id(\\d+)', isFinance, async (req, res) => {
  try {
    const libelle = C.text(req.body.libelle, 120);
    const debut = C.text(req.body.debut, 10);
    const fin = C.text(req.body.fin, 10);
    if (!libelle) throw new Error('Libellé obligatoire.');
    const { rows } = await db.query(`${C.EXERCICE_SELECT} WHERE id = $1`, [req.params.id]);
    const exercice = rows[0];
    if (!exercice) return res.status(404).json({ error: 'Exercice introuvable.' });
    if (exercice.statut === 'cloture') throw new Error('Un exercice clôturé ne se modifie plus.');
    await checkPeriode(debut, fin, exercice.id);
    const outside = await db.query(
      `SELECT COUNT(*)::int AS n FROM compta_ecritures
        WHERE (exercice_id = $1 AND date_piece NOT BETWEEN $2 AND $3)
           OR (exercice_id <> $1 AND date_piece BETWEEN $2 AND $3)`,
      [exercice.id, debut, fin]
    );
    if (outside.rows[0].n) throw new Error(`${outside.rows[0].n} écriture(s) changeraient d'exercice avec ces dates. Corriger leurs dates d'abord.`);
    await db.query('UPDATE compta_exercices SET libelle = $2, debut = $3, fin = $4 WHERE id = $1', [exercice.id, libelle, debut, fin]);
    audit(req, 'compta_exercice', `Exercice modifié : ${libelle} (${C.frDate(debut)} – ${C.frDate(fin)})`);
    flash(res, 'saved');
  } catch (err) {
    userError(res, err, 'Modification exercice');
  }
});

// Clôture : plus aucune écriture ne se crée, ne se modifie ni ne s'annule dans l'exercice.
router.post('/parametres/exercices/:id(\\d+)/cloturer', isFinance, recentAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `UPDATE compta_exercices SET statut = 'cloture', cloture_par_nom = $2, cloture_at = now()
        WHERE id = $1 AND statut = 'ouvert' AND fin < $3 RETURNING libelle`,
      [req.params.id, displayName(req.user), C.today()]
    );
    if (!rows.length) return res.status(409).json({ error: 'Seul un exercice ouvert et terminé se clôture.' });
    audit(req, 'compta_cloture', `Exercice clôturé : ${rows[0].libelle}`);
    flash(res, 'closed');
  } catch (err) {
    userError(res, err, 'Clôture exercice');
  }
});

// Réouverture : réservée à l'administration, après confirmation d'identité.
router.post('/parametres/exercices/:id(\\d+)/rouvrir', isAdmin, recentAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `UPDATE compta_exercices SET statut = 'ouvert', cloture_par_nom = NULL, cloture_at = NULL WHERE id = $1 AND statut = 'cloture' RETURNING libelle`,
      [req.params.id]
    );
    if (!rows.length) return res.status(409).json({ error: 'Cet exercice n\'est pas clôturé.' });
    audit(req, 'compta_reouverture', `Exercice rouvert : ${rows[0].libelle}`);
    flash(res, 'reopened');
  } catch (err) {
    userError(res, err, 'Réouverture exercice');
  }
});

module.exports = router;
