// Classeur du bilan d'une édition : un onglet de synthèse puis un onglet par source.
// Sans IBAN ni code de billet ; même mise en forme que le classeur d'analyse d'une édition.
const ExcelJS = require('exceljs');
const { addSheet } = require('./editionWorkbook');

function bilanRows(bilan) {
  const { lignes, recettes, solde } = bilan;
  const line = (poste, values) => ({ poste, realise: values.realise, aVenir: values.aVenir, prevision: values.realise + values.aVenir });
  const negative = values => ({ realise: -values.realise, aVenir: -values.aVenir });
  return [
    line('Billetterie, net des remboursements', lignes.billetterie),
    line('Sponsors (payé, puis accord à encaisser)', lignes.sponsors),
    line('Demandes de paiement (reçu, puis à recevoir)', lignes.paiements),
    line('Total des recettes', recettes),
    line('Notes de frais (remboursé, puis à rembourser)', negative(lignes.depenses)),
    { poste: 'Solde', realise: solde.realise, aVenir: solde.aVenir, prevision: solde.prevision },
  ];
}

function buildBilanWorkbook({ edition, bilan, ventes, parType }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Gertrude Festival';
  workbook.created = new Date();

  const rows = bilanRows(bilan);
  const sheet = addSheet(workbook, 'Bilan', [
    { header: 'Poste', key: 'poste', width: 48 }, { header: 'Réalisé', key: 'realise', format: 'euro', width: 16 },
    { header: 'À venir', key: 'aVenir', format: 'euro', width: 16 }, { header: 'Prévision', key: 'prevision', format: 'euro', width: 16 },
  ], rows);
  // Ligne 1 : en-têtes ; les totaux sont en gras
  rows.forEach((row, index) => {
    if (row.poste === 'Total des recettes' || row.poste === 'Solde') sheet.getRow(index + 2).font = { bold: true };
  });
  sheet.addRow([]);
  for (const note of [
    `Édition : ${edition.nom}`,
    'Frais Stripe non déduits.',
    'Dépenses : notes de frais déclarées sur le site uniquement.',
    'Sponsors : un accord sans montant renseigné compte pour zéro.',
  ]) sheet.addRow({ poste: note });
  sheet.autoFilter = null;

  addSheet(workbook, 'Billetterie', [
    { header: 'Date', key: 'date' }, { header: 'Référence paiement', key: 'reference', width: 24 }, { header: 'Billet', key: 'billet' },
    { header: 'Encaissé', key: 'montant', format: 'euro' }, { header: 'Code promo', key: 'promo' }, { header: 'Remboursé', key: 'rembourse', format: 'euro' },
    { header: 'Remboursé le', key: 'rembourse_le' }, { header: 'Référence remboursement', key: 'reference_remboursement', width: 24 }, { header: 'Net', key: 'net', format: 'euro' },
  ], ventes);

  addSheet(workbook, 'Billets par type', [
    { header: 'Type', key: 'nom' }, { header: 'Payants', key: 'billets', format: 'integer' }, { header: 'Offerts', key: 'offerts', format: 'integer' },
    { header: 'Encaissé', key: 'brut', format: 'euro' }, { header: 'Remboursé', key: 'rembourse', format: 'euro' }, { header: 'Net', key: 'net', format: 'euro' },
  ], parType.map(row => ({ ...row, net: row.brut - row.rembourse })));

  addSheet(workbook, 'Sponsors', [
    { header: 'Sponsor', key: 'nom' }, { header: 'Statut', key: 'statutLabel' }, { header: 'Montant', key: 'montant', format: 'euro' },
    { header: 'Dans le bilan', key: 'compte' }, { header: 'Contreparties', key: 'contreparties', width: 60, wrap: true },
  ], bilan.details.sponsors);

  addSheet(workbook, 'Demandes de paiement', [
    { header: 'Numéro', key: 'numero' }, { header: 'Créée le', key: 'cree_le' }, { header: 'Objet', key: 'objet', width: 40 },
    { header: 'Destinataire', key: 'destinataire_nom' }, { header: 'Montant', key: 'montant', format: 'euro' }, { header: 'Échéance', key: 'echeance' },
    { header: 'Statut', key: 'statutLabel' }, { header: 'Reçu le', key: 'recu_le' }, { header: 'Référence', key: 'reference' },
  ], bilan.details.paiements);

  addSheet(workbook, 'Notes de frais', [
    { header: 'Numéro', key: 'numero' }, { header: 'Date', key: 'date' }, { header: 'Objet', key: 'objet', width: 40 }, { header: 'Fournisseur', key: 'fournisseur' },
    { header: 'Catégorie', key: 'categorie' }, { header: 'Montant', key: 'montant', format: 'euro' }, { header: 'Justificatif', key: 'justificatifLabel' },
    { header: 'Demandeur', key: 'demandeur_nom' }, { header: 'Statut', key: 'statutLabel' }, { header: 'Remboursé', key: 'montant_rembourse', format: 'euro' },
    { header: 'Remboursé le', key: 'rembourse_le' }, { header: 'Moyen', key: 'moyenLabel' }, { header: 'Référence', key: 'reference' },
  ], bilan.details.depenses);

  return workbook;
}

module.exports = { buildBilanWorkbook };
