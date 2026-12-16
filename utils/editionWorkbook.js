// Classeur Excel d'une édition. Chaque feuille est un tableau simple, prêt à filtrer ou à croiser.
const ExcelJS = require('exceljs');
const { clockLabel } = require('./editionAnalysis');

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00007C' } };
const FORMATS = {
  euro: '#,##0.00 "€"',
  percent: '0 %',
  number: '#,##0.##',
  integer: '#,##0',
};
const STATUT_LABELS = {
  a_contacter: 'À contacter', contacte: 'Contacté', en_discussion: 'En discussion', accord: 'Accord', paye: 'Payé', refuse: 'Refusé',
};

function addSheet(workbook, name, columns, rows, options = {}) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map(column => ({ header: column.header, key: column.key, style: column.format ? { numFmt: FORMATS[column.format] } : {} }));
  sheet.addRows(rows);

  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = HEADER_FILL;
  header.alignment = { vertical: 'middle', wrapText: true };
  header.height = 32;

  columns.forEach((column, index) => {
    const longest = rows.reduce((max, row) => Math.max(max, String(row[column.key] ?? '').length), 0);
    sheet.getColumn(index + 1).width = column.width || Math.min(Math.max(longest + 2, Math.ceil(column.header.length * 0.7) + 2, 10), 60);
    if (column.wrap) sheet.getColumn(index + 1).alignment = { wrapText: true, vertical: 'top' };
  });
  if (rows.length) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

  for (const key of options.bars || []) {
    const position = columns.findIndex(column => column.key === key) + 1;
    const letter = sheet.getColumn(position).letter;
    if (rows.length) {
      sheet.addConditionalFormatting({
        ref: `${letter}2:${letter}${rows.length + 1}`,
        rules: [{ type: 'dataBar', cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF83F379' } }],
      });
    }
  }
  return sheet;
}

function summaryRows(a) {
  const { kpi } = a.core;
  const line = (indicateur, valeur, format) => ({ indicateur, valeur, format });
  return [
    line('Édition', a.edition.nom),
    line('Date de l\'événement', a.eventDay ? a.eventDay.split('-').reverse().join('/') : 'Non renseignée'),
    line('Lieu', a.edition.lieu || 'Non renseigné'),
    line('Billets valides (vendus et invitations)', kpi.emis, 'integer'),
    line('Billets vendus', kpi.vendus, 'integer'),
    line('Invitations', kpi.invitations, 'integer'),
    line('Billets remboursés', kpi.rembourses, 'integer'),
    line('Recette des billets', kpi.recette, 'euro'),
    line('Prix moyen d\'un billet vendu', kpi.prixMoyen, 'euro'),
    line('Commandes', kpi.commandes, 'integer'),
    line('Billets par commande, moyenne', a.ordersData.sizeStats.mean, 'number'),
    line('Billets par commande, médiane', a.ordersData.sizeStats.median, 'number'),
    line('Panier moyen', a.ordersData.basketStats.mean, 'euro'),
    line('Panier médian', a.ordersData.basketStats.median, 'euro'),
    line('Acheteurs identifiés', a.loyalty.acheteurs, 'integer'),
    line('Achat, jours avant le festival, moyenne', a.leadStats.mean, 'number'),
    line('Achat, jours avant le festival, médiane', a.leadStats.median, 'number'),
    line('Entrées scannées', kpi.entres, 'integer'),
    line('Taux de présence', kpi.presence, 'percent'),
    line('Heure moyenne d\'arrivée', clockLabel(a.arrivalStats.mean)),
    line('Heure médiane d\'arrivée', clockLabel(a.arrivalStats.median)),
    line('Premier quartile d\'arrivée', clockLabel(a.arrivalStats.q1)),
    line('Troisième quartile d\'arrivée', clockLabel(a.arrivalStats.q3)),
    line('Première entrée', clockLabel(a.arrivalStats.min)),
    line('Dernière entrée', clockLabel(a.arrivalStats.max)),
    line('Scans hors de la période du festival, exclus des heures', a.scansHorsEvenement, 'integer'),
  ];
}

const GUIDE = [
  ['Heures', 'Heure de Bruxelles. « (+1 j) » signale le lendemain du festival.'],
  ['Moyenne et médiane', 'La médiane partage les valeurs en deux moitiés. Elle résiste mieux que la moyenne aux valeurs extrêmes.'],
  ['Quartiles', 'La moitié centrale des arrivées se situe entre le premier et le troisième quartile.'],
  ['Billet vendu', 'Billet passé par le paiement ou un code promo à 100 %, hors remboursement.'],
  ['Présence', 'Part des billets scannés à l\'entrée. Une entrée non scannée compte comme absence.'],
  ['Acheteur', 'Regroupé par email, ou par compte à défaut. Une même personne avec deux adresses compte deux fois.'],
  ['Fiabilité', 'Selon l\'effectif : bonne à partir de 100, moyenne à partir de 30, faible en dessous.'],
  ['Limite', 'Ces chiffres décrivent des corrélations. Une hausse après une campagne n\'en prouve pas la cause.'],
  ['Non disponible', 'Visites par édition et paniers abandonnés : données non conservées. Âge, sexe et lieu de résidence : données non collectées.'],
  ['Non disponible', 'Doubles scans : conservés en mémoire le temps du festival seulement. Date de création des comptes : non enregistrée.'],
  ['Sponsors', 'Statut et montant de chaque partenaire pour cette édition. Le site public affiche les logos actuels, sans lien avec l\'édition.'],
  ['Campagnes', 'Campagnes envoyées pendant la période de vente de l\'édition. Elles ne sont pas rattachées à une édition.'],
];

function ticketRows(a, withPersonalData) {
  return a.core.tickets.map(t => ({
    billet: t.id,
    commande: t.orderId,
    acheteur: t.buyerId,
    ...(withPersonalData ? {
      nom: t.nom || '', email: t.email || '', telephone: t.telephone || '', session: t.stripe_session_id || '',
      remboursementId: t.stripe_refund_id || '', emisPar: t.generated_by || '',
    } : {}),
    type: t.type_nom,
    categorie: t.categorie,
    canal: t.canal,
    prixCatalogue: t.prix_catalogue,
    prixPaye: t.paid,
    remise: t.remise,
    promo: t.promo_code || '',
    achatDate: t.achat.slice(0, 10),
    achatHeure: t.achat.slice(11, 16),
    avantEvenement: t.leadDays,
    present: t.utilise ? 'Oui' : 'Non',
    arrivee: t.arrivalMinutes === null ? '' : clockLabel(t.arrivalMinutes),
    arriveeMinutes: t.arrivalMinutes === null ? null : Math.round(t.arrivalMinutes),
    rembourse: t.refunded ? 'Oui' : 'Non',
    montantRembourse: t.rembourse_montant,
  }));
}

function buildWorkbook(a, { withPersonalData }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Gertrude Festival';
  workbook.created = new Date();

  const summary = addSheet(workbook, 'Synthèse', [
    { header: 'Indicateur', key: 'indicateur', width: 52 }, { header: 'Valeur', key: 'valeur', width: 28 },
  ], summaryRows(a));
  summaryRows(a).forEach((row, index) => {
    const cell = summary.getCell(index + 2, 2);
    cell.alignment = { horizontal: 'left' };
    if (row.format) cell.numFmt = FORMATS[row.format];
  });

  addSheet(workbook, 'Enseignements', [
    { header: 'Thème', key: 'theme', width: 18 }, { header: 'Constat', key: 'texte', width: 95, wrap: true },
    { header: 'Effectif', key: 'effectif', format: 'integer', width: 10 }, { header: 'Fiabilité', key: 'fiabilite', width: 10 },
  ], a.insights);

  addSheet(workbook, 'Ventes par jour', [
    { header: 'Date', key: 'date' }, { header: 'Jours avant le festival', key: 'avantEvenement', format: 'integer' }, { header: 'Jour', key: 'jour' },
    { header: 'Billets vendus', key: 'vendus', format: 'integer' }, { header: 'Recette', key: 'recette', format: 'euro' },
    { header: 'Cumul', key: 'cumul', format: 'integer' }, { header: 'Part du total', key: 'partCumul', format: 'percent' },
    { header: 'Campagne envoyée', key: 'campagne' },
  ], a.sales, { bars: ['vendus'] });

  addSheet(workbook, 'Heures d\'achat', [
    { header: 'Heure', key: 'heure' }, { header: 'Billets vendus', key: 'vendus', format: 'integer' }, { header: 'Part', key: 'part', format: 'percent' },
  ], a.hours, { bars: ['vendus'] });

  addSheet(workbook, 'Jours d\'achat', [
    { header: 'Jour', key: 'jour' }, { header: 'Billets vendus', key: 'vendus', format: 'integer' }, { header: 'Part', key: 'part', format: 'percent' },
  ], a.weekdays, { bars: ['vendus'] });

  addSheet(workbook, 'Anticipation', [
    { header: 'Moment de l\'achat', key: 'tranche' }, { header: 'Billets vendus', key: 'vendus', format: 'integer' }, { header: 'Part', key: 'part', format: 'percent' },
    { header: 'Recette', key: 'recette', format: 'euro' }, { header: 'Prix moyen', key: 'prixMoyen', format: 'euro' },
    { header: 'Présence', key: 'presence', format: 'percent' }, { header: 'Arrivée médiane', key: 'arriveeMediane' },
  ], a.leadTable, { bars: ['vendus'] });

  addSheet(workbook, 'Types de billets', [
    { header: 'Billet', key: 'nom' }, { header: 'Catégorie', key: 'categorie' }, { header: 'Prix', key: 'prix', format: 'euro' }, { header: 'Stock', key: 'stock', format: 'integer' },
    { header: 'Émis', key: 'emis', format: 'integer' }, { header: 'Vendus', key: 'vendus', format: 'integer' }, { header: 'Remboursés', key: 'rembourses', format: 'integer' },
    { header: 'Recette', key: 'recette', format: 'euro' }, { header: 'Prix moyen payé', key: 'prixMoyen', format: 'euro' }, { header: 'Entrés', key: 'entres', format: 'integer' },
    { header: 'Présence', key: 'presence', format: 'percent' }, { header: 'Achat médian, jours avant', key: 'delaiMedian', format: 'number' }, { header: 'Arrivée médiane', key: 'arriveeMediane' },
  ], a.typeTable);

  addSheet(workbook, 'Commandes', [
    { header: 'Taille de commande', key: 'taille' }, { header: 'Commandes', key: 'commandes', format: 'integer' }, { header: 'Part', key: 'partCommandes', format: 'percent' },
    { header: 'Billets', key: 'billets', format: 'integer' }, { header: 'Panier moyen', key: 'panierMoyen', format: 'euro' }, { header: 'Présence', key: 'presence', format: 'percent' },
    { header: 'Écart médian entre arrivées, minutes', key: 'ecartMedianMinutes', format: 'integer' },
  ], a.ordersData.table, { bars: ['commandes'] });

  addSheet(workbook, 'Arrivées par 15 min', [
    { header: 'Créneau', key: 'creneau' }, { header: 'Entrées', key: 'entrees', format: 'integer' }, { header: 'Part', key: 'part', format: 'percent' },
    { header: 'Cumul', key: 'cumul', format: 'integer' }, { header: 'Part du total', key: 'partCumul', format: 'percent' }, { header: 'Passage programmé', key: 'scene' },
  ], a.arrivalSlots, { bars: ['entrees'] });

  addSheet(workbook, 'Heures d\'arrivée', [
    { header: 'Groupe', key: 'groupe' }, { header: 'Arrivées', key: 'arrivees', format: 'integer' }, { header: 'Moyenne', key: 'moyenne' }, { header: 'Médiane', key: 'mediane' },
    { header: 'Premier quartile', key: 'q1' }, { header: 'Troisième quartile', key: 'q3' }, { header: 'Première', key: 'premiere' }, { header: 'Dernière', key: 'derniere' },
  ], a.arrivalGroups);

  addSheet(workbook, 'Lineup et arrivées', [
    { header: 'Artiste', key: 'nom' }, { header: 'Passage', key: 'heure' }, { header: 'Arrivées dans les 30 min avant', key: 'avant', format: 'integer' },
    { header: 'Arrivées dans les 30 min après', key: 'apres', format: 'integer' }, { header: 'Déjà entrés au début', key: 'dejaEntres', format: 'integer' },
  ], a.lineup);

  addSheet(workbook, 'Codes promo', [
    { header: 'Code', key: 'code' }, { header: 'Réduction', key: 'reduction' }, { header: 'Limite', key: 'limite', format: 'integer' }, { header: 'Billets', key: 'billets', format: 'integer' },
    { header: 'Commandes', key: 'commandes', format: 'integer' }, { header: 'Recette', key: 'recette', format: 'euro' }, { header: 'Remises', key: 'remise', format: 'euro' }, { header: 'Présence', key: 'presence', format: 'percent' },
  ], a.promos);

  addSheet(workbook, 'Invitations', [
    { header: 'Source', key: 'source' }, { header: 'Émises', key: 'emis', format: 'integer' }, { header: 'Entrées', key: 'entres', format: 'integer' },
    { header: 'Présence', key: 'presence', format: 'percent' }, { header: 'Arrivée médiane', key: 'arriveeMediane' },
  ], a.invitations);

  addSheet(workbook, 'Fidélité', [
    { header: 'Indicateur', key: 'indicateur', width: 52 }, { header: 'Valeur', key: 'valeur', width: 16 },
  ], [
    { indicateur: 'Acheteurs identifiés', valeur: a.loyalty.acheteurs },
    { indicateur: 'Nouveaux acheteurs', valeur: a.loyalty.nouveaux },
    { indicateur: 'Acheteurs déjà venus', valeur: a.loyalty.fideles },
    { indicateur: 'Part des acheteurs déjà venus', valeur: a.loyalty.partFideles === null ? 'Première édition' : `${Math.round(a.loyalty.partFideles * 100)} %` },
    { indicateur: 'Édition précédente', valeur: a.loyalty.precedente || 'Aucune' },
    { indicateur: 'Acheteurs de l\'édition précédente', valeur: a.loyalty.acheteursPrecedente },
    { indicateur: 'Revenus cette année', valeur: a.loyalty.revenus },
    { indicateur: 'Taux de retour', valeur: a.loyalty.retention === null ? 'Non disponible' : `${Math.round(a.loyalty.retention * 100)} %` },
    { indicateur: 'Billets vendus sans acheteur identifiable', valeur: a.loyalty.nonIdentifies },
  ]);

  addSheet(workbook, 'Campagnes email', [
    { header: 'Envoi', key: 'date' }, { header: 'Objet', key: 'sujet' }, { header: 'Segment', key: 'segment' }, { header: 'Envoyés', key: 'envoyes', format: 'integer' }, { header: 'Échecs', key: 'echecs', format: 'integer' },
    { header: 'Ventes 3 jours avant', key: 'avant', format: 'integer' }, { header: 'Ventes 3 jours après', key: 'apres', format: 'integer' },
  ], a.campaigns);

  addSheet(workbook, 'Comparaison éditions', [
    { header: 'Édition', key: 'nom' }, { header: 'Année', key: 'annee' }, { header: 'Vendus', key: 'vendus', format: 'integer' }, { header: 'Invitations', key: 'invitations', format: 'integer' },
    { header: 'Remboursés', key: 'rembourses', format: 'integer' }, { header: 'Recette', key: 'recette', format: 'euro' }, { header: 'Prix moyen', key: 'prixMoyen', format: 'euro' }, { header: 'Commandes', key: 'commandes', format: 'integer' },
    { header: 'Billets par commande', key: 'billetsParCommande', format: 'number' }, { header: 'Achat médian, jours avant', key: 'delaiMedian', format: 'number' },
    { header: 'Entrés', key: 'entres', format: 'integer' }, { header: 'Présence', key: 'presence', format: 'percent' }, { header: 'Arrivée médiane', key: 'arriveeMediane' },
  ], a.comparison);

  addSheet(workbook, 'Sponsors', [
    { header: 'Sponsor', key: 'nom' }, { header: 'Statut', key: 'statut' }, { header: 'Montant', key: 'montant', format: 'euro' }, { header: 'Sur le site', key: 'site' },
  ], a.sponsors.map(s => ({
    nom: s.nom, statut: STATUT_LABELS[s.statut] || s.statut, montant: s.montant, site: s.sponsor_id ? (s.affiche ? 'Affiché' : 'Masqué') : 'Non',
  })));

  addSheet(workbook, 'Billets', [
    { header: 'Billet', key: 'billet' }, { header: 'Commande', key: 'commande' }, { header: 'Acheteur', key: 'acheteur' },
    ...(withPersonalData ? [
      { header: 'Nom', key: 'nom' }, { header: 'Email', key: 'email' }, { header: 'Téléphone', key: 'telephone' }, { header: 'Paiement Stripe', key: 'session', width: 22 },
      { header: 'Remboursement Stripe', key: 'remboursementId', width: 22 }, { header: 'Émis par', key: 'emisPar' },
    ] : []),
    { header: 'Type', key: 'type' }, { header: 'Catégorie', key: 'categorie' }, { header: 'Canal', key: 'canal' }, { header: 'Prix catalogue', key: 'prixCatalogue', format: 'euro' },
    { header: 'Prix payé', key: 'prixPaye', format: 'euro' }, { header: 'Remise', key: 'remise', format: 'euro' }, { header: 'Code promo', key: 'promo' }, { header: 'Date d\'achat', key: 'achatDate' },
    { header: 'Heure d\'achat', key: 'achatHeure' }, { header: 'Jours avant le festival', key: 'avantEvenement', format: 'integer' }, { header: 'Présent', key: 'present' }, { header: 'Arrivée', key: 'arrivee' },
    { header: 'Arrivée, minutes depuis minuit', key: 'arriveeMinutes', format: 'integer' }, { header: 'Remboursé', key: 'rembourse' }, { header: 'Montant remboursé', key: 'montantRembourse', format: 'euro' },
  ], ticketRows(a, withPersonalData));

  addSheet(workbook, 'Mode d\'emploi', [
    { header: 'Sujet', key: 'sujet', width: 22 }, { header: 'Explication', key: 'texte', width: 110, wrap: true },
  ], GUIDE.map(([sujet, texte]) => ({ sujet, texte })));

  return workbook;
}

module.exports = { buildWorkbook, addSheet, FORMATS, STATUT_LABELS };
