// Import, sur le site de TEST uniquement, des comptes réels du Gertrude Festival :
// - exercice 2025-2026 : les 10 mouvements du compte de l'ASBL (bilan approuvé), puis clôture
// - édition 2025 : totaux par poste repris des comptes du festival, hors journal (l'argent n'est pas
//   passé par le compte de l'ASBL, seul le remboursement final à Bernard Kamp y figure)
// - édition 2026 : budget initial, pièces de l'exercice 2026-2027, sponsors et avances à rembourser
// Sources : « bilan_asblT1.xlsx », « Comptabilité festival - 2025-2026_BKA_Drive_260922.xlsx »
// (mise à jour du 22/09/2026) et « Budget Gertrude 2026 (3).xlsx ». Exécuté une seule fois.
const MARKER = 'demo_import_gertrude_v1';
const SOURCE = 'Import des fichiers Excel du trésorier';
const A_VENTILER = 'Festival 2026 (import, à ventiler)';
const JOUR_J_2026 = '2026-06-27';

// Exercice 2025-2026 : mouvements du compte ING, tels qu'au bilan.
const BANQUE_2025_26 = [
  ['2025-08-22', 'recette', 80, 'R-DONS', 'Don', 'Bernard Kamp', null],
  ['2025-08-25', 'depense', 80, 'D-BENE', 'Défraiement des bénévoles MGP (festival 2025)', 'MGP', null],
  ['2025-08-29', 'recette', 50, 'R-DONS', 'Don', 'TWO TWO BROTHERS VOF', null],
  ['2025-10-02', 'recette', 300, 'R-SPON', 'Sponsoring du festival 2026', 'Carrefour Express (AK One SRL)', 2026],
  ['2025-11-20', 'recette', 200, 'R-SPON', 'Sponsoring du festival 2026 (Coiffeur Paul ? à confirmer)', 'Frontal GAC', 2026],
  ['2026-01-01', 'depense', 0.15, 'D-FRAI', 'Frais bancaires ING', 'ING', null],
  ['2026-01-06', 'depense', 473.7, 'D-AUTR', 'Remboursement du solde des avances de Bernard Kamp (festival 2025)', 'Bernard Kamp', null],
  ['2026-02-11', 'recette', 88.4, 'R-BAR', 'Achat de bières par Bernard K.', 'Bernard Kamp', 2026],
  ['2026-04-02', 'recette', 15.6, 'R-BAR', 'Vente de 12 bières (Bom Dia)', 'Bom Dia', 2026],
  ['2026-04-22', 'recette', 14.4, 'R-BAR', 'Vente de 24 bières (Épicerie Joli Bois)', 'Épicerie Joli Bois', 2026],
];

// Édition 2025, hors journal : totaux par poste des comptes du festival 2025.
const HORS_JOURNAL_2025 = {
  'R-SPON': 1545, 'R-AUTR': 600, 'R-BILL': 3514, 'R-BAR': 2221.61, 'R-STAN': 250,
  'D-ART': 2420, 'D-TAXE': 218.27, 'D-COM': 586.94, 'D-TECH': 1035.72, 'D-LOG': 811.66, 'D-LOC': 517.19,
  'D-ADM': 380.98, 'D-ASSU': 16.5, 'D-SECU': 21.7, 'D-AUTR': 43.95, 'D-BENE': 80, 'D-BAR': 2110.64,
};

// Budget initial de l'édition 2026 (« Budget Gertrude 2026 »).
const BUDGET_2026 = {
  'R-SPON': 2000, 'R-BILL': 5000, 'R-BAR': 4428, 'R-STAN': 500,
  'D-ART': 3400, 'D-TECH': 2296, 'D-BAR': 3680, 'D-BENE': 200, 'D-COM': 750, 'D-LOC': 682,
  'D-ASSU': 350, 'D-TAXE': 500, 'D-LOG': 1904, 'D-AUTR': 592.9,
};

// Édition 2026, exercice 2026-2027. [date, montant, poste, libellé, tiers, réglée ?]
const RECETTES_2026 = [
  [JOUR_J_2026, 150, 'R-SPON', 'Sponsoring', 'Du Pain Une Fois', false],
  [JOUR_J_2026, 300, 'R-SPON', 'Sponsoring', 'Power Leaz', true],
  [JOUR_J_2026, 150, 'R-SPON', 'Sponsoring', 'Manfroy', true],
  [JOUR_J_2026, 100, 'R-SPON', 'Sponsoring', 'Araucaria', true],
  [JOUR_J_2026, 300, 'R-SPON', 'Sponsoring', 'Belwatech', true],
  [JOUR_J_2026, 500, 'R-SPON', 'Sponsoring', 'Devafona', true],
  [JOUR_J_2026, 50, 'R-SPON', 'Sponsoring', 'Charles Luel', true],
  [JOUR_J_2026, 300, 'R-SPON', 'Sponsoring', 'Walmac Factory', false],
  [JOUR_J_2026, 150, 'R-SPON', 'Sponsoring', 'Indie', false],
  [JOUR_J_2026, 150, 'R-SPON', 'Sponsoring', 'Bar-resto Chenois (Nadine)', true],
  [JOUR_J_2026, 400, 'R-SPON', 'Sponsoring', 'Wishelf (Wonka, Jaguarundi)', true],
  ['2026-07-02', 1313.98, 'R-BILL', 'Billetterie en ligne (versements Stripe du 12/05 au 02/07)', 'Stripe', true],
  ['2026-06-29', 858, 'R-BILL', 'Entrées payées par SumUp', 'SumUp', true],
  [JOUR_J_2026, 770, 'R-BILL', 'Entrées payées en espèces (dont 662 € ayant payé des artistes)', null, true],
  ['2026-06-29', 18, 'R-BILL', 'Entrée payée par virement', 'A. Peel', true],
  ['2026-06-29', 1990.59, 'R-BAR', 'Ventes du bar par SumUp', 'SumUp', true],
  [JOUR_J_2026, 232, 'R-BAR', 'Ventes du bar en espèces', null, true],
  ['2026-06-29', 14.05, 'R-BAR', 'Reprise de boissons invendues', 'Jans - H.', true],
  ['2026-06-29', 140.53, 'R-BAR', 'Reprise de boissons invendues', 'Jans - H.', true],
  ['2026-06-30', 60, 'R-BAR', 'Reprise de boissons invendues', 'M. De Plaen', true],
  ['2026-06-30', 270, 'R-BAR', 'Reprise de boissons invendues', 'M. De Plaen', true],
  ['2026-06-30', 52, 'R-BAR', 'Reprise de boissons invendues', 'A. Scoyer', true],
  ['2026-07-02', 160, 'R-BAR', 'Reprise de boissons invendues', 'Cap\'Chenois', true],
  ['2026-07-22', 98.3, 'R-BAR', 'Reprise de boissons invendues', 'Flex Delivery', true],
  ['2026-08-10', 32, 'R-STAN', 'Redevance du food truck (8 % des recettes)', 'Evelyne', true],
];

const DEPENSES_2026 = [
  [JOUR_J_2026, 2000, 'D-ART', 'Cachet Marka', 'Marka'],
  [JOUR_J_2026, 500, 'D-ART', 'Cachet Nams', 'N\'Gom Samuel (Nams)'],
  [JOUR_J_2026, 100, 'D-ART', 'Cachet Juliette (payé avec le cash des entrées)', 'Juliette'],
  [JOUR_J_2026, 350, 'D-ART', 'Cachet Maëlle + DJ (payé avec le cash des entrées)', 'Maëlle + DJ'],
  [JOUR_J_2026, 212, 'D-ART', 'Cachet Noémie Cruysmans (payé avec le cash des entrées)', 'Artisium'],
  [JOUR_J_2026, 50, 'D-ART', 'Nourriture des artistes (catering)', null],
  [JOUR_J_2026, 262.88, 'D-TAXE', 'Droits d\'auteur', 'Unisono'],
  [JOUR_J_2026, 47.77, 'D-COM', 'Adresse email et site internet (17/02/2026)', 'OVH'],
  [JOUR_J_2026, 10, 'D-COM', 'Boost Instagram', 'Meta'],
  [JOUR_J_2026, 15, 'D-COM', 'Boost Instagram (bis)', 'Meta'],
  [JOUR_J_2026, 94.25, 'D-COM', 'Affiches A3 et A2', null],
  [JOUR_J_2026, 50, 'D-COM', 'Bracelets', null],
  [JOUR_J_2026, 50, 'D-COM', 'Bracelets', null],
  [JOUR_J_2026, 38, 'D-COM', 'Impressions des dossiers sponsors', null],
  ['2026-06-12', 76.47, 'D-COM', 'Flyers', 'Vistaprint'],
  [JOUR_J_2026, 3.5, 'D-COM', 'Impression en A2', 'Bureau Vallée'],
  [JOUR_J_2026, 8, 'D-COM', 'Copies couleur', 'Bureau Vallée'],
  [JOUR_J_2026, 3.5, 'D-COM', 'Impression NB en A2', 'Bureau Vallée'],
  ['2026-06-12', 284, 'D-LOC', 'Location de matériel (cotisation annuelle)', 'Province du Brabant wallon'],
  [JOUR_J_2026, 70, 'D-LOC', 'Générateur de secours', 'PROLOC'],
  [JOUR_J_2026, 100, 'D-LOC', 'Défraiement de la Ferme Sainte-Gertrude', 'Ferme Sainte-Gertrude'],
  [JOUR_J_2026, 1275.34, 'D-TECH', 'Location du matériel son', 'VVP Solutions'],
  [JOUR_J_2026, 400, 'D-TECH', 'Prestation son et lumière de Paul (équipe Tuidara)', 'Paul (équipe Tuidara)'],
  [JOUR_J_2026, 484, 'D-LOG', 'Toilettes', 'WC Namurois'],
  ['2026-06-25', 28.57, 'D-LOG', 'Carburant camion', null],
  ['2026-06-29', 32.45, 'D-LOG', 'Carburant camion', null],
  ['2026-06-29', 240, 'D-LOG', 'Transport avec camion (25 et 29/06)', null],
  ['2026-06-29', 160, 'D-LOG', 'Transport avec tracteur de la ferme (25 et 29/06)', null],
  [JOUR_J_2026, 20, 'D-LOG', 'Carburant du groupe électrogène', 'Guillaume'],
  [JOUR_J_2026, 9.18, 'D-LOG', 'Sacs poubelles', null],
  [JOUR_J_2026, 26.4, 'D-ADM', 'Plastification des menus', 'Bureau Vallée'],
  [JOUR_J_2026, 16.15, 'D-ADM', 'Carnets de reçus et tickets', 'Bureau Vallée'],
  [JOUR_J_2026, 500, 'D-ASSU', 'Franchise d\'assurance', null],
  [JOUR_J_2026, 230.63, 'D-ASSU', 'Assurance matériel et responsabilité civile', 'AG Moons'],
  ['2026-06-15', 320, 'D-AUTR', 'Fond de caisse (15/06, ING) — compté en dépense dans le fichier', null],
  [JOUR_J_2026, 320, 'D-AUTR', 'Fond de caisse — compté en dépense dans le fichier (doublon possible)', null],
  [JOUR_J_2026, 221.27, 'D-AUTR', 'Amortissement des dépenses 2025 avancées par Bernard (report, pas une sortie d\'argent)', 'Bernard Kamp'],
  [JOUR_J_2026, 18.33, 'D-AUTR', 'Amortissement des cruches 2025 (report, pas une sortie d\'argent)', 'Théotime'],
  ['2026-06-14', 25.89, 'D-BAR', 'Étiquettes bières', 'Cheers & Buddies'],
  [JOUR_J_2026, 81.4, 'D-BAR', 'Bières La Gertrude (37 bouteilles vendues)', 'Cheers & Buddies'],
  [JOUR_J_2026, 34.62, 'D-BAR', 'Étiquettes bières', 'BS'],
  [JOUR_J_2026, 288.51, 'D-BAR', 'Achats Colruyt (remboursés à Guillaume)', 'Colruyt'],
  [JOUR_J_2026, 49.32, 'D-BAR', 'Glace', null],
  [JOUR_J_2026, 385.46, 'D-BAR', 'Bières BS (106 bouteilles)', 'BS'],
  ['2026-06-14', 179.76, 'D-BAR', 'Étiquettes bières (remboursées à Théotime)', 'Théotime'],
  [JOUR_J_2026, 636.31, 'D-BAR', 'Brasserie Lutgarde (échéance 29/07/2026)', 'Brasserie Lutgarde'],
  [JOUR_J_2026, 119.76, 'D-BAR', 'Softs', 'Flex Delivery (Tim Kerkhof)'],
  [JOUR_J_2026, 28.16, 'D-BAR', 'Eau Ordal (remboursée à Guillaume)', 'Guillaume'],
  [JOUR_J_2026, 33, 'D-BAR', 'Boissons (remboursées à Guillaume)', 'Guillaume'],
  [JOUR_J_2026, 106, 'D-BAR', 'Location des friteuses (remboursée à Guillaume)', 'Guillaume'],
  [JOUR_J_2026, 113.98, 'D-BAR', 'Bonbonne de gaz pour la friteuse (remboursée à Guillaume)', 'Guillaume'],
  [JOUR_J_2026, 59.84, 'D-BAR', 'Achat Ava (remboursé à Guillaume)', 'Ava'],
  ['2026-06-10', 17.88, 'D-BAR', 'Jus d\'orange (remboursé à Jules)', 'Jules Degrune'],
  ['2026-06-09', 160.22, 'D-BAR', 'Vodka et Curaçao Monin (remboursés à Jules)', 'Jules Degrune'],
  ['2026-06-09', 152.41, 'D-BAR', 'Apérol et Pulco (remboursés à Jules)', 'Jules Degrune'],
  [JOUR_J_2026, 9.95, 'D-BAR', 'Envoi des étiquettes à Cheers & Buddies', 'bpost'],
];

// Sponsors suivis sur le site : [nom, statut 2025, montant 2025, statut 2026, montant 2026]
const SPONSORS = [
  ['Du Pain Une Fois', 'paye', 300, 'accord', 150],
  ['Les 6 Colonnes', 'paye', 70, null, null],
  ['Dynamic Toiture', 'paye', 250, null, null],
  ['Manfroy', 'paye', 150, 'paye', 150],
  ['Coiffeur Paul', 'paye', 200, 'paye', 200],
  ['Café de Paris', 'accord', 200, null, null],
  ['Carrefour Express', 'accord', 300, 'paye', 300],
  ['Araucaria', 'accord', 75, 'paye', 100],
  ['Power Leaz', null, null, 'paye', 300],
  ['Belwatech', null, null, 'paye', 300],
  ['Devafona', null, null, 'paye', 500],
  ['Charles Luel', null, null, 'paye', 50],
  ['Walmac Factory', null, null, 'accord', 300],
  ['Indie', null, null, 'accord', 150],
  ['Bar-resto Chenois', null, null, 'paye', 150],
  ['Wishelf', null, null, 'paye', 400],
];

// Avances de membres encore à rembourser selon le fichier du 22/09/2026.
const AVANCES = [
  ['Bernard Kamp', 1190.29, 'Solde des avances pour le festival 2026 (amortissement 2025 inclus)'],
  ['Théotime Jans', 318.09, 'Solde des avances pour le festival 2026'],
  ['Juliette', 100, 'Catering (50 €) et bracelets (50 €)'],
];

async function importGertrude(client) {
  const done = await client.query('SELECT 1 FROM settings WHERE key = $1', [MARKER]).catch(() => ({ rows: [] }));
  if (done.rows.length) return false;

  await client.query('BEGIN');
  try {
    const postes = Object.fromEntries((await client.query('SELECT id, code FROM compta_postes')).rows.map(r => [r.code, r.id]));
    const ex = Object.fromEntries((await client.query('SELECT id, code FROM compta_exercices')).rows.map(r => [r.code, r.id]));
    if (!ex['2025-26'] || !ex['2026-27']) throw new Error('exercices 2025-26 et 2026-27 introuvables');

    // Éditions
    let ed2026 = (await client.query('SELECT id FROM editions WHERE annee = 2026 ORDER BY id LIMIT 1')).rows[0];
    if (!ed2026) ed2026 = (await client.query(`INSERT INTO editions (nom, annee, date_event, lieu, courante) VALUES ('Gertrude Festival 2026', 2026, '2026-06-27', 'Rhode-Saint-Genèse', true) RETURNING id`)).rows[0];
    let ed2025 = (await client.query('SELECT id FROM editions WHERE annee = 2025 ORDER BY id LIMIT 1')).rows[0];
    if (!ed2025) ed2025 = (await client.query(`INSERT INTO editions (nom, annee, date_event, lieu, courante) VALUES ('Gertrude Festival 2025', 2025, '2025-06-28', 'Rhode-Saint-Genèse', false) RETURNING id`)).rows[0];
    const edition = year => (year === 2026 ? ed2026.id : year === 2025 ? ed2025.id : null);

    // Comptes
    const compteId = async (nom, type) => {
      const found = await client.query('SELECT id FROM compta_comptes WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1))', [nom]);
      if (found.rows.length) return found.rows[0].id;
      return (await client.query('INSERT INTO compta_comptes (nom, type, ordre) VALUES ($1, $2, 90) RETURNING id', [nom, type])).rows[0].id;
    };
    const ING = await compteId('Compte courant ING', 'banque');
    const VENTILER = await compteId(A_VENTILER, 'autre');

    const numeros = {};
    const nextNumero = async exId => {
      if (!numeros[exId]) numeros[exId] = (await client.query('SELECT COALESCE(MAX(numero), 0) AS n FROM compta_ecritures WHERE exercice_id = $1', [exId])).rows[0].n;
      numeros[exId] += 1;
      return numeros[exId];
    };
    const ecriture = async ({ exercice, sens, poste, compte, montant, libelle, tiers, datePiece, dateReglement, editionId, note }) => {
      const numero = await nextNumero(exercice);
      const { rows } = await client.query(
        `INSERT INTO compta_ecritures (exercice_id, numero, sens, poste_id, compte_id, montant, libelle, tiers, date_piece, date_reglement, edition_id, note, source, cree_par_nom)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'import', $13) RETURNING id`,
        [exercice, numero, sens, postes[poste], compte, montant.toFixed(2), libelle, tiers, datePiece, dateReglement, editionId, note, SOURCE]
      );
      await client.query(`INSERT INTO compta_historique (ecriture_id, action, auteur_nom) VALUES ($1, 'creation', $2)`, [rows[0].id, SOURCE]);
    };

    // 1. Exercice 2025-2026 : mouvements bancaires du bilan, puis clôture
    for (const [date, sens, montant, poste, libelle, tiers, year] of BANQUE_2025_26) {
      await ecriture({ exercice: ex['2025-26'], sens, poste, compte: ING, montant, libelle, tiers, datePiece: date, dateReglement: date,
        editionId: edition(year), note: 'Mouvement du compte ING repris du bilan 2025-2026.' });
    }
    await client.query(`UPDATE compta_exercices SET statut = 'cloture', cloture_par_nom = $2, cloture_at = now() WHERE id = $1`,
      [ex['2025-26'], 'Import du bilan 2025-2026']);

    // 2. Soldes d'ouverture 2026-2027 : clôture 2025-2026 du compte ING
    const cloture = (await client.query(
      `SELECT COALESCE(SUM(CASE WHEN sens = 'recette' THEN montant ELSE -montant END), 0) AS solde
         FROM compta_ecritures WHERE exercice_id = $1 AND compte_id = $2 AND NOT annulee AND sens IN ('recette', 'depense')`,
      [ex['2025-26'], ING]
    )).rows[0].solde;
    await client.query(
      `INSERT INTO compta_soldes_ouverture (exercice_id, compte_id, montant) VALUES ($1, $2, $3)
       ON CONFLICT (exercice_id, compte_id) DO UPDATE SET montant = EXCLUDED.montant`,
      [ex['2026-27'], ING, cloture]
    );

    // 3. Édition 2025 hors journal
    for (const [code, montant] of Object.entries(HORS_JOURNAL_2025)) {
      await client.query(
        `INSERT INTO compta_edition_hors_journal (edition_id, poste_id, montant, note) VALUES ($1, $2, $3, $4)
         ON CONFLICT (edition_id, poste_id) DO UPDATE SET montant = EXCLUDED.montant, note = EXCLUDED.note`,
        [ed2025.id, postes[code], montant, 'comptes du festival 2025 tenus par le trésorier, argent passé par des avances de membres, le liquide et SumUp']
      );
    }

    // 4. Budget initial 2026
    for (const [code, montant] of Object.entries(BUDGET_2026)) {
      await client.query(
        `INSERT INTO compta_budgets_edition (edition_id, poste_id, montant) VALUES ($1, $2, $3)
         ON CONFLICT (edition_id, poste_id) DO UPDATE SET montant = EXCLUDED.montant`,
        [ed2026.id, postes[code], montant]
      );
    }

    // 5. Édition 2026 : pièces de l'exercice 2026-2027
    const note2026 = 'Repris du fichier de comptabilité du festival (22/09/2026). Compte réel à ventiler avec les extraits bancaires.';
    for (const [date, montant, poste, libelle, tiers, regle] of RECETTES_2026) {
      await ecriture({ exercice: ex['2026-27'], sens: 'recette', poste, compte: regle ? VENTILER : null, montant, libelle, tiers,
        datePiece: date, dateReglement: regle ? date : null, editionId: ed2026.id, note: note2026 });
    }
    for (const [date, montant, poste, libelle, tiers] of DEPENSES_2026) {
      await ecriture({ exercice: ex['2026-27'], sens: 'depense', poste, compte: VENTILER, montant, libelle, tiers,
        datePiece: date, dateReglement: date, editionId: ed2026.id, note: note2026 });
    }

    // 6. Sponsors suivis sur le site
    for (const [nom, s25, m25, s26, m26] of SPONSORS) {
      const fiche = (await client.query(
        `INSERT INTO sponsor_fiches (nom, modifie_par) VALUES ($1, $2)
         ON CONFLICT ((LOWER(TRIM(nom)))) DO UPDATE SET nom = sponsor_fiches.nom RETURNING id`,
        [nom, SOURCE]
      )).rows[0].id;
      for (const [editionId, statut, montant] of [[ed2025.id, s25, m25], [ed2026.id, s26, m26]]) {
        if (!statut) continue;
        await client.query(
          `INSERT INTO sponsor_editions (fiche_id, edition_id, statut, montant) VALUES ($1, $2, $3, $4)
           ON CONFLICT (fiche_id, edition_id) DO UPDATE SET statut = EXCLUDED.statut, montant = EXCLUDED.montant`,
          [fiche, editionId, statut, montant]
        );
      }
    }

    // 7. Avances encore à rembourser (notes de frais)
    for (const [nom, montant, objet] of AVANCES) {
      await client.query(
        `INSERT INTO depenses (edition_id, demandeur_nom, objet, fournisseur, categorie, montant, date_depense, titulaire, iban, note)
         VALUES ($1, $2, $3, 'Avances diverses', 'Autre', $4, '2026-09-22', $2, '', $5)`,
        [ed2026.id, nom, objet, montant, 'Situation au 22/09/2026 selon le fichier du trésorier. À marquer comme remboursée si c\'est fait.']
      );
    }

    await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARKER, new Date().toISOString()]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

// Corrections et points à vérifier, appliqués à chaque démarrage (sans effet une fois faits) :
// elles valent aussi pour une base déjà importée avant qu'elles existent.
const A_VERIFIER = [
  ['Carrefour Express (AK One SRL)', 'À vérifier : ce versement du 02/10/2025 paie-t-il le sponsoring 2025 (noté impayé au 05/07/2025) ou celui de 2026 ? Les deux fichiers comptent chacun 300 € de Carrefour pour un seul virement.'],
  ['Frontal GAC', 'À vérifier : supposé être le sponsoring 2026 de Coiffeur Paul (seul sponsor à 200 €).'],
];
const SPONSORS_A_VERIFIER = {
  'Carrefour Express': 'À vérifier : un seul virement d\'AK One (300 € le 02/10/2025) pour les sponsorings 2025 et 2026.',
  'Café de Paris': 'À vérifier : sponsoring 2025 non reçu au 05/07/2025. Toujours attendu ou abandonné ?',
  'Araucaria': 'À vérifier : sponsoring 2025 non reçu au 05/07/2025. Toujours attendu ou abandonné ?',
};

async function correctifs(client) {
  // Édition 2027 en préparation : créée sans être rendue courante (la billetterie reste sur 2026).
  await client.query(
    `INSERT INTO editions (nom, annee, lieu, courante)
     SELECT 'Gertrude Festival 2027', 2027, 'Rhode-Saint-Genèse', false
     WHERE NOT EXISTS (SELECT 1 FROM editions WHERE annee = 2027)`
  );
  await client.query(
    `UPDATE compta_ecritures SET libelle = 'Prestation son et lumière de Paul (équipe Tuidara)', tiers = 'Paul (équipe Tuidara)'
      WHERE source = 'import' AND libelle = 'Équipe Tuidara'`
  );
  for (const [tiers, note] of A_VERIFIER) {
    await client.query(
      `UPDATE compta_ecritures SET note = $2 WHERE source = 'import' AND tiers = $1 AND note NOT LIKE 'À vérifier%'`,
      [tiers, note]
    );
  }
  for (const [nom, note] of Object.entries(SPONSORS_A_VERIFIER)) {
    await client.query(
      `UPDATE sponsor_fiches SET notes = $2 WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1)) AND (notes IS NULL OR notes = '')`,
      [nom, note]
    );
  }
  await client.query(
    `UPDATE depenses SET note = 'À vérifier : situation au 22/09/2026 selon le fichier du trésorier. Marquer comme remboursée si c''est fait.'
      WHERE fournisseur = 'Avances diverses' AND note NOT LIKE 'À vérifier%'`
  );
}

module.exports = { importGertrude, correctifs };
