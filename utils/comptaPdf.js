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
// « l'exercice 2025-2026 », ou « l'exercice transitoire 2026-2027 » si le libellé commence déjà par « Exercice »
const lExercice = l => (/^exercice\s/i.test(l) ? `l'e${l.slice(1)}` : `l'exercice ${l}`);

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

// Pages de l'assemblée générale placées avant les comptes : convocation et ordre du jour, procuration,
// rapport d'activité. ag = { date, heure, lieu, ordre: [..], rapport, signataire }.
function pagesAg(doc, { nom, numero, exercice, ag }) {
  const quand = `${ag.date ? C.frDate(ag.date) : '(date à fixer)'}${ag.heure ? ` à ${ag.heure}` : ''}`;
  doc.font('Helvetica-Bold').fontSize(18).fillColor(BLEU).text(txt(nom), { align: 'center' });
  if (numero) doc.font('Helvetica').fontSize(9).fillColor(GRIS).text(txt(`ASBL · N° d'entreprise ${numero}`), { align: 'center' });
  doc.moveDown(1.5).font('Helvetica-Bold').fontSize(15).fillColor('black').text('Convocation à l\'assemblée générale', { align: 'center' });
  doc.moveDown(1).font('Helvetica').fontSize(10.5).text(txt('Chère membre, cher membre,'), { width: 483 }).moveDown(0.5)
    .text(txt(`Tu es convoqué(e) à l'assemblée générale ordinaire de ${nom}, le ${quand}${ag.lieu ? `, ${ag.lieu}` : ''}.`), { width: 483 }).moveDown(0.5)
    .text(txt(`Elle portera sur les comptes de ${lExercice(exercice.libelle)} (du ${C.frDate(exercice.debut)} au ${C.frDate(exercice.fin)}) et sur les points suivants :`), { width: 483 });
  doc.moveDown(0.6);
  (ag.ordre || []).forEach((point, i) => doc.font('Helvetica').fontSize(10.5).text(txt(`${i + 1}. ${point}`), 76, doc.y, { width: 463 }).moveDown(0.2));
  doc.x = 56;
  doc.moveDown(0.8).fontSize(10.5).text(txt('Les comptes, le budget et le rapport d\'activité sont joints à cette convocation. Si tu ne peux pas être présent(e), tu peux te faire représenter par un autre membre au moyen de la procuration ci-jointe, dans les limites prévues par les statuts.'), { width: 483 });
  doc.moveDown(1.5).text(txt(ag.signataire ? `Pour le conseil d'administration, ${ag.signataire}` : 'Pour le conseil d\'administration'), { width: 483 });
  doc.moveDown(1.5);
  note(doc, `Convocation à envoyer au moins 15 jours avant l'assemblée (article 9:12 du Code des sociétés et des associations), sauf délai plus long prévu par les statuts. Document préparé le ${C.frDate(C.today())}.`);

  // Procuration
  doc.addPage();
  doc.font('Helvetica-Bold').fontSize(15).fillColor(BLEU).text('Procuration', { align: 'center' }).fillColor('black');
  doc.moveDown(1.2).font('Helvetica').fontSize(10.5);
  const ligne = t => doc.text(txt(t), { width: 483 }).moveDown(0.9);
  ligne('Je soussigné(e) ..................................................................................., membre de l\'ASBL,');
  ligne(`donne procuration à ..................................................................................., membre de l'ASBL,`);
  ligne(`pour me représenter à l'assemblée générale de ${nom} du ${quand}, prendre part aux délibérations et voter en mon nom sur tous les points de l'ordre du jour.`);
  ligne('Instructions de vote éventuelles : ................................................................................................');
  ligne('Fait à ........................................, le ........................................');
  doc.moveDown(1).text(txt('Signature (précédée de la mention « Bon pour procuration ») :'), { width: 483 });
  doc.moveDown(3);
  note(doc, 'Le nombre de procurations qu\'un membre peut détenir peut être limité par les statuts.');

  // Rapport d'activité
  if (ag.rapport) {
    doc.addPage();
    doc.font('Helvetica-Bold').fontSize(15).fillColor(BLEU).text('Rapport d\'activité', { align: 'center' }).fillColor('black');
    doc.moveDown(1).font('Helvetica').fontSize(10.5).text(txt(ag.rapport), { width: 483, align: 'left' });
  }
  doc.addPage();
}

// Budget d'une édition (version de référence) avec les hypothèses du simulateur si elle en vient
async function sectionBudgetEdition(doc, db, editionId, numeroSection) {
  const ed = (await db.query('SELECT id, nom FROM editions WHERE id = $1', [editionId])).rows[0];
  const v = ed && (await db.query('SELECT id, nom, verrouillee, participants, simulation FROM compta_budget_versions WHERE edition_id = $1 AND reference', [ed.id])).rows[0];
  if (!v) return false;
  const lignes = await G.lignesVersion(db, v.id);
  const postes = (await db.query('SELECT id, libelle, sens FROM compta_postes ORDER BY sens DESC, ordre, libelle')).rows.filter(p => lignes[p.id]);
  titre(doc, `${numeroSection}. Budget proposé : ${ed.nom}`);
  note(doc, `Version « ${v.nom} »${v.verrouillee ? ', verrouillée' : ''}${v.participants ? `, ${v.participants} billets payés prévus` : ''}.`);
  const tot = sens => postes.filter(p => p.sens === sens).reduce((t, p) => t + lignes[p.id], 0);
  tableau(doc, [{ label: 'Poste', width: 363 }, { label: 'Budget', width: 120, align: 'right' }], [
    ...postes.filter(p => p.sens === 'recette').map(p => [p.libelle, eur(lignes[p.id])]), { cells: ['Total des recettes', eur(tot('recette'))], bold: true },
    ...postes.filter(p => p.sens === 'depense').map(p => [p.libelle, eur(lignes[p.id])]), { cells: ['Total des dépenses', eur(tot('depense'))], bold: true },
    { cells: ['Résultat budgété', eur(tot('recette') - tot('depense'))], bold: true },
  ]);
  const z = v.simulation && v.simulation.resume;
  if (z) {
    const p1 = n => `${String(Math.round((n || 0) * 10) / 10).replace('.', ',')} %`;
    tableau(doc, [{ label: 'Hypothèse du simulateur', width: 303 }, { label: 'Valeur', width: 180, align: 'right' }], [
      ['Billets payés', String(z.payants)], ['Taux de présence', `${p1(z.presence)} (${z.personnes} personnes)`], ['Prix moyen d\'entrée', eur(z.prix)],
      ['Boissons par présent', `${eur(z.bar)} (achats ${p1(z.coutBar)})`], ['Nourriture par présent', `${eur(z.resto)} (achats ${p1(z.coutResto)})`],
      ['Cotisations', `${z.membres} x ${eur(z.cotisation)}`], ['Dette à rattraper', eur(z.objectif)],
      { cells: ['Reste après remboursement de la dette', eur(z.reste)], bold: true },
    ]);
  }
  return true;
}

async function buildCloturePdf(db, exercice, opts = {}) {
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
  if (opts.ag) pagesAg(doc, { nom, numero, exercice, ag: opts.ag });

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

  // Dossier d'AG : budget de l'édition et décisions proposées
  let section = budgetSuivant && budgetSuivant.some(x => x.budget) ? 7 : 6;
  if (opts.ag && opts.ag.editionId && await sectionBudgetEdition(doc, db, opts.ag.editionId, section)) section++;
  if (opts.ag) {
    titre(doc, `${section}. Décisions proposées à l'assemblée`);
    const decisions = [
      `Approbation des comptes de ${lExercice(exercice.libelle)}.`,
      'Approbation du budget proposé.',
      'Décharge aux administrateurs pour leur gestion pendant l\'exercice.',
      ...(opts.ag.decisions || []),
    ];
    for (const d of decisions) doc.font('Helvetica').fontSize(10).text(txt(`- ${d}   Pour : .....   Contre : .....   Abstention : .....`), { width: 483 }).moveDown(0.3);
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

// Comptes de l'année civile, à joindre à la déclaration à l'impôt des personnes morales
async function buildAnneeCivilePdf(db, annee) {
  const S = require('./comptaSuivi');
  const [a, nom, numero] = await Promise.all([S.anneeCivile(db, annee), G.parametre(db, 'nom_asbl', 'Gertrude Festival ASBL'), G.parametre(db, 'numero_entreprise', '')]);
  const doc = buildDoc();
  doc.info.Title = `Comptes de l'année civile ${annee}`;
  doc.font('Helvetica-Bold').fontSize(20).fillColor(BLEU).text(txt(nom), { align: 'center' });
  if (numero) doc.font('Helvetica').fontSize(10).fillColor(GRIS).text(txt(`N° d'entreprise ${numero}`), { align: 'center' });
  doc.moveDown(1.2).font('Helvetica-Bold').fontSize(15).fillColor('black').text(txt(`État des recettes et des dépenses de l'année civile ${annee}`), { align: 'center' });
  doc.font('Helvetica').fontSize(10.5).text(txt(`Du ${C.frDate(a.debut)} au ${C.frDate(a.fin)}${a.enCours ? ` (arrêté au ${C.frDate(a.arret)})` : ''}`), { align: 'center' });
  note(doc, `Période imposable à l'impôt des personnes morales : l'année civile. Chiffres tirés du journal (comptabilité de caisse : une recette ou une dépense compte à sa date de règlement). Exercices comptables concernés : ${a.exercices.map(e => e.libelle).join(', ') || 'aucun'}.`);
  titre(doc, '1. Recettes et dépenses par rubrique');
  tableau(doc, [{ label: 'Rubrique', width: 363 }, { label: 'Montant', width: 120, align: 'right' }], [
    ...a.rubriques.filter(x => x.sens === 'recette').map(x => [x.label, eur(x.montant)]), { cells: ['Total des recettes', eur(a.recettes)], bold: true },
    ...a.rubriques.filter(x => x.sens === 'depense').map(x => [x.label, eur(x.montant)]), { cells: ['Total des dépenses', eur(a.depenses)], bold: true },
    { cells: ['Résultat de l\'année', eur(a.resultat)], bold: true },
  ]);
  titre(doc, '2. Détail par poste');
  tableau(doc, [{ label: 'Poste', width: 303 }, { label: 'Type', width: 60 }, { label: 'Montant', width: 120, align: 'right' }],
    a.postes.map(p => [p.libelle, p.sens === 'recette' ? 'Recette' : 'Dépense', eur(p.realise)]));
  titre(doc, `3. Situation au ${C.frDate(a.arret)}`);
  tableau(doc, [{ label: 'Élément', width: 363 }, { label: 'Montant', width: 120, align: 'right' }], [
    ['Trésorerie au 1er janvier', a.tresoDebut === null ? '-' : eur(a.tresoDebut)],
    ['Trésorerie à la fin de la période', a.tresoFin === null ? '-' : eur(a.tresoFin)],
    ['Stocks et matériel (valeur estimée)', eur(a.totalBiens)],
    ['Créances (recettes à encaisser)', eur(a.creances)],
    ['Dettes (dépenses à payer)', eur(a.dettes)],
    ['Avances de membres à rembourser', eur(a.dettesMembres)],
    { cells: ['Patrimoine net', a.patrimoineNet === null ? '-' : eur(a.patrimoineNet)], bold: true },
  ]);
  note(doc, `Document établi le ${C.frDate(C.today())} depuis le module Comptabilité. À faire valider par un comptable en cas de doute.`);
  return doc;
}

module.exports = { buildCloturePdf, buildAnneeCivilePdf };
