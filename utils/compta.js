// Comptabilité de l'ASBL : règles communes aux pages, aux exports et aux contrôles.
// Comptabilité de caisse : une recette ou une dépense entre dans le résultat d'un exercice à sa date
// de règlement. Non réglée à la clôture, elle figure à l'état du patrimoine comme créance ou dette.

const TZ = 'Europe/Brussels';

const RUBRIQUES = {
  cotisations:     { label: 'Cotisations', sens: 'recette', ordre: 1 },
  dons_legs:       { label: 'Dons et legs', sens: 'recette', ordre: 2 },
  subsides:        { label: 'Subsides', sens: 'recette', ordre: 3 },
  autres_recettes: { label: 'Autres recettes', sens: 'recette', ordre: 4 },
  marchandises:    { label: 'Marchandises', sens: 'depense', ordre: 5 },
  remunerations:   { label: 'Rémunérations', sens: 'depense', ordre: 6 },
  biens_services:  { label: 'Biens et services divers', sens: 'depense', ordre: 7 },
  autres_depenses: { label: 'Autres dépenses', sens: 'depense', ordre: 8 },
};

const TYPES_COMPTE = {
  banque: 'Compte bancaire', caisse: 'Caisse', en_ligne: 'Paiement en ligne', terminal: 'Terminal de paiement', cashless: 'Cashless', autre: 'Autre',
};

const SENS = { recette: 'Recette', depense: 'Dépense', virement: 'Virement interne' };

const round = n => Math.round((Number(n) || 0) * 100) / 100;
const euro = value => Number(value || 0).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });
const frDate = iso => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// « 1 234,56 », « 1234.5 » ou « 12 » ; strictement positif sauf si zéro est permis (budget, solde).
function parseAmount(raw, { allowZero = false, allowNegative = false } = {}) {
  let value = String(raw == null ? '' : raw).trim().replace(/[\s  ]/g, '').replace(/€$/, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(value)) value = value.replace(/\./g, '');
  value = value.replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (amount < 0 && !allowNegative) return null;
  if (amount === 0 && !allowZero) return null;
  if (Math.abs(amount) >= 10000000) return null;
  return amount.toFixed(2);
}

// Jour suivant / précédent d'une date ISO, sans fuseau.
function shiftDate(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function addYearsMinusDay(iso, years) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year + years, month - 1, day - 1));
  return date.toISOString().slice(0, 10);
}

// ── Exercices ──

const EXERCICE_SELECT = `
  SELECT id, code, libelle, statut, note, cloture_par_nom,
         to_char(debut, 'YYYY-MM-DD') AS debut, to_char(fin, 'YYYY-MM-DD') AS fin,
         to_char(cloture_at AT TIME ZONE '${TZ}', 'DD/MM/YYYY HH24:MI') AS cloture_fmt
    FROM compta_exercices`;

async function listExercices(db) {
  const { rows } = await db.query(`${EXERCICE_SELECT} ORDER BY debut DESC`);
  return rows;
}

const containing = (list, iso) => list.find(e => e.debut <= iso && iso <= e.fin) || null;

// Exercice consulté : choisi dans la page, sinon celui du jour, sinon le plus récent.
function selectedExercice(req, list) {
  const wanted = req.session && req.session.comptaExerciceId;
  return list.find(e => e.id === wanted) || containing(list, today()) || list[0] || null;
}

const pieceLabel = (code, numero) => `${code}/${String(numero).padStart(4, '0')}`;

// Numéro suivant de l'exercice. Le verrou de transaction empêche deux saisies simultanées
// d'obtenir le même numéro ; il se libère au COMMIT ou au ROLLBACK.
async function nextNumero(client, exerciceId) {
  await client.query('SELECT pg_advisory_xact_lock(470047, $1)', [exerciceId]);
  const { rows } = await client.query('SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM compta_ecritures WHERE exercice_id = $1', [exerciceId]);
  return rows[0].n;
}

// Une date doit tomber dans un exercice existant et ouvert pour être saisie ou modifiée.
function checkDateWritable(list, iso, label) {
  const exercice = containing(list, iso);
  if (!exercice) throw new Error(`${label} : aucun exercice ne couvre le ${frDate(iso)}. Créer l'exercice dans Paramètres.`);
  if (exercice.statut === 'cloture') throw new Error(`${label} : l'exercice ${exercice.libelle} est clôturé.`);
  return exercice;
}

// ── Saisie ──

function parseEcriture(body, { postes, comptes, editionIds }) {
  const sens = body.sens;
  if (!SENS[sens]) throw new Error('Type d\'écriture invalide.');
  const fields = {
    sens,
    libelle: text(body.libelle, 300),
    tiers: text(body.tiers, 200) || null,
    montant: parseAmount(body.montant),
    date_piece: text(body.date_piece, 10),
    date_reglement: null,
    date_echeance: null,
    compte_id: null,
    compte_dest_id: null,
    poste_id: null,
    reference: text(body.reference, 200) || null,
    etiquette: text(body.etiquette, 120) || null,
    edition_id: null,
    note: text(body.note, 4000) || null,
  };
  if (!fields.libelle) throw new Error('Libellé obligatoire.');
  if (!fields.montant) throw new Error('Montant invalide.');
  if (!isRealDate(fields.date_piece)) throw new Error('Date de la pièce invalide.');

  const compteId = parseInt(body.compte_id, 10) || null;
  const knownCompte = id => comptes.some(c => c.id === id);

  if (sens === 'virement') {
    const destId = parseInt(body.compte_dest_id, 10) || null;
    if (!compteId || !knownCompte(compteId)) throw new Error('Compte de départ invalide.');
    if (!destId || !knownCompte(destId)) throw new Error('Compte d\'arrivée invalide.');
    if (compteId === destId) throw new Error('Un virement relie deux comptes différents.');
    fields.compte_id = compteId;
    fields.compte_dest_id = destId;
    fields.date_reglement = fields.date_piece;
    return fields;
  }

  const posteId = parseInt(body.poste_id, 10) || null;
  const poste = postes.find(p => p.id === posteId);
  if (!poste) throw new Error('Poste obligatoire.');
  if (poste.sens !== sens) throw new Error(`Le poste « ${poste.libelle} » ne s'utilise pas pour une ${SENS[sens].toLowerCase()}.`);
  fields.poste_id = posteId;

  const editionId = parseInt(body.edition_id, 10) || null;
  if (editionId && !editionIds.includes(editionId)) throw new Error('Édition invalide.');
  fields.edition_id = editionId;

  if (body.regle === 'on' || body.regle === true || body.regle === 'true') {
    const date = text(body.date_reglement, 10);
    if (!isRealDate(date)) throw new Error('Date de règlement invalide.');
    if (!compteId || !knownCompte(compteId)) throw new Error('Compte de règlement obligatoire.');
    fields.date_reglement = date;
    fields.compte_id = compteId;
  } else {
    const echeance = text(body.date_echeance, 10);
    if (echeance && !isRealDate(echeance)) throw new Error('Date d\'échéance invalide.');
    fields.date_echeance = echeance || null;
    fields.compte_id = compteId && knownCompte(compteId) ? compteId : null;
  }
  return fields;
}

// Les contrôles de date qui dépendent des exercices, communs à la création et à la modification.
function checkDates(list, fields, { today: now = today() } = {}) {
  // Un règlement antérieur à la pièce reste permis : un acompte se paie parfois avant la facture.
  if (fields.date_reglement && fields.date_reglement > now) throw new Error('Le règlement ne peut pas être daté dans le futur.');
  const exercice = checkDateWritable(list, fields.date_piece, 'Date de la pièce');
  if (fields.date_reglement) checkDateWritable(list, fields.date_reglement, 'Date de règlement');
  return exercice;
}

// Champs gardés dans l'historique : ce qui sert à reconstituer l'écriture, sans fichier.
const SNAPSHOT_KEYS = ['sens', 'poste_id', 'compte_id', 'compte_dest_id', 'montant', 'libelle', 'tiers', 'date_piece', 'date_reglement',
  'date_echeance', 'reference', 'etiquette', 'edition_id', 'note', 'justificatif_nom', 'annulee', 'motif_annulation'];

function snapshot(row) {
  const out = {};
  for (const key of SNAPSHOT_KEYS) {
    let value = row[key];
    if (value instanceof Date) value = value.toISOString().slice(0, 10);
    if (key === 'montant' && value != null) value = Number(value).toFixed(2);
    out[key] = value === undefined ? null : value;
  }
  return out;
}

// ── Rapports ──

// Mouvements réglés de l'exercice, hors annulations, agrégés par poste.
async function resultatParPoste(db, exercice) {
  const { rows } = await db.query(
    `SELECT p.id, p.code, p.libelle, p.sens, p.rubrique, p.actif, p.ordre,
            COALESCE(SUM(e.montant) FILTER (WHERE e.date_reglement BETWEEN $2 AND $3), 0)::float AS realise,
            COALESCE(SUM(e.montant) FILTER (WHERE e.date_reglement IS NULL OR e.date_reglement > $3), 0)::float AS non_regle,
            COUNT(e.id) FILTER (WHERE e.date_reglement BETWEEN $2 AND $3)::int AS nb,
            COALESCE(b.montant, 0)::float AS budget
       FROM compta_postes p
       LEFT JOIN compta_ecritures e ON e.poste_id = p.id AND NOT e.annulee
            AND (e.date_reglement BETWEEN $2 AND $3 OR ((e.date_reglement IS NULL OR e.date_reglement > $3) AND e.date_piece BETWEEN $2 AND $3))
       LEFT JOIN compta_budgets b ON b.poste_id = p.id AND b.exercice_id = $1
      GROUP BY p.id, b.montant
      ORDER BY p.sens DESC, p.ordre, p.libelle`,
    [exercice.id, exercice.debut, exercice.fin]
  );
  return rows.map(r => ({ ...r, realise: round(r.realise), non_regle: round(r.non_regle), budget: round(r.budget) }));
}

// Solde de chaque compte : ouverture + entrées − sorties, réglées jusqu'à la date (comprise).
async function soldesComptes(db, exercice, jusquau) {
  const { rows } = await db.query(
    `SELECT c.id, c.nom, c.type, c.iban, c.actif, c.ordre,
            COALESCE(o.montant, 0)::float AS ouverture,
            COALESCE((SELECT SUM(CASE WHEN e.sens = 'recette' AND e.compte_id = c.id THEN e.montant
                                      WHEN e.sens = 'virement' AND e.compte_dest_id = c.id THEN e.montant ELSE 0 END)
                        FROM compta_ecritures e
                       WHERE NOT e.annulee AND e.date_reglement BETWEEN $2 AND $3 AND (e.compte_id = c.id OR e.compte_dest_id = c.id)), 0)::float AS entrees,
            COALESCE((SELECT SUM(CASE WHEN e.sens = 'depense' AND e.compte_id = c.id THEN e.montant
                                      WHEN e.sens = 'virement' AND e.compte_id = c.id THEN e.montant ELSE 0 END)
                        FROM compta_ecritures e
                       WHERE NOT e.annulee AND e.date_reglement BETWEEN $2 AND $3 AND (e.compte_id = c.id OR e.compte_dest_id = c.id)), 0)::float AS sorties
       FROM compta_comptes c
       LEFT JOIN compta_soldes_ouverture o ON o.compte_id = c.id AND o.exercice_id = $1
      ORDER BY c.ordre, c.nom`,
    [exercice.id, exercice.debut, jusquau]
  );
  return rows.map(r => ({ ...r, ouverture: round(r.ouverture), entrees: round(r.entrees), sorties: round(r.sorties), solde: round(r.ouverture + r.entrees - r.sorties) }));
}

// Pièces non réglées à une date : créances (recettes) et dettes (dépenses).
async function nonRegles(db, jusquau) {
  const { rows } = await db.query(
    `SELECT e.id, e.sens, e.montant::float AS montant, e.libelle, e.tiers, x.code AS exercice_code, e.numero,
            to_char(e.date_piece, 'YYYY-MM-DD') AS date_piece, to_char(e.date_echeance, 'YYYY-MM-DD') AS date_echeance, p.libelle AS poste
       FROM compta_ecritures e
       JOIN compta_exercices x ON x.id = e.exercice_id
       LEFT JOIN compta_postes p ON p.id = e.poste_id
      WHERE NOT e.annulee AND e.sens IN ('recette', 'depense') AND e.date_piece <= $1
        AND (e.date_reglement IS NULL OR e.date_reglement > $1)
      ORDER BY e.date_echeance NULLS LAST, e.date_piece`,
    [jusquau]
  );
  return rows;
}

async function controles(db, exercice) {
  const { rows } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE e.sens = 'depense' AND e.justificatif_fichier IS NULL AND e.date_reglement IS NOT NULL)::int AS sans_justificatif,
            COUNT(*) FILTER (WHERE e.sens IN ('recette', 'depense') AND e.date_reglement IS NULL AND e.date_echeance < $3)::int AS echues
       FROM compta_ecritures e
      WHERE NOT e.annulee AND (e.date_piece BETWEEN $1 AND $2 OR e.date_reglement BETWEEN $1 AND $2)`,
    [exercice.debut, exercice.fin, today()]
  );
  return rows[0];
}

// Rapport complet d'un exercice : résultat par poste et par rubrique, trésorerie, patrimoine.
// Pour l'exercice en cours, la trésorerie et le patrimoine sont arrêtés à aujourd'hui.
async function rapport(db, exercice) {
  const arret = exercice.fin < today() ? exercice.fin : today() < exercice.debut ? exercice.debut : today();
  const [postes, comptes, ouverts, ctrl] = await Promise.all([
    resultatParPoste(db, exercice),
    soldesComptes(db, exercice, arret),
    nonRegles(db, arret),
    controles(db, exercice),
  ]);

  const totals = sens => {
    const list = postes.filter(p => p.sens === sens);
    return { realise: round(list.reduce((t, p) => t + p.realise, 0)), budget: round(list.reduce((t, p) => t + p.budget, 0)) };
  };
  const recettes = totals('recette');
  const depenses = totals('depense');
  const resultat = { realise: round(recettes.realise - depenses.realise), budget: round(recettes.budget - depenses.budget) };

  const rubriques = Object.entries(RUBRIQUES)
    .sort((a, b) => a[1].ordre - b[1].ordre)
    .map(([key, r]) => ({ key, label: r.label, sens: r.sens, montant: round(postes.filter(p => p.rubrique === key).reduce((t, p) => t + p.realise, 0)) }));

  const creances = ouverts.filter(o => o.sens === 'recette');
  const dettes = ouverts.filter(o => o.sens === 'depense');
  const tresorerie = round(comptes.reduce((t, c) => t + c.solde, 0));
  const totalCreances = round(creances.reduce((t, o) => t + o.montant, 0));
  const totalDettes = round(dettes.reduce((t, o) => t + o.montant, 0));
  const ouverture = round(comptes.reduce((t, c) => t + c.ouverture, 0));

  return {
    arret,
    enCours: arret !== exercice.fin,
    postes,
    recettes,
    depenses,
    resultat,
    rubriques,
    comptes,
    patrimoine: {
      tresorerie,
      creances: creances.map(o => ({ ...o, piece: pieceLabel(o.exercice_code, o.numero) })),
      dettes: dettes.map(o => ({ ...o, piece: pieceLabel(o.exercice_code, o.numero) })),
      totalCreances,
      totalDettes,
      avoirs: round(tresorerie + totalCreances),
      net: round(tresorerie + totalCreances - totalDettes),
    },
    // Contrôle de cohérence : trésorerie d'ouverture + résultat = trésorerie à la date d'arrêt.
    // Un écart signale des soldes d'ouverture à revoir ou des mouvements hors exercice.
    ecartTresorerie: round(ouverture + resultat.realise - tresorerie),
    controles: ctrl,
  };
}

module.exports = {
  TZ, RUBRIQUES, TYPES_COMPTE, SENS,
  round, euro, frDate, today, text, isRealDate, parseAmount, shiftDate, addYearsMinusDay,
  EXERCICE_SELECT, listExercices, containing, selectedExercice, pieceLabel, nextNumero, checkDateWritable,
  parseEcriture, checkDates, snapshot,
  resultatParPoste, soldesComptes, nonRegles, controles, rapport,
};
