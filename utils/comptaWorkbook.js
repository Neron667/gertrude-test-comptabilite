// Classeur des comptes d'un exercice : état des recettes et dépenses au format de la comptabilité
// simplifiée, compte de résultat par poste avec le budget, trésorerie, état du patrimoine et journal.
// Même mise en forme que les autres exports du panel.
const ExcelJS = require('exceljs');
const { addSheet } = require('./editionWorkbook');
const C = require('./compta');

const boldRows = (sheet, rows, isBold) => rows.forEach((row, index) => { if (isBold(row)) sheet.getRow(index + 2).font = { bold: true }; });

function buildComptaWorkbook({ exercice, rapport: r, journal }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Gertrude Festival ASBL';
  workbook.created = new Date();
  const periode = `${C.frDate(exercice.debut)} – ${C.frDate(exercice.fin)}`;

  // État des recettes et dépenses, par rubrique
  const etat = [
    { rubrique: 'RECETTES', montant: null },
    ...r.rubriques.filter(x => x.sens === 'recette').map(x => ({ rubrique: x.label, montant: x.montant })),
    { rubrique: 'Total des recettes', montant: r.recettes.realise },
    { rubrique: '', montant: null },
    { rubrique: 'DÉPENSES', montant: null },
    ...r.rubriques.filter(x => x.sens === 'depense').map(x => ({ rubrique: x.label, montant: x.montant })),
    { rubrique: 'Total des dépenses', montant: r.depenses.realise },
    { rubrique: '', montant: null },
    { rubrique: 'Résultat de l\'exercice', montant: r.resultat.realise },
  ];
  const sheetEtat = addSheet(workbook, 'Recettes et dépenses', [
    { header: 'Rubrique', key: 'rubrique', width: 44 }, { header: 'Montant', key: 'montant', format: 'euro', width: 18 },
  ], etat);
  boldRows(sheetEtat, etat, row => /^(RECETTES|DÉPENSES|Total|Résultat)/.test(row.rubrique));
  sheetEtat.autoFilter = null;
  sheetEtat.addRow([]);
  for (const note of [
    `Gertrude Festival ASBL · ${exercice.libelle} · ${periode}`,
    r.enCours ? `Exercice en cours : chiffres arrêtés au ${C.frDate(r.arret)}.` : 'Exercice terminé.',
    'Comptabilité de caisse : recettes et dépenses comptées à leur date de règlement.',
    'Rattachement des postes aux rubriques à valider avec un comptable.',
  ]) sheetEtat.addRow({ rubrique: note });

  // Compte de résultat par poste, avec le budget
  const parPoste = sens => r.postes.filter(p => p.sens === sens && (p.realise || p.budget)).map(p => ({
    poste: p.libelle, rubrique: C.RUBRIQUES[p.rubrique].label, budget: p.budget, realise: p.realise,
    ecart: C.round(p.realise - p.budget), taux: p.budget ? p.realise / p.budget : null,
  }));
  const resultat = [
    { poste: 'RECETTES' }, ...parPoste('recette'),
    { poste: 'Total des recettes', budget: r.recettes.budget, realise: r.recettes.realise, ecart: C.round(r.recettes.realise - r.recettes.budget) },
    { poste: '' },
    { poste: 'DÉPENSES' }, ...parPoste('depense'),
    { poste: 'Total des dépenses', budget: r.depenses.budget, realise: r.depenses.realise, ecart: C.round(r.depenses.realise - r.depenses.budget) },
    { poste: '' },
    { poste: 'Résultat', budget: r.resultat.budget, realise: r.resultat.realise, ecart: C.round(r.resultat.realise - r.resultat.budget) },
  ];
  const sheetResultat = addSheet(workbook, 'Compte de résultat', [
    { header: 'Poste', key: 'poste', width: 40 }, { header: 'Rubrique', key: 'rubrique', width: 26 },
    { header: 'Budget', key: 'budget', format: 'euro', width: 16 }, { header: 'Réalisé', key: 'realise', format: 'euro', width: 16 },
    { header: 'Écart', key: 'ecart', format: 'euro', width: 16 }, { header: 'Réalisation', key: 'taux', format: 'percent', width: 13 },
  ], resultat);
  boldRows(sheetResultat, resultat, row => /^(RECETTES|DÉPENSES|Total|Résultat)/.test(row.poste));
  sheetResultat.autoFilter = null;

  // Trésorerie
  const comptes = r.comptes.filter(c => c.actif || c.ouverture || c.solde).map(c => ({
    compte: c.nom, type: C.TYPES_COMPTE[c.type], ouverture: c.ouverture, entrees: c.entrees, sorties: c.sorties, solde: c.solde,
  }));
  const tresorerie = [...comptes, {
    compte: 'Total', ouverture: C.round(comptes.reduce((t, c) => t + c.ouverture, 0)), entrees: C.round(comptes.reduce((t, c) => t + c.entrees, 0)),
    sorties: C.round(comptes.reduce((t, c) => t + c.sorties, 0)), solde: r.patrimoine.tresorerie,
  }];
  const sheetTreso = addSheet(workbook, 'Trésorerie', [
    { header: 'Compte', key: 'compte', width: 34 }, { header: 'Type', key: 'type', width: 20 }, { header: 'Solde d\'ouverture', key: 'ouverture', format: 'euro' },
    { header: 'Entrées', key: 'entrees', format: 'euro' }, { header: 'Sorties', key: 'sorties', format: 'euro' }, { header: `Solde au ${C.frDate(r.arret)}`, key: 'solde', format: 'euro' },
  ], tresorerie);
  boldRows(sheetTreso, tresorerie, row => row.compte === 'Total');
  sheetTreso.autoFilter = null;

  // État du patrimoine
  const p = r.patrimoine;
  const patrimoine = [
    { element: 'AVOIRS' },
    { element: 'Trésorerie (comptes et caisses)', montant: p.tresorerie },
    ...p.biensParCategorie.map(c => ({ element: c.label, montant: c.montant })),
    { element: 'Créances (recettes à encaisser)', montant: p.totalCreances },
    { element: 'Total des avoirs', montant: p.avoirs },
    { element: '' },
    { element: 'DETTES' },
    { element: 'Dettes (dépenses à payer)', montant: p.totalDettes },
    ...(p.dettesMembres ? [{ element: 'Avances de membres à rembourser', montant: p.dettesMembres }] : []),
    { element: '' },
    { element: 'Patrimoine net', montant: p.net },
  ];
  const sheetPatri = addSheet(workbook, 'Patrimoine', [
    { header: `Élément au ${C.frDate(r.arret)}`, key: 'element', width: 40 }, { header: 'Montant', key: 'montant', format: 'euro', width: 18 },
  ], patrimoine);
  boldRows(sheetPatri, patrimoine, row => /^(AVOIRS|DETTES|Total|Patrimoine)/.test(row.element));
  sheetPatri.autoFilter = null;
  if (p.biens.length) {
    addSheet(workbook, 'Stocks et matériel', [
      { header: 'Bien', key: 'nom', width: 36 }, { header: 'Catégorie', key: 'categorie', width: 26 },
      { header: 'Quantité', key: 'quantite', width: 10 }, { header: 'Valeur unitaire', key: 'valeur_unitaire', format: 'euro', width: 16 },
      { header: 'Valeur', key: 'valeur', format: 'euro', width: 14 }, { header: 'Où', key: 'lieu', width: 24 }, { header: 'Note', key: 'note', width: 40 },
    ], p.biens.map(b => ({ ...b, categorie: C.CATEGORIES_BIEN[b.categorie] })));
  }
  sheetPatri.addRow([]);
  sheetPatri.addRow({ element: 'Matériel, stocks, droits et engagements hors bilan : à compléter à la clôture.' });

  addSheet(workbook, 'Créances et dettes', [
    { header: 'Pièce', key: 'piece' }, { header: 'Type', key: 'type' }, { header: 'Date', key: 'date' }, { header: 'Libellé', key: 'libelle', width: 40 },
    { header: 'Tiers', key: 'tiers' }, { header: 'Poste', key: 'poste' }, { header: 'Échéance', key: 'echeance' }, { header: 'Montant', key: 'montant', format: 'euro' },
  ], [...p.creances, ...p.dettes].map(o => ({
    piece: o.piece, type: o.sens === 'recette' ? 'Créance' : 'Dette', date: C.frDate(o.date_piece), libelle: o.libelle, tiers: o.tiers || '',
    poste: o.poste || '', echeance: C.frDate(o.date_echeance), montant: o.montant,
  })));

  addSheet(workbook, 'Journal', [
    { header: 'Pièce', key: 'piece' }, { header: 'Date', key: 'date' }, { header: 'Type', key: 'type' }, { header: 'Libellé', key: 'libelle', width: 40 },
    { header: 'Tiers', key: 'tiers' }, { header: 'Poste', key: 'poste' }, { header: 'Recette', key: 'recette', format: 'euro' }, { header: 'Dépense', key: 'depense', format: 'euro' },
    { header: 'Virement', key: 'virement', format: 'euro' }, { header: 'Compte', key: 'compte' }, { header: 'Vers', key: 'vers' }, { header: 'Réglée le', key: 'regle' },
    { header: 'Référence', key: 'reference' }, { header: 'Étiquette', key: 'etiquette' }, { header: 'Justificatif', key: 'justificatif' }, { header: 'Statut', key: 'statut' },
  ], journal.map(e => ({
    piece: e.piece, date: e.pieceFmt, type: e.sensLabel, libelle: e.libelle, tiers: e.tiers || '', poste: e.poste_libelle || '',
    recette: e.estRecette ? Number(e.montant) : null, depense: e.estDepense ? Number(e.montant) : null, virement: e.estVirement ? Number(e.montant) : null,
    compte: e.compte_nom || '', vers: e.compte_dest_nom || '', regle: e.reglementFmt, reference: e.reference || '', etiquette: e.etiquette || '',
    justificatif: e.justificatif_fichier ? 'Oui' : 'Non', statut: e.statutLabel,
  })));

  return workbook;
}

// Comptes complets d'une édition : tout ce qui y est rattaché, quel que soit l'exercice, avec son budget
// et l'édition précédente pour comparaison.
function buildEditionWorkbook({ edition, previous, rapport: r, modules }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Gertrude Festival ASBL';
  workbook.created = new Date();

  const ligne = l => ({
    poste: l.libelle, budget: l.budget, regle: l.regle, a_regler: l.a_regler, hors_journal: l.hors_journal, total: l.total,
    ecart: C.round(l.total - l.budget), precedent: previous ? l.precedent : null,
  });
  const total = (label, t) => ({ poste: label, budget: t.budget, regle: t.regle, a_regler: t.a_regler, hors_journal: t.hors_journal, total: t.total, ecart: C.round(t.total - t.budget), precedent: previous ? t.precedent : null });
  const keep = l => l.total || l.budget || l.precedent;
  const rows = [
    { poste: 'RECETTES' },
    ...r.lignes.filter(l => l.sens === 'recette' && keep(l)).map(ligne),
    total('Total des recettes', r.recettes),
    { poste: '' },
    { poste: 'DÉPENSES' },
    ...r.lignes.filter(l => l.sens === 'depense' && keep(l)).map(ligne),
    total('Total des dépenses', r.depenses),
    { poste: '' },
    total('Résultat de l\'édition', r.resultat),
  ];
  const columns = [
    { header: 'Poste', key: 'poste', width: 42 }, { header: 'Budget', key: 'budget', format: 'euro', width: 15 },
    { header: 'Réglé', key: 'regle', format: 'euro', width: 15 }, { header: 'À régler', key: 'a_regler', format: 'euro', width: 15 },
    ...(r.horsJournal ? [{ header: 'Hors journal', key: 'hors_journal', format: 'euro', width: 15 }] : []),
    { header: 'Total', key: 'total', format: 'euro', width: 15 }, { header: 'Écart au budget', key: 'ecart', format: 'euro', width: 16 },
  ];
  if (previous) columns.push({ header: previous.nom, key: 'precedent', format: 'euro', width: 20 });
  const sheet = addSheet(workbook, 'Synthèse', columns, rows);
  boldRows(sheet, rows, row => /^(RECETTES|DÉPENSES|Total|Résultat)/.test(row.poste));
  sheet.autoFilter = null;
  sheet.addRow([]);
  for (const note of [
    `${edition.nom}${edition.date_event ? ` · ${C.frDate(new Date(edition.date_event).toISOString())}` : ''}`,
    'Toutes les écritures rattachées à l\'édition, quel que soit l\'exercice comptable, réglées ou non.',
    'Les frais de fonctionnement de l\'ASBL sans édition n\'y figurent pas.',
  ]) sheet.addRow({ poste: note });

  addSheet(workbook, 'Pièces', [
    { header: 'Pièce', key: 'piece' }, { header: 'Date', key: 'date' }, { header: 'Type', key: 'type' }, { header: 'Libellé', key: 'libelle', width: 40 },
    { header: 'Tiers', key: 'tiers' }, { header: 'Poste', key: 'poste' }, { header: 'Montant', key: 'montant', format: 'euro' },
    { header: 'Réglée le', key: 'regle' }, { header: 'Justificatif', key: 'justificatif' },
  ], r.pieces.map(p => ({
    piece: p.piece, date: C.frDate(p.date_piece), type: p.sens === 'recette' ? 'Recette' : 'Dépense', libelle: p.libelle, tiers: p.tiers || '',
    poste: p.poste || '', montant: p.sens === 'depense' ? -p.montant : p.montant, regle: C.frDate(p.date_reglement) || 'À régler',
    justificatif: p.justificatif ? 'Oui' : 'Non',
  })));

  if (modules) {
    // État de l'édition : journal et autres modules du site
    const etat = [
      { element: 'RESTE À RECEVOIR' },
      { element: 'Recettes à encaisser (journal)', montant: r.recettes.a_regler },
      { element: 'Sponsors en accord, non payés', montant: modules.sponsors.accord },
      { element: 'Demandes de paiement en attente', montant: modules.demandes.totalARecevoir },
      { element: 'Total à recevoir', montant: C.round(r.recettes.a_regler + modules.sponsors.accord + modules.demandes.totalARecevoir) },
      { element: '' },
      { element: 'RESTE À PAYER' },
      { element: 'Factures à payer (journal)', montant: r.depenses.a_regler },
      { element: 'Notes de frais à rembourser', montant: modules.notes.totalARembourser },
      { element: 'Total à payer', montant: C.round(r.depenses.a_regler + modules.notes.totalARembourser) },
    ];
    const sheetEtat = addSheet(workbook, 'État', [
      { header: 'Élément', key: 'element', width: 40 }, { header: 'Montant', key: 'montant', format: 'euro', width: 16 },
    ], etat);
    boldRows(sheetEtat, etat, row => /^(RESTE|Total)/.test(row.element));
    sheetEtat.autoFilter = null;

    addSheet(workbook, 'Sponsors', [
      { header: 'Sponsor', key: 'nom', width: 30 }, { header: 'Statut', key: 'statut' }, { header: 'Montant', key: 'montant', format: 'euro' },
      { header: 'Contreparties', key: 'contreparties', width: 60, wrap: true },
    ], modules.sponsors.liste.map(x => ({ nom: x.nom, statut: x.statutLabel, montant: x.montant, contreparties: x.contreparties })));

    addSheet(workbook, 'À rembourser', [
      { header: 'Note', key: 'numero' }, { header: 'Date', key: 'date' }, { header: 'Objet', key: 'objet', width: 36 }, { header: 'Fournisseur', key: 'fournisseur' },
      { header: 'Demandeur', key: 'demandeur' }, { header: 'Montant', key: 'montant', format: 'euro' },
    ], modules.notes.aRembourser.map(x => ({
      numero: `D-${String(x.id).padStart(4, '0')}`, date: C.frDate(x.date_depense), objet: x.objet, fournisseur: x.fournisseur, demandeur: x.demandeur_nom, montant: x.montant,
    })));
  }
  return workbook;
}

module.exports = { buildComptaWorkbook, buildEditionWorkbook };
