// Dossier de clôture d'un exercice, en PDF, pour l'assemblée générale : état des recettes et dépenses,
// compte de résultat avec le budget, résultat par édition, trésorerie et rapprochement bancaire, état du
// patrimoine, dettes envers les membres et notes. Polices standard du PDF : le texte est ramené au jeu
// de caractères qu'elles savent afficher.
const PDFDocument = require('pdfkit');
const C = require('./compta');
const G = require('./comptaGestion');
const B = require('./comptaBanque');

const BLEU = '#00007C';
const GRIS = '#666666';
const txt = s => String(s == null ? '' : s).replace(/[  ]/g, ' ').replace(/−/g, '-').replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(/–|—/g, '-').replace(/…/g, '...');
const eur = n => txt(C.euro(n));

function buildDoc() {
  return new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 56, left: 56, right: 56 }, bufferPages: true, info: { Title: 'Dossier de clôture', Author: 'Gertrude Festival ASBL' } });
}

function titre(doc, t) {
  if (doc.y > 680) doc.addPage();
  doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).fillColor(BLEU).text(txt(t));
  doc.moveTo(56, doc.y + 2).lineTo(539, doc.y + 2).strokeColor(BLEU).lineWidth(0.8).stroke();
  doc.moveDown(0.6).fillColor('black');
}
function note(doc, t) {
  doc.font('Helvetica-Oblique').fontSize(8.5).fillColor(GRIS).text(txt(t), { width: 483 }).fillColor('black').moveDown(0.3);
}

// Tableau simple : colonnes { label, width, align }, lignes de cellules ; { bold: true } pour un total.
function tableau(doc, colonnes, lignes) {
  const x0 = 56;
  const ligne = (cells, { bold = false, entete = false } = {}) => {
    if (doc.y > 760) doc.addPage();
    const y = doc.y;
    let x = x0;
    const h = Math.max(...cells.map((c, i) => doc.font(bold || entete ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).heightOfString(txt(c), { width: colonnes[i].width - 6 }))) + 6;
    if (entete) doc.rect(x0, y, colonnes.reduce((t, c) => t + c.width, 0), h).fill('#EEF0F8').fillColor('black');
    cells.forEach((c, i) => {
      doc.font(bold || entete ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(entete ? BLEU : 'black')
        .text(txt(c), x + 3, y + 3, { width: colonnes[i].width - 6, align: colonnes[i].align || 'left' });
      x += colonnes[i].width;
    });
    doc.y = y + h;
    doc.moveTo(x0, doc.y).lineTo(x0 + colonnes.reduce((t, c) => t + c.width, 0), doc.y).strokeColor('#DDDDDD').lineWidth(0.5).stroke();
  };
  ligne(colonnes.map(c => c.label), { entete: true });
  for (const l of lignes) ligne(l.cells || l, { bold: l.bold });
  doc.x = x0;
  doc.moveDown(0.4);
}

async function buildCloturePdf(db, exercice) {
  const [r, repartition, nom, numero, membres, comptes] = await Promise.all([
    C.rapport(db, exercice), C.repartitionEditions(db, exercice), G.parametre(db, 'nom_asbl', 'Gertrude Festival ASBL'),
    G.parametre(db, 'numero_entreprise', ''), G.membres(db, null),
    db.query(`SELECT id, nom FROM compta_comptes WHERE type IN ('banque', 'en_ligne', 'terminal') AND actif`),
  ]);
  const exercices = await C.listExercices(db);
  const suivant = exercices.find(e => e.debut === C.shiftDate(exercice.fin, 1));
  const budgetSuivant = suivant ? await C.resultatParPoste(db, suivant) : null;
  const banques = [];
  for (const c of comptes.rows) banques.push({ ...c, etat: await B.etat(db, c.id) });

  const doc = buildDoc();

  // Page de garde
  doc.font('Helvetica-Bold').fontSize(22).fillColor(BLEU).text(txt(nom), { align: 'center' });
  if (numero) doc.font('Helvetica').fontSize(10).fillColor(GRIS).text(txt(`N° d'entreprise ${numero}`), { align: 'center' });
  doc.moveDown(2).font('Helvetica-Bold').fontSize(16).fillColor('black').text(txt(`Comptes annuels : ${exercice.libelle}`), { align: 'center' });
  doc.font('Helvetica').fontSize(11).text(txt(`Du ${C.frDate(exercice.debut)} au ${C.frDate(exercice.fin)}`), { align: 'center' });
  doc.moveDown(0.5).fontSize(10).fillColor(GRIS)
    .text(txt(r.enCours ? `Exercice en cours : chiffres arrêtés au ${C.frDate(r.arret)}.` : `Exercice ${exercice.statut === 'cloture' ? 'clôturé' : 'terminé, non clôturé'}.`), { align: 'center' })
    .text(txt(`Document établi le ${C.frDate(C.today())}, à soumettre à l'assemblée générale.`), { align: 'center' });
  doc.moveDown(2).fillColor('black').font('Helvetica-Bold').fontSize(11).text('En bref');
  doc.font('Helvetica').fontSize(10)
    .text(txt(`Recettes : ${C.euro(r.recettes.realise)}   ·   Dépenses : ${C.euro(r.depenses.realise)}   ·   Résultat : ${C.euro(r.resultat.realise)}`))
    .text(txt(`Trésorerie au ${C.frDate(r.arret)} : ${C.euro(r.patrimoine.tresorerie)}   ·   Patrimoine net : ${C.euro(r.patrimoine.net)}`));

  // 1. État des recettes et dépenses
  titre(doc, '1. État des recettes et dépenses');
  const rub = sens => r.rubriques.filter(x => x.sens === sens).map(x => [x.label, eur(x.montant)]);
  tableau(doc, [{ label: 'Rubrique', width: 363 }, { label: 'Montant', width: 120, align: 'right' }], [
    ...rub('recette'), { cells: ['Total des recettes', eur(r.recettes.realise)], bold: true },
    ...rub('depense'), { cells: ['Total des dépenses', eur(r.depenses.realise)], bold: true },
    { cells: ['Résultat de l\'exercice', eur(r.resultat.realise)], bold: true },
  ]);
  note(doc, 'Comptabilité simplifiée de petite ASBL, tenue en comptabilité de caisse : une recette ou une dépense compte à sa date de règlement. Rattachement des postes aux rubriques à valider avec un comptable.');

  // 2. Compte de résultat par poste
  titre(doc, '2. Compte de résultat par poste');
  const parPoste = sens => r.postes.filter(p => p.sens === sens && (p.realise || p.budget)).map(p => [p.libelle, p.budget ? eur(p.budget) : '-', eur(p.realise), p.budget ? eur(p.realise - p.budget) : '-']);
  tableau(doc, [{ label: 'Poste', width: 213 }, { label: 'Budget', width: 90, align: 'right' }, { label: 'Réalisé', width: 90, align: 'right' }, { label: 'Écart', width: 90, align: 'right' }], [
    { cells: ['Recettes', '', '', ''], bold: true }, ...parPoste('recette'),
    { cells: ['Total des recettes', eur(r.recettes.budget), eur(r.recettes.realise), eur(r.recettes.realise - r.recettes.budget)], bold: true },
    { cells: ['Dépenses', '', '', ''], bold: true }, ...parPoste('depense'),
    { cells: ['Total des dépenses', eur(r.depenses.budget), eur(r.depenses.realise), eur(r.depenses.realise - r.depenses.budget)], bold: true },
    { cells: ['Résultat', eur(r.resultat.budget), eur(r.resultat.realise), ''], bold: true },
  ]);

  // 3. Par édition
  if (repartition.length) {
    titre(doc, '3. Résultat par édition du festival');
    tableau(doc, [{ label: 'Édition', width: 213 }, { label: 'Recettes', width: 90, align: 'right' }, { label: 'Dépenses', width: 90, align: 'right' }, { label: 'Résultat', width: 90, align: 'right' }],
      [...repartition.map(x => [x.nom, eur(x.recettes), eur(x.depenses), eur(x.resultat)]),
        { cells: ['Exercice', eur(r.recettes.realise), eur(r.depenses.realise), eur(r.resultat.realise)], bold: true }]);
    note(doc, 'Mouvements réglés pendant l\'exercice. Une édition peut chevaucher deux exercices : ses comptes complets figurent dans la vue par édition du site.');
  }

  // 4. Trésorerie
  titre(doc, '4. Trésorerie');
  tableau(doc, [{ label: 'Compte', width: 183 }, { label: 'Ouverture', width: 75, align: 'right' }, { label: 'Entrées', width: 75, align: 'right' }, { label: 'Sorties', width: 75, align: 'right' }, { label: 'Solde', width: 75, align: 'right' }],
    [...r.comptes.filter(c => c.actif || c.solde || c.ouverture).filter(c => c.type !== 'membre').map(c => [c.nom, eur(c.ouverture), eur(c.entrees), eur(c.sorties), eur(c.solde)]),
      { cells: ['Total (hors comptes de membres)', '', '', '', eur(r.comptes.filter(c => c.type !== 'membre').reduce((t, c) => t + c.solde, 0))], bold: true }]);
  for (const b of banques) {
    if (!b.etat.rapproche && !b.etat.a_traiter) continue;
    note(doc, `${b.nom} : ${b.etat.rapproche} mouvement(s) bancaire(s) rapproché(s) avec le journal, ${b.etat.a_traiter} encore à traiter.`);
  }
  if (r.ecartTresorerie) note(doc, `Attention : la trésorerie d'ouverture plus le résultat diffère de ${C.euro(r.ecartTresorerie)} de la trésorerie de clôture.`);

  // 5. Patrimoine
  titre(doc, `5. État du patrimoine au ${C.frDate(r.arret)}`);
  const p = r.patrimoine;
  const dusMembres = membres.filter(m => m.du > 0.005);
  const totalDus = C.round(dusMembres.reduce((t, m) => t + m.du, 0));
  const tresoHorsMembres = C.round(r.comptes.filter(c => c.type !== 'membre').reduce((t, c) => t + c.solde, 0));
  tableau(doc, [{ label: 'Élément', width: 363 }, { label: 'Montant', width: 120, align: 'right' }], [
    { cells: ['Avoirs', ''], bold: true },
    ['Trésorerie (comptes bancaires et caisses)', eur(tresoHorsMembres)],
    ...p.biensParCategorie.map(c => [c.label, eur(c.montant)]),
    ['Créances (recettes à encaisser)', eur(p.totalCreances)],
    { cells: ['Total des avoirs', eur(tresoHorsMembres + p.totalBiens + p.totalCreances)], bold: true },
    { cells: ['Dettes', ''], bold: true },
    ['Fournisseurs et autres dettes (dépenses à payer)', eur(p.totalDettes)],
    ['Dettes envers des membres (avances à rembourser)', eur(totalDus)],
    { cells: ['Total des dettes', eur(p.totalDettes + totalDus)], bold: true },
    { cells: ['Patrimoine net', eur(tresoHorsMembres + p.totalBiens + p.totalCreances - p.totalDettes - totalDus)], bold: true },
  ]);
  if (dusMembres.length) note(doc, `Avances à rembourser : ${dusMembres.map(m => `${m.nom} ${C.euro(m.du)}`).join(', ')}.`);
  if (p.biens.length) note(doc, `Biens (valeur estimée) : ${p.biens.map(b => `${b.nom}${b.quantite !== 1 ? ` (${String(b.quantite).replace('.', ',')} × ${C.euro(b.valeur_unitaire)})` : ''} ${C.euro(b.valeur)}`).join(', ')}.`);
  else note(doc, 'Aucun stock ni matériel inscrit au patrimoine.');
  note(doc, 'Droits et engagements hors bilan : à compléter si nécessaire avant l\'assemblée.');

  // 6. Budget de l'exercice suivant
  if (budgetSuivant && budgetSuivant.some(x => x.budget)) {
    titre(doc, `6. Budget proposé pour l'exercice ${suivant.libelle}`);
    const bud = sens => budgetSuivant.filter(x => x.sens === sens && x.budget).map(x => [x.libelle, eur(x.budget)]);
    const tot = sens => budgetSuivant.filter(x => x.sens === sens).reduce((t, x) => t + x.budget, 0);
    tableau(doc, [{ label: 'Poste', width: 363 }, { label: 'Budget', width: 120, align: 'right' }], [
      ...bud('recette'), { cells: ['Total des recettes', eur(tot('recette'))], bold: true },
      ...bud('depense'), { cells: ['Total des dépenses', eur(tot('depense'))], bold: true },
      { cells: ['Résultat budgété', eur(tot('recette') - tot('depense'))], bold: true },
    ]);
  }

  // Notes et signatures
  titre(doc, 'Notes');
  const notes = [
    'Les écritures, leurs pièces justificatives et l\'historique de chaque modification sont consultables dans le module Comptabilité du site.',
    r.controles.sans_justificatif ? `${r.controles.sans_justificatif} dépense(s) payée(s) sans justificatif au moment de l'édition de ce dossier.` : 'Toutes les dépenses payées ont une pièce justificative.',
  ];
  for (const n of notes) doc.font('Helvetica').fontSize(9.5).text(txt(`- ${n}`), { width: 483 }).moveDown(0.2);
  doc.moveDown(2).font('Helvetica').fontSize(10);
  const y = doc.y;
  doc.text('Le trésorier', 56, y).text('Pour le conseil d\'administration', 320, y);
  doc.moveDown(3);

  // Numéros de page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    // Pied de page dans la marge du bas : sans cela, PDFKit ouvrirait une page vide
    const marge = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(GRIS).text(txt(`${nom} · ${exercice.libelle} · page ${i + 1}/${range.count}`), 56, 805, { width: 483, align: 'center', lineBreak: false });
    doc.page.margins.bottom = marge;
  }
  return doc;
}

module.exports = { buildCloturePdf };
