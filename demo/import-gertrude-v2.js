// Import v2, sur le site de TEST uniquement : reconstruit les comptes 2026-2027 à partir de l'extrait ING
// (au centime près, solde 1 124,32 € au 15/12/2026) au lieu du compte provisoire « à ventiler » de l'import v1.
// - exercice 2025-2026 : laissé tel qu'approuvé ; les deux sponsors 2025 payés en retard y sont rattachés à
//   l'édition 2025, et les deux mouvements omis du bilan sont régularisés au 01/05/2026
// - mouvements ING de mai à décembre 2026 : une écriture chacun (le versement SumUp en trois parts)
// - comptes de membres : avances de Bernard, Théotime et Juliette, prêts pour payer Marka et Nams
// - caisses du festival, fréquentation, sponsors, budgets 2026 (trois versions), membres et cotisations
// Les extraits CSV ne sont pas dans le dépôt : les importer dans l'onglet Banque pour le rapprochement.
const MOUVEMENTS = require('./mouvements-ing-2026');

const MARKER = 'demo_import_gertrude_v2';
const AUTEUR = 'Import de l\'extrait ING du 15/12/2026';
const REGUL = '2026-05-01';
const JOUR_J = '2026-06-27';

const MEMBRES = ['Bernard Kamp', 'Théotime Jans', 'Juliette Grégoire', 'Guillaume Feron', 'Cyprien Kool', 'Liliane Hangx', 'Jules Degrune', 'Pierre Baudour', 'Tanguy Kamp'];

// Nom de la contrepartie bancaire → membre
const QUI = [[/BERNARD KAMP/i, 'Bernard Kamp'], [/THEOTIME|Jans Theotime/i, 'Théotime Jans'], [/GREGOIRE JULIETTE/i, 'Juliette Grégoire'], [/GUILLAUME FERON/i, 'Guillaume Feron'],
  [/KOOL CYPRIEN/i, 'Cyprien Kool'], [/LILIANE HANGX/i, 'Liliane Hangx'], [/Jules Degrune/i, 'Jules Degrune'], [/PIERRE BAUDOUR/i, 'Pierre Baudour'], [/TANGUY KAMP/i, 'Tanguy Kamp']];
const membreDe = cp => (QUI.find(([re]) => re.test(cp)) || [])[1] || null;

const SPONSORS_BANQUE = [[/NADINE PRAT/i, 'Bar-resto Chenois'], [/MANFROY/i, 'Manfroy'], [/VANDERGOOTEN/i, 'Coiffeur Paul'], [/BBSB TECH/i, 'Belwatech'], [/ARAUCARIA/i, 'Araucaria'],
  [/DEVAFONA/i, 'Devafona'], [/AK ONE/i, 'Carrefour Express'], [/POWERLEAZ/i, 'Power Leaz'], [/WISHELF/i, 'Wishelf'], [/WALMAC/i, 'Walmac Factory']];

// Dépenses payées par la banque : [motif sur contrepartie + communication, poste, libellé, édition 2026 ?]
const DEPENSES_BANQUE = [
  [/Bernard Kamp.*Vente 24 Gertrude/i, 'D-BAR', 'Bières Gertrude (24 blondes) remboursées à Bernard — à préciser', true],
  [/Bernard Kamp.*24 bieres de C and B/i, 'D-BAR', 'Bières Cheers & Buddies (24) avancées par Bernard', true],
  [/Aperol/i, 'D-BAR', 'Apérol et Pulco (avancés par Jules)', true],
  [/Vodka/i, 'D-BAR', 'Vodka, Curaçao et Monin (avancés par Jules)', true],
  [/jus d orange/i, 'D-BAR', 'Jus d\'orange (avancé par Jules)', true],
  [/Vistaprint/i, 'D-COM', 'Flyers Vistaprint (avancés par Jules)', true],
  [/province du brabant/i, 'D-LOC', 'Prêt de matériel de la Province (cotisation 2026)', true],
  [/etiquettes bieres/i, 'D-BAR', 'Étiquettes des bières (avancées par Théotime)', true],
  [/Alain Moons/i, 'D-ASSU', 'Assurance matériel et responsabilité civile (AG, courtier Moons)', true],
  [/Remboursement Ava/i, 'D-BAR', 'Achat Ava (avancé par Guillaume)', true],
  [/bonbonnes gaz/i, 'D-BAR', 'Bonbonnes de gaz pour la friteuse (avancées par Guillaume)', true],
  [/friteuses/i, 'D-BAR', 'Location des friteuses (avancée par Guillaume)', true],
  [/Remboursement boissons/i, 'D-BAR', 'Boissons (avancées par Guillaume)', true],
  [/colruyt/i, 'D-BAR', 'Courses Colruyt (avancées par Guillaume)', true],
  [/essence generateur/i, 'D-LOG', 'Essence du générateur (avancée par Guillaume)', true],
  [/eau ordal/i, 'D-BAR', 'Eau Ordal (avancée par Guillaume)', true],
  [/N'Gom Samuel/i, 'D-ART', 'Cachet de Nams', true],
  [/^MARKA/i, 'D-ART', 'Cachet de Marka', true],
  [/Dachraoui/i, 'D-LOG', 'Location du camion (25 et 29/06)', true],
  [/SGAT/i, 'D-LOC', 'Centre de prêt de matériel (SGAT)', true],
  [/ARTISIUM/i, 'D-ART', 'Cachet de Noémie Cruysmans (Artisium)', true],
  [/Tim Kerkhof/i, 'D-BAR', 'Softs (Flex Delivery)', true],
  [/Vvp Solutions/i, 'D-TECH', 'Location du matériel son (VVP Solutions)', true],
  [/SABAM|UNISONO/i, 'D-TAXE', 'Droits d\'auteur (Unisono)', true],
  [/Blacksmith/i, 'D-BAR', 'Bières BS (106 bouteilles)', true],
  [/AVL AYWIERS/i, 'D-BAR', 'Bières de la brasserie Lutgarde', true],
  [/Pourbaix/i, 'D-LOGI', 'Rachat du site internet', false],
];

// Payé de leur poche par des membres (fichier du trésorier, 22/09/2026) : dû par l'ASBL
const AVANCES = {
  'Bernard Kamp': [
    [JOUR_J, 484, 'D-LOG', 'Toilettes (WC Namurois)'], ['2026-06-25', 28.57, 'D-LOG', 'Carburant camion'], ['2026-06-29', 32.45, 'D-LOG', 'Carburant camion'],
    ['2026-06-29', 160, 'D-LOG', 'Transport avec le tracteur de la ferme (25 et 29/06)'], [JOUR_J, 26.4, 'D-ADM', 'Plastification des menus (Bureau Vallée)'],
    [JOUR_J, 9.18, 'D-LOG', 'Sacs poubelles'], [JOUR_J, 16.15, 'D-ADM', 'Carnets de reçus et tickets (Bureau Vallée)'], [JOUR_J, 8, 'D-COM', 'Copies couleur (Bureau Vallée)'],
    [JOUR_J, 3.5, 'D-COM', 'Impression en A2 (Bureau Vallée)'], [JOUR_J, 81.4, 'D-BAR', 'Bières La Gertrude (37 bouteilles vendues, Cheers & Buddies)'],
    [JOUR_J, 49.32, 'D-BAR', 'Glace'], [JOUR_J, 70.05, 'D-COM', 'Stickers (montant déduit du total de 1 190,29 € avancé par Bernard) — à vérifier'],
    [JOUR_J, 221.27, 'D-AUTR', 'Part 2026 du matériel avancé par Bernard en 2025 (amortissement sur 3 éditions)'],
  ],
  'Théotime Jans': [
    ['2026-06-14', 25.89, 'D-BAR', 'Étiquettes des bières (Cheers & Buddies)'], [JOUR_J, 94.25, 'D-COM', 'Affiches A3 et A2'], [JOUR_J, 10, 'D-COM', 'Boost Instagram'],
    [JOUR_J, 50, 'D-COM', 'Bracelets'], [JOUR_J, 34.62, 'D-BAR', 'Étiquettes des bières (BS)'], [JOUR_J, 15, 'D-COM', 'Boost Instagram (bis)'],
    [JOUR_J, 18.33, 'D-AUTR', 'Part 2026 des cruches achetées en 2025 (amortissement sur 3 éditions)'], [JOUR_J, 70, 'D-LOC', 'Générateur de secours (PROLOC)'],
  ],
  'Juliette Grégoire': [[JOUR_J, 50, 'D-ART', 'Nourriture des artistes (catering)'], [JOUR_J, 50, 'D-COM', 'Bracelets']],
};

// Factures du fichier sans paiement visible à la banque ni sur un compte de membre : à vérifier
const DETTES = [
  [JOUR_J, 400, 'D-TECH', 'Prestation son et lumière de Paul (équipe Tuidara)', 'Paul (équipe Tuidara)', '2026-10-30'],
  [JOUR_J, 100, 'D-LOC', 'Défraiement de la Ferme Sainte-Gertrude', 'Ferme Sainte-Gertrude', null],
  [JOUR_J, 500, 'D-ASSU', 'Franchise d\'assurance — à vérifier : une franchise ne se paie qu\'en cas de sinistre', null, null],
  [JOUR_J, 38, 'D-COM', 'Impressions des dossiers sponsors', null, null],
  [JOUR_J, 9.95, 'D-BAR', 'Envoi des étiquettes à Cheers & Buddies', 'bpost', null],
  [JOUR_J, 3.5, 'D-COM', 'Impression NB en A2 (Bureau Vallée)', 'Bureau Vallée', null],
];

const CREANCES = [['Du Pain Une Fois', 150], ['Indie', 150]];

// Sponsors suivis sur le site, édition 2026 : [nom, statut, montant, note]
const SPONSORS_2026 = [
  ['Du Pain Une Fois', 'accord', 150, null], ['Manfroy', 'paye', 150, null], ['Coiffeur Paul', 'paye', 200, null], ['Carrefour Express', 'paye', 300, null],
  ['Araucaria', 'paye', 100, null], ['Power Leaz', 'paye', 300, null], ['Belwatech', 'paye', 300, null], ['Devafona', 'paye', 500, null], ['Charles Luel', 'paye', 50, null],
  ['Walmac Factory', 'paye', 150, 'Le fichier du trésorier indiquait 300 € (?) ; 150 € reçus le 17/09/2026.'], ['Indie', 'accord', 150, null],
  ['Bar-resto Chenois', 'paye', 150, null], ['Wishelf', 'paye', 1100, 'Sponsoring de 1 100 € (et non 400 €).'],
];

// Budgets de l'édition 2026 : [nom, référence, participants, lignes]
const BUDGETS_2026 = [
  ['Budget 2026', true, 350, { 'R-SPON': 7000, 'R-BILL': 4200, 'R-BAR': 4863, 'R-STAN': 250, 'D-ART': 3900, 'D-TECH': 2046, 'D-BAR': 3242, 'D-COM': 750, 'D-LOC': 482, 'D-ASSU': 366.5, 'D-TAXE': 300, 'D-LOG': 1444, 'D-AUTR': 1051.71 },
    'Fichier « Budget 2026 » : 13 582,21 € de dépenses, 16 313 € de recettes (dont 473,70 € de solde dû à Bernard et 578,01 € d\'imprévus en « Autres dépenses »).'],
  ['Budget 2026 révisé (11 880 €)', false, 350, { 'R-SPON': 3000, 'R-BILL': 4200, 'R-BAR': 4863, 'R-STAN': 250, 'D-ART': 3400, 'D-TECH': 1946, 'D-BAR': 3242, 'D-COM': 600, 'D-LOC': 482, 'D-ASSU': 350, 'D-TAXE': 300, 'D-LOG': 1044, 'D-AUTR': 516 },
    'Fichier « BUDGET_2026 » : 11 880 € de dépenses, 12 313 € de recettes.'],
  ['Budget Gertrude 2026 (3)', false, 500, { 'R-SPON': 2000, 'R-BILL': 5000, 'R-BAR': 4428, 'R-STAN': 500, 'D-ART': 3400, 'D-TECH': 2296, 'D-BAR': 3680, 'D-BENE': 200, 'D-COM': 750, 'D-LOC': 682, 'D-ASSU': 350, 'D-TAXE': 500, 'D-LOG': 1904, 'D-AUTR': 592.9 },
    'Fichier « Budget Gertrude 2026 (3) » : 14 354,90 € de dépenses, 11 928 € de recettes.'],
];

async function importGertrudeV2(db, G) {
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARKER]).catch(() => ({ rows: [] }));
  if (done.rows.length) return false;
  const C = require('../utils/compta');

  const client = await db.connect();
  await client.query('BEGIN');
  try {
    const P = Object.fromEntries((await client.query('SELECT id, code FROM compta_postes')).rows.map(r => [r.code, r.id]));
    const ex = Object.fromEntries((await client.query('SELECT id, code FROM compta_exercices')).rows.map(r => [r.code, r.id]));
    const ed = Object.fromEntries((await client.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
    if (!ex['2026-27'] || !ed[2026] || !ed[2025]) throw new Error('exercice 2026-27 ou éditions 2025 et 2026 introuvables');

    // 1. Nettoyage de l'import v1 pour 2026 (pièces au compte « à ventiler », avances en notes de frais, budget)
    await client.query(`DELETE FROM compta_ecritures WHERE source = 'import' AND exercice_id = $1`, [ex['2026-27']]);
    await client.query(`DELETE FROM compta_soldes_ouverture WHERE compte_id IN (SELECT id FROM compta_comptes WHERE nom = 'Festival 2026 (import, à ventiler)')`);
    await client.query(`DELETE FROM compta_comptes c WHERE nom = 'Festival 2026 (import, à ventiler)' AND NOT EXISTS (SELECT 1 FROM compta_ecritures e WHERE e.compte_id = c.id OR e.compte_dest_id = c.id)`);
    await client.query(`DELETE FROM depenses WHERE fournisseur = 'Avances diverses'`);
    await client.query(`DELETE FROM compta_budget_versions WHERE edition_id = $1`, [ed[2026]]);
    await client.query(`DELETE FROM compta_budgets_edition WHERE edition_id = $1`, [ed[2026]]).catch(() => {});

    // 2. Exercice 2025-2026 (approuvé) : sponsors 2025 payés en retard rattachés à l'édition 2025
    await client.query(`UPDATE compta_ecritures SET edition_id = $1, libelle = 'Sponsoring du festival 2025 (payé en retard)', tiers = 'Carrefour Express (AK One SRL)',
                          note = 'Sponsoring 2025 de Carrefour Express payé le 02/10/2025 ; celui de 2026 est arrivé le 02/07/2026.'
                         WHERE exercice_id = $2 AND source = 'import' AND tiers = 'Carrefour Express (AK One SRL)'`, [ed[2025], ex['2025-26']]);
    await client.query(`UPDATE compta_ecritures SET edition_id = $1, libelle = 'Sponsoring du festival 2025 payé en retard (Café de Paris ?)',
                          note = 'À vérifier : supposé être le sponsoring 2025 du Café de Paris (200 €, non reçu au 05/07/2025).'
                         WHERE exercice_id = $2 AND source = 'import' AND tiers = 'Frontal GAC'`, [ed[2025], ex['2025-26']]);
    // Ces 500 € sont maintenant au journal : retirés des montants hors journal de 2025 (1 545 → 1 045)
    await client.query(`UPDATE compta_edition_hors_journal SET montant = 1045 WHERE edition_id = $1 AND poste_id = $2 AND montant = 1545`, [ed[2025], P['R-SPON']]);

    // 3. Comptes et membres
    const compteId = async (nom, type) => {
      const f = await client.query('SELECT id FROM compta_comptes WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1))', [nom]);
      if (f.rows.length) return f.rows[0].id;
      return (await client.query('INSERT INTO compta_comptes (nom, type, ordre) VALUES ($1, $2, 50) RETURNING id', [nom, type])).rows[0].id;
    };
    const ING = await compteId('Compte courant ING', 'banque');
    const CAISSE = await compteId('Caisse espèces', 'caisse');
    const M = {};
    for (const nom of MEMBRES) {
      const compte = await compteId(`Compte de ${nom}`, 'membre');
      const f = await client.query('SELECT id FROM compta_membres WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1))', [nom]);
      const id = f.rows.length ? f.rows[0].id : (await client.query('INSERT INTO compta_membres (nom, compte_id) VALUES ($1, $2) RETURNING id', [nom, compte])).rows[0].id;
      M[nom] = { id, compte };
    }

    const exercices = await C.listExercices(client);
    const opts = { auteur: AUTEUR, exercices };
    const add = f => G.insererEcriture(client, { source: 'import', edition_id: null, ...f }, opts);
    const note = 'Repris de l\'extrait ING du 15/12/2026.';

    // 4. Mouvements ING
    for (const [date, montant, cp, com] of MOUVEMENTS) {
      const abs = Math.abs(montant);
      const base = { date_piece: date, date_reglement: date, montant: abs, tiers: cp || null, reference: com || null, note };
      const texte = `${cp} ${com}`;
      const vers = montant > 0;
      // Régularisations du bilan 2025-2026
      if (date === '2026-03-26') {
        await add({ ...base, date_piece: REGUL, date_reglement: REGUL, sens: 'recette', poste_id: P['R-AUTR'], compte_id: ING, libelle: 'Régularisation : versement SumUp du 26/03/2026 omis du bilan 2025-2026',
          note: 'Mouvement du 26/03/2026 absent des comptes 2025-2026 approuvés : régularisé dans cet exercice.' });
        continue;
      }
      if (date === '2026-04-16') {
        await add({ ...base, date_piece: REGUL, date_reglement: REGUL, sens: 'depense', poste_id: P['D-COM'], compte_id: ING, edition_id: ed[2026],
          libelle: 'Régularisation : adresse email et site internet (OVH), remboursés à Guillaume le 16/04/2026', note: 'Paiement du 16/04/2026 absent des comptes 2025-2026 approuvés : régularisé dans cet exercice.' });
        continue;
      }
      if (/STRIPE/i.test(cp)) { await add({ ...base, sens: 'recette', poste_id: P['R-BILL'], compte_id: ING, edition_id: ed[2026], libelle: 'Billetterie en ligne (versement Stripe)' }); continue; }
      if (/SumUp/i.test(cp)) {
        if (abs === 2841.54) {
          await add({ ...base, montant: 858, sens: 'recette', poste_id: P['R-BILL'], compte_id: ING, edition_id: ed[2026], libelle: 'Entrées payées par carte (versement SumUp)' });
          await add({ ...base, montant: 1990.59, sens: 'recette', poste_id: P['R-BAR'], compte_id: ING, edition_id: ed[2026], libelle: 'Bar payé par carte (versement SumUp)' });
          await add({ ...base, montant: 7.05, sens: 'depense', poste_id: P['D-FRAI'], compte_id: ING, edition_id: ed[2026], libelle: 'Commissions SumUp' });
        } else {
          await add({ ...base, sens: 'recette', poste_id: P['R-BAR'], compte_id: ING, edition_id: ed[2026], libelle: 'Versement SumUp — à préciser' });
        }
        continue;
      }
      if (vers && (/cotis/i.test(com) || (/BAUDOUR/i.test(cp) && abs === 12))) {
        const nom = membreDe(cp);
        const periode = /2025-2026/.test(com) ? '2025-26' : '2026-27';
        await add({ ...base, sens: 'recette', poste_id: P['R-COTI'], compte_id: ING, libelle: `Cotisation ${periode}`, tiers: nom, membre_id: nom ? M[nom].id : null, periode_cotisation: periode,
          note: /2026-2027/.test(com) ? `${note} Communication « ${com} » : seconde cotisation pour la même période ? À vérifier.` : note });
        continue;
      }
      const sponsor = (SPONSORS_BANQUE.find(([re]) => re.test(cp)) || [])[1] || (/Sponsor de Charles Luel/i.test(com) ? 'Charles Luel' : null);
      if (vers && sponsor) { await add({ ...base, sens: 'recette', poste_id: P['R-SPON'], compte_id: ING, edition_id: ed[2026], libelle: 'Sponsoring', tiers: sponsor }); continue; }
      if (/Peel/i.test(cp)) { await add({ ...base, sens: 'recette', poste_id: P['R-BILL'], compte_id: ING, edition_id: ed[2026], libelle: 'Entrée payée par virement' }); continue; }
      if (vers && /Jans - Hausman|Scoyer|DE PLAEN|CAP'CHENOIS|KERKHOF/i.test(cp)) {
        await add({ ...base, sens: 'recette', poste_id: P['R-BAR'], compte_id: ING, edition_id: ed[2026], libelle: /KERKHOF/i.test(cp) ? 'Note de crédit Flex Delivery (invendus repris)' : 'Reprise de boissons invendues' });
        continue;
      }
      if (/GIACCIO/i.test(cp)) { await add({ ...base, sens: 'recette', poste_id: P['R-STAN'], compte_id: ING, edition_id: ed[2026], libelle: 'Redevance du food truck (8 % des recettes)' }); continue; }
      if (vers && /BAUDOUR|GREGOIRE/i.test(cp) && /biere/i.test(com)) { await add({ ...base, sens: 'recette', poste_id: P['R-BAR'], compte_id: ING, edition_id: ed[2026], libelle: 'Vente de bières Gertrude après le festival' }); continue; }
      if (/Reste rec/i.test(com)) {
        await add({ ...base, sens: 'virement', compte_id: CAISSE, compte_dest_id: ING, libelle: `Dépôt des espèces du festival (${/BAR/i.test(com) ? 'bar' : 'entrées'}, ${/pieces/i.test(com) ? 'pièces' : 'billets'})`, tiers: 'Bernard Kamp' });
        continue;
      }
      if (/AVANCE_MARKA|Avance Nams|Pret pr payer|Retour Avance|Remboursement pret/i.test(com)) {
        const nom = membreDe(cp);
        await add({ ...base, sens: 'virement', compte_id: vers ? M[nom].compte : ING, compte_dest_id: vers ? ING : M[nom].compte, tiers: nom, membre_id: M[nom].id,
          libelle: vers ? `Prêt de ${nom} (${com})` : `Remboursement du prêt de ${nom}` });
        continue;
      }
      if (!cp && montant === -320) {
        await add({ ...base, sens: 'virement', compte_id: ING, compte_dest_id: CAISSE, libelle: 'Fond de caisse retiré au guichet' });
        continue;
      }
      if (!cp && !vers) { await add({ ...base, sens: 'depense', poste_id: P['D-FRAI'], compte_id: ING, libelle: 'Frais bancaires ING', tiers: 'ING' }); continue; }
      const dep = DEPENSES_BANQUE.find(([re]) => re.test(texte));
      if (!vers && dep) { await add({ ...base, sens: 'depense', poste_id: P[dep[1]], compte_id: ING, edition_id: dep[3] ? ed[2026] : null, libelle: dep[2] }); continue; }
      throw new Error(`mouvement non reconnu : ${date} ${montant} ${cp} ${com}`);
    }

    // 5. Avances payées par des membres : dues par l'ASBL
    for (const [nom, lignes] of Object.entries(AVANCES)) {
      for (const [date, montant, poste, libelle] of lignes) {
        await add({ date_piece: date, date_reglement: date, montant, sens: 'depense', poste_id: P[poste], compte_id: M[nom].compte, edition_id: ed[2026], libelle, tiers: nom,
          membre_id: M[nom].id, note: `Payé par ${nom}, encore à rembourser selon le fichier du trésorier du 22/09/2026 (aucun remboursement à la banque depuis).` });
      }
    }
    // 6. Factures sans paiement visible et sponsors non reçus
    for (const [date, montant, poste, libelle, tiers, echeance] of DETTES) {
      await add({ date_piece: date, montant, sens: 'depense', poste_id: P[poste], edition_id: ed[2026], libelle, tiers, date_echeance: echeance,
        note: 'Dans le fichier du trésorier, sans paiement à la banque ni par un membre : à payer ou à vérifier.' });
    }
    for (const [tiers, montant] of CREANCES) {
      await add({ date_piece: JOUR_J, montant, sens: 'recette', poste_id: P['R-SPON'], edition_id: ed[2026], libelle: 'Sponsoring', tiers, note: 'Non reçu au 15/12/2026.' });
    }

    // 7. Caisses du festival (le fond de 320 € est déjà passé de la banque à la caisse, les dépôts aussi)
    const caisse = async (nom, fond, comptage, poste, paiements, noteCaisse) => {
      const k = (await client.query(
        `INSERT INTO compta_caisses (edition_id, nom, compte_id, date_caisse, fond_initial, comptage_final, poste_ventes_id, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [ed[2026], nom, CAISSE, JOUR_J, fond, comptage, P[poste], noteCaisse]
      )).rows[0].id;
      for (const [libelle, tiers, montant] of paiements) {
        await client.query('INSERT INTO compta_caisse_paiements (caisse_id, libelle, tiers, poste_id, montant) VALUES ($1, $2, $3, $4, $5)', [k, libelle, tiers, P['D-ART'], montant]);
      }
      return k;
    };
    const kEntrees = await caisse('Caisse des entrées', 320, 108, 'R-BILL', [['Cachet de Juliette', 'Juliette', 100], ['Cachet de Maëlle + DJ', 'Maëlle + DJ', 350]],
      'Fond de 320 € retiré au guichet le 15/06 : supposé entièrement dans cette caisse (à vérifier). Reste déposé le 16/08 : 45 € en billets et 63 € en pièces.');
    const kBar = await caisse('Caisse du bar', 0, 232, 'R-BAR', [], 'Reste déposé le 16/08 : 225 € en billets et 7 € en pièces.');
    await client.query('COMMIT');
    // Clôture des caisses dans leur propre transaction : paiements, ventes en espèces
    await G.cloturerCaisse(db, kEntrees, { auteur: AUTEUR });
    await G.cloturerCaisse(db, kBar, { auteur: AUTEUR });
    await client.query('BEGIN');

    // 8. Fréquentation, sponsors, budgets, échéances
    for (const [canal, nombre] of [['en_ligne', 174], ['terminal', 59], ['especes', 48], ['virement', 1]]) {
      await client.query(`INSERT INTO compta_frequentation (edition_id, canal, nombre) VALUES ($1, $2, $3) ON CONFLICT (edition_id, canal) DO UPDATE SET nombre = EXCLUDED.nombre`, [ed[2026], canal, nombre]);
    }
    for (const [nom, statut, montant, noteS] of SPONSORS_2026) {
      const fiche = (await client.query(`INSERT INTO sponsor_fiches (nom, modifie_par) VALUES ($1, $2) ON CONFLICT ((LOWER(TRIM(nom)))) DO UPDATE SET nom = sponsor_fiches.nom RETURNING id`, [nom, AUTEUR])).rows[0].id;
      await client.query(`INSERT INTO sponsor_editions (fiche_id, edition_id, statut, montant, contreparties) VALUES ($1, $2, $3, $4, $5)
                          ON CONFLICT (fiche_id, edition_id) DO UPDATE SET statut = EXCLUDED.statut, montant = EXCLUDED.montant`, [fiche, ed[2026], statut, montant, noteS]);
    }
    await client.query(`UPDATE sponsor_editions se SET statut = 'paye' FROM sponsor_fiches f WHERE f.id = se.fiche_id AND se.edition_id = $1 AND f.nom IN ('Carrefour Express', 'Café de Paris')`, [ed[2025]]);
    for (const [nom, reference, participants, lignes, noteB] of BUDGETS_2026) {
      const v = (await client.query('INSERT INTO compta_budget_versions (edition_id, nom, reference, participants, note, auto_variables) VALUES ($1, $2, $3, $4, $5, false) RETURNING id', [ed[2026], nom, reference, participants, noteB])).rows[0].id;
      for (const [code, montant] of Object.entries(lignes)) await client.query('INSERT INTO compta_budget_lignes (version_id, poste_id, montant) VALUES ($1, $2, $3)', [v, P[code], montant]);
    }
    await client.query('COMMIT');
    await G.genererEcheances(db);
    await client.query(`UPDATE compta_echeances SET fait_le = '2026-09-30', fait_par_nom = $1 WHERE cle_auto IN ('ag-2025-26', 'convocation-2025-26', 'depot-2025-26') AND fait_le IS NULL`, ['Comptes 2025-2026 approuvés et déposés']);
    await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARKER, new Date().toISOString()]);
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { importGertrudeV2 };
