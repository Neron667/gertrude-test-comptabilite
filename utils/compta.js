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
  'date_echeance', 'reference', 'etiquette', 'edition_id', 'note', 'justificatif_nom', 'annulee', 'motif_annulation', 'periode_cotisation'];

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

// Éditions comptées dans le budget d'un exercice : celles dont le festival a lieu pendant l'exercice
// (à défaut de date, le 1er juillet de l'année de l'édition).
const EDITION_DANS_EXERCICE = "COALESCE(ed.date_event, make_date(ed.annee, 7, 1)) BETWEEN $1 AND $2";

async function editionsBudgetExercice(db, exercice) {
  const { rows } = await db.query(
    `SELECT ed.id, ed.nom, v.id AS version_id, v.nom AS version_nom
       FROM editions ed
       LEFT JOIN compta_budget_versions v ON v.edition_id = ed.id AND v.reference
      WHERE ${EDITION_DANS_EXERCICE}
      ORDER BY COALESCE(ed.date_event, make_date(ed.annee, 7, 1))`,
    [exercice.debut, exercice.fin]
  );
  return rows;
}

// Mouvements réglés de l'exercice, hors annulations, agrégés par poste. Le budget est la somme des
// versions de référence des éditions qui ont lieu pendant l'exercice : il se prépare par édition.
async function resultatParPoste(db, exercice) {
  const { rows } = await db.query(
    `SELECT p.id, p.code, p.libelle, p.sens, p.rubrique, p.actif, p.ordre,
            COALESCE(SUM(e.montant) FILTER (WHERE e.date_reglement BETWEEN $1 AND $2), 0)::float AS realise,
            COALESCE(SUM(e.montant) FILTER (WHERE e.date_reglement IS NULL OR e.date_reglement > $2), 0)::float AS non_regle,
            COUNT(e.id) FILTER (WHERE e.date_reglement BETWEEN $1 AND $2)::int AS nb,
            COALESCE(b.montant, 0)::float AS budget
       FROM compta_postes p
       LEFT JOIN compta_ecritures e ON e.poste_id = p.id AND NOT e.annulee
            AND (e.date_reglement BETWEEN $1 AND $2 OR ((e.date_reglement IS NULL OR e.date_reglement > $2) AND e.date_piece BETWEEN $1 AND $2))
       LEFT JOIN (SELECT l.poste_id, SUM(l.montant) AS montant
                    FROM compta_budget_lignes l
                    JOIN compta_budget_versions v ON v.id = l.version_id AND v.reference
                    JOIN editions ed ON ed.id = v.edition_id
                   WHERE ${EDITION_DANS_EXERCICE}
                   GROUP BY l.poste_id) b ON b.poste_id = p.id
      GROUP BY p.id, b.montant
      ORDER BY p.sens DESC, p.ordre, p.libelle`,
    [exercice.debut, exercice.fin]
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

// Patrimoine hors trésorerie (stocks, matériel, cautions versées…) détenu à une date donnée.
const CATEGORIES_BIEN = {
  stock: 'Stocks (boissons, nourriture…)',
  materiel: 'Matériel',
  caution: 'Cautions et garanties versées',
  autre: 'Autres biens',
};
async function biens(db, arret) {
  const { rows } = await db.query(
    `SELECT id, nom, categorie, quantite::float AS quantite, valeur_unitaire::float AS valeur_unitaire, lieu, note,
            to_char(date_entree, 'YYYY-MM-DD') AS date_entree, to_char(date_sortie, 'YYYY-MM-DD') AS date_sortie, motif_sortie
       FROM compta_biens ORDER BY date_sortie IS NOT NULL, categorie, nom, id`
  );
  return rows.map(b => ({
    ...b,
    valeur: round(b.quantite * b.valeur_unitaire),
    present: b.date_entree <= arret && (!b.date_sortie || b.date_sortie > arret),
  }));
}

// Rapport complet d'un exercice : résultat par poste et par rubrique, trésorerie, patrimoine.
// Pour l'exercice en cours, la trésorerie et le patrimoine sont arrêtés à aujourd'hui.
async function rapport(db, exercice) {
  const arret = exercice.fin < today() ? exercice.fin : today() < exercice.debut ? exercice.debut : today();
  const [postes, comptes, ouverts, ctrl, tousBiens] = await Promise.all([
    resultatParPoste(db, exercice),
    soldesComptes(db, exercice, arret),
    nonRegles(db, arret),
    controles(db, exercice),
    biens(db, arret),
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
  // Les comptes de membres ne sont pas de l'argent de l'ASBL : un solde négatif est une dette envers le
  // membre (avance à rembourser), un solde positif une somme qu'il détient pour l'ASBL.
  const membresComptes = comptes.filter(c => c.type === 'membre');
  const dettesMembres = round(membresComptes.reduce((t, c) => t + Math.max(0, -c.solde), 0));
  const creancesMembres = round(membresComptes.reduce((t, c) => t + Math.max(0, c.solde), 0));
  const tresorerieTous = round(comptes.reduce((t, c) => t + c.solde, 0));
  const tresorerie = round(comptes.filter(c => c.type !== 'membre').reduce((t, c) => t + c.solde, 0));
  const totalCreances = round(creances.reduce((t, o) => t + o.montant, 0));
  const totalDettes = round(dettes.reduce((t, o) => t + o.montant, 0));
  const ouverture = round(comptes.reduce((t, c) => t + c.ouverture, 0));
  const totalCreancesTout = round(totalCreances + creancesMembres);
  const totalDettesTout = round(totalDettes + dettesMembres);
  const biensPresents = tousBiens.filter(b => b.present);
  const totalBiens = round(biensPresents.reduce((t, b) => t + b.valeur, 0));
  const biensParCategorie = Object.entries(CATEGORIES_BIEN)
    .map(([key, label]) => ({ key, label, montant: round(biensPresents.filter(b => b.categorie === key).reduce((t, b) => t + b.valeur, 0)), nombre: biensPresents.filter(b => b.categorie === key).length }))
    .filter(c => c.nombre);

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
      dettesMembres,
      creancesMembres,
      biens: biensPresents,
      biensParCategorie,
      totalBiens,
      avoirs: round(tresorerie + totalBiens + totalCreancesTout),
      net: round(tresorerie + totalBiens + totalCreancesTout - totalDettesTout),
    },
    // Contrôle de cohérence : trésorerie d'ouverture + résultat = trésorerie à la date d'arrêt.
    // Un écart signale des soldes d'ouverture à revoir ou des mouvements hors exercice.
    ecartTresorerie: round(ouverture + resultat.realise - tresorerieTous),
    controles: ctrl,
  };
}

// Résultat d'un exercice réparti par édition : un exercice peut contenir plusieurs éditions (l'exercice
// transitoire de 16 mois en contient deux), plus le fonctionnement de l'ASBL hors festival.
async function repartitionEditions(db, exercice) {
  const { rows } = await db.query(
    `SELECT e.edition_id, ed.nom, ed.annee,
            COALESCE(SUM(e.montant) FILTER (WHERE e.sens = 'recette'), 0)::float AS recettes,
            COALESCE(SUM(e.montant) FILTER (WHERE e.sens = 'depense'), 0)::float AS depenses
       FROM compta_ecritures e LEFT JOIN editions ed ON ed.id = e.edition_id
      WHERE NOT e.annulee AND e.sens IN ('recette', 'depense') AND e.date_reglement BETWEEN $1 AND $2
      GROUP BY e.edition_id, ed.nom, ed.annee
      ORDER BY ed.annee NULLS LAST, e.edition_id`,
    [exercice.debut, exercice.fin]
  );
  return rows.map(r => ({
    edition_id: r.edition_id,
    nom: r.edition_id ? r.nom : 'Fonctionnement de l\'ASBL',
    recettes: round(r.recettes),
    depenses: round(r.depenses),
    resultat: round(r.recettes - r.depenses),
  }));
}

// ── Vue par édition ──
// Coût complet d'une édition, quel que soit l'exercice : tout ce qui y est rattaché, réglé ou non.
// Les écritures sans édition (fonctionnement de l'ASBL) n'y figurent pas.
// versionId : version de budget à comparer ; par défaut, la version de référence de l'édition.
async function rapportEdition(db, editionId, previousId, versionId) {
  const [postes, pieces] = await Promise.all([
    db.query(
      `SELECT p.id, p.code, p.libelle, p.sens, p.rubrique, p.actif, p.ordre, p.variable,
              COALESCE(SUM(e.montant) FILTER (WHERE e.edition_id = $1 AND e.date_reglement IS NOT NULL), 0)::float AS regle,
              COALESCE(SUM(e.montant) FILTER (WHERE e.edition_id = $1 AND e.date_reglement IS NULL), 0)::float AS a_regler,
              COUNT(e.id) FILTER (WHERE e.edition_id = $1)::int AS nb,
              COALESCE(SUM(e.montant) FILTER (WHERE e.edition_id = $2), 0)::float AS precedent_journal,
              COALESCE(MAX(b.montant), 0)::float AS budget,
              COALESCE(MAX(h.montant), 0)::float AS hors_journal,
              MAX(h.note) AS note_hors_journal,
              COALESCE(MAX(hp.montant), 0)::float AS precedent_hors_journal
         FROM compta_postes p
         LEFT JOIN compta_ecritures e ON e.poste_id = p.id AND NOT e.annulee AND e.edition_id IN ($1, $2)
         LEFT JOIN compta_budget_lignes b ON b.poste_id = p.id
               AND b.version_id = COALESCE($3::int, (SELECT v.id FROM compta_budget_versions v WHERE v.edition_id = $1 AND v.reference))
         LEFT JOIN compta_edition_hors_journal h ON h.poste_id = p.id AND h.edition_id = $1
         LEFT JOIN compta_edition_hors_journal hp ON hp.poste_id = p.id AND hp.edition_id = $2
        GROUP BY p.id
        ORDER BY p.sens DESC, p.ordre, p.libelle`,
      [editionId, previousId || 0, versionId || null]
    ),
    db.query(
      `SELECT e.id, e.sens, e.numero, x.code AS exercice_code, e.libelle, e.tiers, e.montant::float AS montant, p.libelle AS poste,
              to_char(e.date_piece, 'YYYY-MM-DD') AS date_piece, to_char(e.date_reglement, 'YYYY-MM-DD') AS date_reglement,
              to_char(e.date_echeance, 'YYYY-MM-DD') AS date_echeance, e.justificatif_fichier IS NOT NULL AS justificatif
         FROM compta_ecritures e
         JOIN compta_exercices x ON x.id = e.exercice_id
         LEFT JOIN compta_postes p ON p.id = e.poste_id
        WHERE e.edition_id = $1 AND NOT e.annulee AND e.sens IN ('recette', 'depense')
        ORDER BY e.date_piece, e.id`,
      [editionId]
    ),
  ]);

  // Total d'un poste : écritures du journal (réglées ou non) plus montants tenus hors journal.
  const lignes = postes.rows.map(r => {
    const total = round(r.regle + r.a_regler + r.hors_journal);
    return {
      ...r, regle: round(r.regle), a_regler: round(r.a_regler), hors_journal: round(r.hors_journal), total, budget: round(r.budget),
      precedent: round(r.precedent_journal + r.precedent_hors_journal),
    };
  });
  const sum = (sens, key) => round(lignes.filter(l => l.sens === sens).reduce((t, l) => t + l[key], 0));
  const bloc = sens => ({
    regle: sum(sens, 'regle'), a_regler: sum(sens, 'a_regler'), hors_journal: sum(sens, 'hors_journal'), total: sum(sens, 'total'),
    budget: sum(sens, 'budget'), precedent: sum(sens, 'precedent'),
  });
  const recettes = bloc('recette');
  const depenses = bloc('depense');
  const diff = key => round(recettes[key] - depenses[key]);
  const resultat = { regle: diff('regle'), a_regler: diff('a_regler'), hors_journal: diff('hors_journal'), total: diff('total'), budget: diff('budget'), precedent: diff('precedent') };

  return {
    lignes,
    horsJournal: lignes.some(l => l.hors_journal),
    recettes,
    depenses,
    resultat,
    pieces: pieces.rows.map(r => ({ ...r, piece: pieceLabel(r.exercice_code, r.numero) })),
    aRegler: pieces.rows.filter(r => !r.date_reglement).map(r => ({ ...r, piece: pieceLabel(r.exercice_code, r.numero) })),
    sansJustificatif: pieces.rows.filter(r => r.sens === 'depense' && !r.justificatif).length,
    exercices: [...new Set(pieces.rows.map(r => r.exercice_code))],
  };
}

// ── Suivi des autres modules du site ──
// Sponsors, notes de frais, demandes de paiement et billetterie en ligne sont gérés ailleurs dans le panel.
// Ils sont lus ici tels quels, sans être recopiés dans le journal. Une table absente (installation
// partielle) donne une section vide plutôt qu'une erreur.
const { PAYANT, NET } = require('./ventes');

const SPONSOR_STATUTS = {
  paye: { label: 'Payé', badge: 'badge-success', ordre: 1 },
  accord: { label: 'Accord', badge: 'badge-pending', ordre: 2 },
  en_discussion: { label: 'En discussion', badge: 'badge-neutral', ordre: 3 },
  contacte: { label: 'Contacté', badge: 'badge-neutral', ordre: 4 },
  a_contacter: { label: 'À contacter', badge: 'badge-neutral', ordre: 5 },
  refuse: { label: 'Refusé', badge: 'badge-danger', ordre: 6 },
};

async function safeRows(db, sql, params) {
  try {
    return (await db.query(sql, params)).rows;
  } catch (err) {
    if (err.code === '42P01' || err.code === '42703') return null; // table ou colonne absente
    throw err;
  }
}

const filtre = (editionId, alias) => (editionId ? `${alias}.edition_id = $1` : 'true');

// editionId absent : toutes les éditions (état général des comptes).
async function suiviModules(db, editionId) {
  const params = editionId ? [editionId] : [];
  const [sponsors, notes, demandes, billetterie, sponsorsJournal] = await Promise.all([
    safeRows(db,
      `SELECT f.id AS fiche_id, f.nom, se.edition_id, se.statut, se.montant::float AS montant, COALESCE(se.contreparties, '') AS contreparties, e.nom AS edition
         FROM sponsor_editions se JOIN sponsor_fiches f ON f.id = se.fiche_id JOIN editions e ON e.id = se.edition_id
        WHERE ${filtre(editionId, 'se')} ORDER BY f.nom`, params),
    safeRows(db,
      `SELECT d.id, d.objet, d.fournisseur, d.demandeur_nom, d.montant::float AS montant, d.statut,
              d.montant_rembourse::float AS montant_rembourse, to_char(d.date_depense, 'YYYY-MM-DD') AS date_depense, e.nom AS edition
         FROM depenses d LEFT JOIN editions e ON e.id = d.edition_id
        WHERE ${filtre(editionId, 'd')} AND d.statut <> 'refuse' ORDER BY d.date_depense`, params),
    safeRows(db,
      `SELECT p.id, p.objet, p.destinataire_nom, p.montant::float AS montant, p.statut,
              to_char(p.echeance, 'YYYY-MM-DD') AS echeance, e.nom AS edition
         FROM demandes_paiement p LEFT JOIN editions e ON e.id = p.edition_id
        WHERE ${filtre(editionId, 'p')} AND p.statut <> 'annule' ORDER BY p.echeance NULLS LAST, p.id`, params),
    safeRows(db,
      `SELECT COUNT(*) FILTER (WHERE ${PAYANT})::int AS billets,
              COALESCE(SUM(${NET}) FILTER (WHERE ${PAYANT}), 0)::float AS net
         FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE ${filtre(editionId, 'b')}`, params),
    // Sponsoring déjà saisi au journal : un sponsor en accord dont la recette y figure (payée ou à
    // encaisser) n'est pas compté une seconde fois dans le reste à recevoir.
    safeRows(db,
      `SELECT DISTINCT e.edition_id, LOWER(TRIM(e.tiers)) AS tiers
         FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
        WHERE p.code = 'R-SPON' AND NOT e.annulee AND e.tiers IS NOT NULL AND ${filtre(editionId, 'e')}`, params),
  ]);
  const normalise = v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const auJournal = sponsor => (sponsorsJournal || []).some(j => j.edition_id === sponsor.edition_id
    && normalise(j.tiers) && (normalise(j.tiers).includes(normalise(sponsor.nom)) || normalise(sponsor.nom).includes(normalise(j.tiers))));

  const sumOf = (rows, keep, value = r => r.montant) => round((rows || []).filter(keep).reduce((t, r) => t + (value(r) || 0), 0));
  const listSponsors = (sponsors || []).map(r => ({ ...r, ...SPONSOR_STATUTS[r.statut], statutLabel: (SPONSOR_STATUTS[r.statut] || {}).label || r.statut, auJournal: auJournal(r) }))
    .sort((a, b) => (a.ordre - b.ordre) || ((b.montant || 0) - (a.montant || 0)) || a.nom.localeCompare(b.nom));
  const aRembourser = (notes || []).filter(r => r.statut === 'a_rembourser');
  const aRecevoir = (demandes || []).filter(r => r.statut === 'a_payer' || r.statut === 'declare_paye');

  return {
    disponible: { sponsors: sponsors !== null, notes: notes !== null, demandes: demandes !== null, billetterie: billetterie !== null },
    sponsors: {
      liste: listSponsors,
      paye: sumOf(sponsors, r => r.statut === 'paye'),
      accord: sumOf(listSponsors, r => r.statut === 'accord' && !r.auJournal),
      accordAuJournal: sumOf(listSponsors, r => r.statut === 'accord' && r.auJournal),
      pipeline: sumOf(sponsors, r => r.statut === 'en_discussion' || r.statut === 'contacte'),
      nbPayes: listSponsors.filter(r => r.statut === 'paye').length,
      nbAccords: listSponsors.filter(r => r.statut === 'accord' && !r.auJournal).length,
      sansMontant: listSponsors.filter(r => (r.statut === 'accord' || r.statut === 'paye') && r.montant === null).length,
    },
    notes: {
      aRembourser,
      totalARembourser: sumOf(notes, r => r.statut === 'a_rembourser'),
      totalRembourse: sumOf(notes, r => r.statut === 'rembourse', r => r.montant_rembourse ?? r.montant),
    },
    demandes: {
      aRecevoir,
      totalARecevoir: sumOf(demandes, r => r.statut === 'a_payer' || r.statut === 'declare_paye'),
      totalRecu: sumOf(demandes, r => r.statut === 'recu'),
    },
    billetterie: billetterie ? { billets: billetterie[0].billets, net: round(billetterie[0].net) } : null,
  };
}

module.exports = {
  editionsBudgetExercice,
  CATEGORIES_BIEN, biens,
  TZ, RUBRIQUES, TYPES_COMPTE, SENS,
  round, euro, frDate, today, text, isRealDate, parseAmount, shiftDate, addYearsMinusDay,
  EXERCICE_SELECT, listExercices, containing, selectedExercice, pieceLabel, nextNumero, checkDateWritable,
  parseEcriture, checkDates, snapshot,
  resultatParPoste, soldesComptes, nonRegles, controles, rapport, rapportEdition, repartitionEditions, suiviModules, SPONSOR_STATUTS,
};
