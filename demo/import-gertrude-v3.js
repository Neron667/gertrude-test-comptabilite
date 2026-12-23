// Corrections du 22/12/2026, établies avec le trésorier à partir des exports SumUp et Stripe, de la
// facture VVP et des réponses de l'équipe. Une seule fois (marqueur), chaque correction vérifie d'abord
// que l'écriture visée est encore dans l'état attendu : ce qui a déjà été corrigé à la main est laissé.
// Tout passe par l'historique des écritures (auteur « Corrections du 22/12/2026 »).

const MARKER = 'demo_import_gertrude_v3';
const AUTEUR = 'Corrections du 22/12/2026';

// Versements Stripe 2026 : net reçu → ventes brutes et frais (export des paiements Stripe)
const STRIPE = {
  81.99: [100.5, 18.51], 13.54: [14, 0.46], 86.43: [88, 1.57], 50.47: [52, 1.53], 27.33: [28, 0.67], 47.03: [48, 0.97],
  9.6: [10, 0.4], 129.24: [134, 4.76], 21.42: [22, 0.58], 52.69: [54, 1.31], 31.27: [32, 0.73], 21.16: [22, 0.84],
  62.79: [64, 1.21], 26.09: [27, 0.91], 167.9: [172, 4.1], 15.51: [16, 0.49], 46.78: [48, 1.22], 52.18: [54, 1.82], 290.79: [300, 9.21],
};

async function importGertrudeV3(db, G) {
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARKER]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const journal = [];
  const note = t => journal.push(t);

  const client = await db.connect();
  await client.query('BEGIN');
  try {
    const exercices = await C.listExercices(client);
    const P = Object.fromEntries((await client.query('SELECT id, code FROM compta_postes')).rows.map(r => [r.code, r.id]));
    for (const code of ['R-REST', 'R-INVD', 'R-VHF', 'D-REST', 'D-CAUT', 'D-SINI']) if (!P[code]) throw new Error(`poste ${code} manquant (migration 052)`);
    const ed = Object.fromEntries((await client.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
    const ING = (await client.query("SELECT id FROM compta_comptes WHERE nom = 'Compte courant ING'")).rows[0].id;
    const opts = { auteur: AUTEUR, exercices };

    const one = async (sql, params) => {
      const { rows } = await client.query(`SELECT e.*, to_char(e.date_piece, 'YYYY-MM-DD') AS piece_iso, to_char(e.date_reglement, 'YYYY-MM-DD') AS reglement_iso
                                             FROM compta_ecritures e WHERE NOT e.annulee AND ${sql}`, params);
      return rows.length === 1 ? rows[0] : null;
    };
    const histo = async (id, action, avant, apres) => client.query(
      'INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
      [id, action, AUTEUR, avant ? JSON.stringify(C.snapshot(avant)) : null, apres ? JSON.stringify(C.snapshot(apres)) : null]);
    const maj = async (e, champs, texte) => {
      const cols = Object.keys(champs);
      const { rows } = await client.query(
        `UPDATE compta_ecritures SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, version = version + 1, modifie_par_nom = '${AUTEUR}', updated_at = now()
          WHERE id = $1 RETURNING *`, [e.id, ...cols.map(c => champs[c])]);
      await histo(e.id, 'modification', e, rows[0]);
      note(texte);
      return rows[0];
    };
    const ligneDe = async id => (await client.query('SELECT ligne_id FROM compta_rapprochements WHERE ecriture_id = $1', [id])).rows[0];
    const lier = async (ligne, ecritureId) => {
      if (!ligne) return;
      await client.query('INSERT INTO compta_rapprochements (ligne_id, ecriture_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ligne.ligne_id, ecritureId]);
      await client.query(`UPDATE compta_banque_lignes SET statut = 'rapproche' WHERE id = $1`, [ligne.ligne_id]);
    };
    const annuler = async (e, motif, texte) => {
      const { rows } = await client.query(
        `UPDATE compta_ecritures SET annulee = true, motif_annulation = $2, annulee_par_nom = $3, annulee_at = now(), version = version + 1, modifie_par_nom = $3, updated_at = now()
          WHERE id = $1 RETURNING *`, [e.id, motif, AUTEUR]);
      await histo(e.id, 'annulation', e, rows[0]);
      const libres = (await client.query('DELETE FROM compta_rapprochements WHERE ecriture_id = $1 RETURNING ligne_id', [e.id])).rows;
      for (const l of libres) {
        await client.query(`UPDATE compta_banque_lignes SET statut = 'a_traiter' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM compta_rapprochements WHERE ligne_id = $1)`, [l.ligne_id]);
      }
      note(texte);
    };
    const ajouter = async (f, texte, ligne) => {
      const e = await G.insererEcriture(client, { source: 'correction', ...f }, opts);
      await lier(ligne, e.id);
      note(texte);
      return e;
    };

    // 0. Dettes du fichier du trésorier marquées payées sur ING alors qu'aucun virement n'existe :
    //    elles redeviennent à payer (c'est ce qui faussait le solde ING)
    const payeesATort = (await client.query(
      `SELECT e.*, c.nom AS compte_nom FROM compta_ecritures e LEFT JOIN compta_comptes c ON c.id = e.compte_id
        WHERE NOT e.annulee AND e.source = 'import' AND e.note LIKE 'Dans le fichier du trésorier, sans paiement%'
          AND e.date_reglement IS NOT NULL AND NOT EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id)`)).rows;
    for (const e of payeesATort) {
      await maj(e, { date_reglement: null, compte_id: null }, `« ${e.libelle} » (${C.euro(e.montant)}) : marquée payée sur ${e.compte_nom || 'un compte'} sans virement, remise à payer`);
    }

    // 1-2. Sponsors jamais reçus
    for (const tiers of ['Du Pain Une Fois', 'Indie']) {
      const e = await one(`e.sens = 'recette' AND e.poste_id = $1 AND e.tiers = $2 AND e.date_reglement IS NULL AND e.edition_id = $3`, [P['R-SPON'], tiers, ed[2026]]);
      if (e) await annuler(e, 'Sponsoring jamais reçu', `Sponsoring ${tiers} (150 €) annulé : jamais reçu`);
    }
    // 3-4. Doublons : déjà compris dans les avances de Bernard
    for (const [libelle, txt] of [['Défraiement de la Ferme Sainte-Gertrude', 'Défraiement de la ferme (100 €)'], ['Impressions des dossiers sponsors', 'Impressions des dossiers sponsors (38 €)']]) {
      const e = await one(`e.libelle = $1 AND e.source = 'import' AND e.date_reglement IS NULL`, [libelle]);
      if (e) await annuler(e, 'Doublon : payé par Bernard, compris dans ses avances', `${txt} annulé : doublon des avances de Bernard`);
    }
    // 5. Virement de 179,76 € à Théotime : remboursement de ses avances, pas un achat d'étiquettes
    const theoAchat = await one(`e.libelle = 'Étiquettes des bières (avancées par Théotime)' AND e.montant = 179.76 AND e.compte_id = $1`, [ING]);
    const theo = (await client.query(`SELECT id, compte_id FROM compta_membres WHERE nom = 'Théotime Jans'`)).rows[0];
    if (theoAchat && theo && theo.compte_id) {
      const ligne = await ligneDe(theoAchat.id);
      await annuler(theoAchat, 'Ce virement rembourse des avances déjà comptées sur le compte de Théotime (affiches, boosts, étiquettes)', 'Virement de 179,76 € à Théotime : n\'est plus compté comme achat');
      await ajouter({ sens: 'virement', compte_id: ING, compte_dest_id: theo.compte_id, montant: 179.76, date_piece: theoAchat.reglement_iso, date_reglement: theoAchat.reglement_iso,
        libelle: 'Remboursement à Théotime Jans (affiches, boosts Instagram, étiquettes des bières)', tiers: 'Théotime Jans', membre_id: theo.id },
      '… et devient un remboursement de son compte de membre', ligne);
    }
    // 6. Cachet de Maëlle + DJ : 200 € et non 350 €
    const maelle = await one(`e.libelle = 'Cachet de Maëlle + DJ' AND e.montant = 350`, []);
    if (maelle) {
      await maj(maelle, { montant: '200.00' }, 'Cachet de Maëlle + DJ : 350 € → 200 €');
      await client.query(`UPDATE compta_caisse_paiements SET montant = 200 WHERE libelle = 'Cachet de Maëlle + DJ' AND montant = 350`);
    }
    // 7. Caisse du festival : ventes en liquide d'après SumUp, cautions rendues, écart de caisse
    const vEntrees = await one(`e.libelle = 'Ventes en espèces : Caisse des entrées' AND e.montant = 238`, []);
    const vBar = await one(`e.libelle = 'Ventes en espèces : Caisse du bar' AND e.montant = 232`, []);
    if (vEntrees && vBar) {
      await maj(vEntrees, { montant: '204.00', libelle: 'Entrées payées en espèces (13 entrées notées dans SumUp)' }, 'Entrées en espèces : 238 € → 204 € (13 entrées)');
      await maj(vBar, { montant: '237.00', libelle: 'Boissons payées en espèces (notées dans SumUp)' }, 'Boissons en espèces : 232 € → 237 €');
      const base = { compte_id: vBar.compte_id, date_piece: vBar.piece_iso, date_reglement: vBar.reglement_iso, edition_id: ed[2026] };
      await ajouter({ ...base, sens: 'recette', poste_id: P['R-BAR'], montant: 23, libelle: 'Cautions payées en espèces (cruches, gobelets)' }, 'Cautions en espèces : 23 €');
      await ajouter({ ...base, sens: 'recette', poste_id: P['R-REST'], montant: 63, libelle: 'Frites et burgers payés en espèces' }, 'Frites et burgers en espèces : 63 €');
      await ajouter({ ...base, sens: 'depense', poste_id: P['D-CAUT'], montant: 103.03, libelle: 'Cautions rendues en espèces (la moitié des 206,06 € encaissés)' }, 'Cautions rendues : 103,03 €');
      await ajouter({ ...base, sens: 'depense', poste_id: P['D-AUTR'], montant: 103.97, libelle: 'Écart de caisse (liquide manquant au comptage)',
        note: 'Liquide attendu 443,97 € (fond 320 + ventes 527 − cachets 300 − cautions 103,03), déposé 340 €.' }, 'Écart de caisse : 103,97 €');
    }
    // 8. Versement SumUp du 29/06 réparti comme dans l'export des transactions
    const suEntrees = await one(`e.libelle = 'Entrées payées par carte (versement SumUp)' AND e.montant = 858`, []);
    const suBar = await one(`e.libelle = 'Bar payé par carte (versement SumUp)' AND e.montant = 1990.59`, []);
    const suFrais = await one(`e.libelle = 'Commissions SumUp' AND e.montant = 7.05`, []);
    if (suEntrees && suBar && suFrais) {
      const ligne = await ligneDe(suBar.id);
      await maj(suEntrees, { montant: '654.00', libelle: 'Entrées payées par carte (46 entrées, versement SumUp)' }, 'Entrées par carte : 858 € → 654 €');
      await maj(suBar, { montant: '1535.94', libelle: 'Boissons payées par carte (versement SumUp)' }, 'Boissons par carte : 1 990,59 € → 1 535,94 €');
      await maj(suFrais, { montant: '29.46' }, 'Commissions SumUp : 7,05 € → 29,46 €');
      const base = { compte_id: ING, date_piece: suBar.piece_iso, date_reglement: suBar.reglement_iso, edition_id: ed[2026], tiers: 'SumUp Limited' };
      await ajouter({ ...base, sens: 'recette', poste_id: P['R-BAR'], montant: 183.06, libelle: 'Cautions payées par carte (versement SumUp)' }, 'Cautions par carte : 183,06 €', ligne);
      await ajouter({ ...base, sens: 'recette', poste_id: P['R-REST'], montant: 498, libelle: 'Frites et burgers payés par carte (versement SumUp)' }, 'Frites et burgers par carte : 498 €', ligne);
    }
    // 9. Versements Stripe : ventes brutes et frais
    const stripe = (await client.query(`SELECT e.*, to_char(e.date_piece, 'YYYY-MM-DD') AS piece_iso, to_char(e.date_reglement, 'YYYY-MM-DD') AS reglement_iso
                                          FROM compta_ecritures e WHERE NOT e.annulee AND e.tiers = 'STRIPE' AND e.poste_id = $1 AND e.compte_id = $2 AND e.exercice_id <> ALL($3::int[])`,
    [P['R-BILL'], ING, exercices.filter(x => x.statut === 'cloture').map(x => x.id)])).rows;
    let nStripe = 0;
    for (const e of stripe) {
      const t = STRIPE[Number(e.montant)];
      if (!t) continue;
      const ligne = await ligneDe(e.id);
      const { rows } = await client.query(`UPDATE compta_ecritures SET montant = $2, version = version + 1, modifie_par_nom = $3, updated_at = now() WHERE id = $1 RETURNING *`, [e.id, t[0].toFixed(2), AUTEUR]);
      await histo(e.id, 'modification', e, rows[0]);
      await G.insererEcriture(client, { source: 'correction', sens: 'depense', poste_id: P['D-FRAI'], compte_id: ING, montant: t[1], date_piece: e.piece_iso, date_reglement: e.reglement_iso,
        libelle: 'Commissions Stripe (billetterie en ligne)', tiers: 'STRIPE', edition_id: e.edition_id }, opts).then(f => lier(ligne, f.id));
      nStripe++;
    }
    if (nStripe) note(`Versements Stripe : ${nStripe} versements comptés en ventes brutes, frais à part`);
    // 10. Essais du terminal SumUp
    for (const m of [5.88, 0.99]) {
      const e = await one(`e.libelle = 'Versement SumUp — à préciser' AND e.montant = $1`, [m]);
      if (e) await maj(e, { poste_id: P['R-AUTR'], libelle: 'Essais du terminal SumUp (GertrudeBar)' }, `Versement SumUp de ${C.euro(m)} : essai du terminal`);
    }
    // 11. Seconde cotisation de Bernard : avance pour 2027-2028
    const cotis = (await client.query(`SELECT e.*, to_char(e.date_piece, 'YYYY-MM-DD') AS piece_iso FROM compta_ecritures e
                                         WHERE NOT e.annulee AND e.poste_id = $1 AND e.tiers = 'Bernard Kamp' AND e.periode_cotisation = '2026-27' ORDER BY e.date_piece DESC, e.id DESC`, [P['R-COTI']])).rows;
    if (cotis.length === 2) await maj(cotis[0], { periode_cotisation: '2027-28', libelle: 'Cotisation 2027-28 (payée d\'avance)' }, 'Seconde cotisation de Bernard : période 2027-2028');
    // 12. Courses Colruyt : 208,51 € de boissons, 80 € de nourriture des bénévoles
    const colruyt = await one(`e.libelle = 'Courses Colruyt (avancées par Guillaume)' AND e.montant = 288.51`, []);
    if (colruyt) {
      const ligne = await ligneDe(colruyt.id);
      await maj(colruyt, { montant: '208.51', libelle: 'Boissons pour le bar (Colruyt, avancées par Guillaume)' }, 'Courses Colruyt : 208,51 € de boissons…');
      await ajouter({ sens: 'depense', poste_id: P['D-BENE'], compte_id: colruyt.compte_id, montant: 80, date_piece: colruyt.piece_iso, date_reglement: colruyt.reglement_iso,
        libelle: 'Nourriture des bénévoles (Colruyt, avancée par Guillaume)', tiers: colruyt.tiers, edition_id: ed[2026] }, '… et 80 € de nourriture des bénévoles', ligne);
    }
    // 13. Sinistres : franchise et ampli cassé
    const franchise = await one(`e.libelle LIKE 'Franchise d''assurance%' AND e.montant = 500 AND e.date_reglement IS NULL`, []);
    if (franchise) {
      await maj(franchise, { poste_id: P['D-SINI'], libelle: 'Franchise d\'assurance (sinistre pendant le festival)', note: 'En attente de la confirmation de l\'assureur. À payer en 2027.' },
        'Franchise de 500 € : poste Sinistres');
    }
    const ampli = await one(`e.libelle = 'Remboursement de l''ampli cassé pendant le festival'`, []);
    if (!ampli) {
      await ajouter({ sens: 'depense', poste_id: P['D-SINI'], montant: 755, date_piece: '2026-06-27', edition_id: ed[2026], libelle: 'Remboursement de l\'ampli cassé pendant le festival',
        note: 'À payer en 2027. Bénéficiaire, devis ou facture à préciser.' }, 'Ampli cassé : 755 € à payer (poste Sinistres)');
    }
    // 14. Postes : nourriture, reprise des invendus, ventes de bières hors festival
    const reclasse = async (cond, params, poste, texte) => {
      const { rows } = await client.query(`SELECT * FROM compta_ecritures e WHERE NOT e.annulee AND e.poste_id <> $1 AND ${cond}`, [poste, ...params]);
      for (const e of rows) {
        const { rows: r2 } = await client.query(`UPDATE compta_ecritures SET poste_id = $2, version = version + 1, modifie_par_nom = $3, updated_at = now() WHERE id = $1 RETURNING *`, [e.id, poste, AUTEUR]);
        await histo(e.id, 'modification', e, r2[0]);
      }
      if (rows.length) note(`${texte} (${rows.length})`);
    };
    await reclasse(`e.libelle IN ('Location des friteuses (avancée par Guillaume)', 'Bonbonnes de gaz pour la friteuse (avancées par Guillaume)', 'Achat Ava (avancé par Guillaume)')`, [], P['D-REST'], 'Friteuses, gaz et Ava : achats de nourriture');
    await reclasse(`(e.libelle = 'Reprise de boissons invendues' OR e.libelle LIKE 'Note de crédit Flex Delivery%')`, [], P['R-INVD'], 'Reprises d\'invendus : poste dédié');
    await reclasse(`e.edition_id = $2 AND e.poste_id = $3 AND (e.libelle LIKE 'Vente de bières Gertrude après le festival%' OR e.libelle LIKE 'Achat de bières par Bernard%' OR e.libelle LIKE 'Vente de 12 bières%' OR e.libelle LIKE 'Vente de 24 bières%')`,
      [ed[2026], P['R-BAR']], P['R-VHF'], 'Ventes de bières hors festival : poste dédié');
    await client.query(`UPDATE compta_ecritures SET note = 'Fournitures pour les frites.' WHERE libelle = 'Achat Ava (avancé par Guillaume)' AND note IS DISTINCT FROM 'Fournitures pour les frites.'`);
    // 15. Fréquentation 2026 prouvée par SumUp et Stripe : 124 en ligne, 46 par carte, 13 en espèces, 1 virement
    for (const [canal, n] of [['en_ligne', 124], ['terminal', 46], ['especes', 13], ['virement', 1]]) {
      await client.query(`INSERT INTO compta_frequentation (edition_id, canal, nombre) VALUES ($1, $2, $3) ON CONFLICT (edition_id, canal) DO UPDATE SET nombre = EXCLUDED.nombre`, [ed[2026], canal, n]);
    }
    note('Fréquentation 2026 : 124 en ligne, 46 par carte, 13 en espèces, 1 virement (184 payants)');

    await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARKER, new Date().toISOString()]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Après coup : rapprocher ce qui peut l'être, puis contrôler le solde ING face à la banque
  const B = require('../utils/comptaBanque');
  const exercices = await C.listExercices(db);
  const ING = (await db.query("SELECT id FROM compta_comptes WHERE nom = 'Compte courant ING'")).rows[0].id;
  const auto = await B.rapprochementAuto(db, { compteId: ING, auteur: AUTEUR, exercices }).catch(() => 0);
  if (auto) note(`${auto} mouvement(s) bancaire(s) rapproché(s)`);
  const ex = C.containing(exercices, C.today());
  const solde = ex ? (await C.soldesComptes(db, ex, C.today())).find(c => c.id === ING).solde : null;
  note(`Solde ING aujourd'hui dans le journal : ${solde === null ? '—' : C.euro(solde)} (banque au 15/12/2026 : 1 124,32 €)`);
  const hors = await B.horsExtrait(db, ING);
  for (const e of hors) note(`Encore sans mouvement bancaire : ${e.piece} « ${e.libelle} » ${C.euro(e.effet)}`);
  return journal;
}

// 23/12/2026 : billets payés et personnes présentes. 28 des 124 billets en ligne n'ont pas été scannés.
// Les hypothèses 2027 posées le 22/12 (par payant) passent par personne présente, si l'équipe n'y a pas touché.
async function importGertrudeV4(db) {
  const MARK = 'demo_import_gertrude_v4';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const journal = [];
  const ed = Object.fromEntries((await db.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
  if (ed[2026]) {
    const r = await db.query(`INSERT INTO compta_frequentation (edition_id, canal, nombre) VALUES ($1, 'absents', 28) ON CONFLICT (edition_id, canal) DO NOTHING`, [ed[2026]]);
    if (r.rowCount) journal.push('Fréquentation 2026 : 28 billets en ligne payés mais non scannés');
  }
  if (ed[2027]) {
    const cle = `simulateur_${ed[2027]}`;
    const row = (await db.query('SELECT valeur FROM compta_parametres WHERE cle = $1', [cle])).rows[0];
    let etat = null;
    try { etat = row ? JSON.parse(row.valeur) : null; } catch { etat = null; }
    if (etat && etat.v === 2 && etat.hyp && etat.hyp.presence === undefined && etat.hyp.bar === 10.76 && etat.hyp.resto === 3.05) {
      Object.assign(etat.hyp, { presence: 87.2, bar: 10.36, resto: 2.94 });
      await db.query('UPDATE compta_parametres SET valeur = $2 WHERE cle = $1', [cle, JSON.stringify(etat)]);
      journal.push('Simulation 2027 : taux de présence 87,2 %, boissons 10,36 € et nourriture 2,94 € par personne présente');
    }
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// 23/12/2026 : petites dépenses à payer retirées (réglées hors de l'ASBL, sans toucher aux avances de
// personne ; les 1 190,29 € dus à Bernard restent tels qu'il les a indiqués) et cashback dû à Wonka (Wishelf) :
// 1 100 € reçus = 400 € de sponsoring + 700 € à lui rendre.
async function importGertrudeV5(db, G) {
  const MARK = 'demo_import_gertrude_v5';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const journal = [];
  const client = await db.connect();
  await client.query('BEGIN');
  try {
    const P = Object.fromEntries((await client.query('SELECT id, code FROM compta_postes')).rows.map(r => [r.code, r.id]));
    if (!P['D-RETR']) throw new Error('poste D-RETR manquant (migration 052)');
    const ed = Object.fromEntries((await client.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
    const exercices = await C.listExercices(client);
    // Petites dépenses encore « à payer » : réglées hors de l'ASBL
    const petites = (await client.query(
      `SELECT * FROM compta_ecritures WHERE NOT annulee AND date_reglement IS NULL AND sens = 'depense'
          AND libelle IN ('Impression NB en A2 (Bureau Vallée)', 'Envoi des étiquettes à Cheers & Buddies')`)).rows;
    for (const e of petites) {
      const { rows } = await client.query(
        `UPDATE compta_ecritures SET annulee = true, motif_annulation = $2, annulee_par_nom = $3, annulee_at = now(), version = version + 1, modifie_par_nom = $3, updated_at = now()
          WHERE id = $1 RETURNING *`, [e.id, 'Réglée hors de l\'ASBL, sans avance à rembourser', 'Corrections du 23/12/2026']);
      await client.query('INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
        [e.id, 'annulation', 'Corrections du 23/12/2026', JSON.stringify(C.snapshot(e)), JSON.stringify(C.snapshot(rows[0]))]);
      journal.push(`« ${e.libelle} » (${C.euro(e.montant)}) retirée des dettes : réglée hors de l'ASBL`);
    }
    // Cashback dû à Wonka (Wishelf)
    const deja = (await client.query(`SELECT 1 FROM compta_ecritures WHERE NOT annulee AND poste_id = $1 AND tiers LIKE 'Wishelf%'`, [P['D-RETR']])).rows.length;
    if (!deja && ed[2026]) {
      await G.insererEcriture(client, {
        source: 'correction', sens: 'depense', poste_id: P['D-RETR'], montant: 700, date_piece: '2026-06-27', edition_id: ed[2026],
        libelle: 'Cashback dû à Wonka (sponsoring de 400 € sur les 1 100 € reçus)', tiers: 'Wishelf (Wonka)',
        note: 'Wishelf (Wonka, Jaguarundi) a versé 1 100 € : 400 € de sponsoring et 700 € à lui rendre.',
      }, { auteur: 'Corrections du 23/12/2026', exercices });
      journal.push('Cashback de 700 € dû à Wonka (Wishelf) : dette ajoutée ; son sponsoring est de 400 €');
    }
    await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return journal;
}

// 23/12/2026 (suite) : les 48 entrées en liquide étaient une estimation du trésorier (770 € ÷ 16 €), fondée
// sur des cachets mal comptés et sans le fond de caisse. Seules les 13 entrées en liquide notées dans SumUp
// sont gardées : 184 billets payés, 156 présents. Les sponsors jamais reçus passent en « refusé ».
async function importGertrudeV6(db) {
  const MARK = 'demo_import_gertrude_v6';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const journal = [];
  const ed = Object.fromEntries((await db.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
  if (ed[2026]) {
    await db.query(`INSERT INTO compta_frequentation (edition_id, canal, nombre) VALUES ($1, 'especes', 13)
                    ON CONFLICT (edition_id, canal) DO UPDATE SET nombre = EXCLUDED.nombre`, [ed[2026]]);
    journal.push('Fréquentation 2026 : 13 entrées en espèces (comptées dans SumUp) au lieu de l\'estimation de 48');
    const r = await db.query(`UPDATE sponsor_editions se SET statut = 'refuse' FROM sponsor_fiches f
                               WHERE f.id = se.fiche_id AND f.nom IN ('Du Pain Une Fois', 'Indie') AND se.edition_id = $1 AND se.statut = 'accord'`, [ed[2026]])
      .catch(() => ({ rowCount: 0 }));
    if (r.rowCount) journal.push(`Sponsors jamais reçus (Du Pain Une Fois, Indie) : statut « refusé » dans le suivi des sponsors`);
    // Caisses mises en commun : les notes expliquent la répartition comptée au journal
    await db.query(`UPDATE compta_caisses SET note = $2 WHERE edition_id = $1 AND nom = 'Caisse des entrées'`, [ed[2026],
      'Les deux caisses ont été mises en commun pendant le festival. Fond de 320 € retiré au guichet le 15/06. Ventes en liquide notées dans SumUp : 527 € (13 entrées 204 €, boissons 237 €, cautions 23 €, frites et burgers 63 €). Cachets payés : Maëlle + DJ 200 €, Juliette 100 €. Cautions rendues 103,03 € et écart de caisse 103,97 € (au journal). Reste déposé le 16/08 : 340 € pour les deux caisses (ici 45 € en billets et 63 € en pièces).']);
    await db.query(`UPDATE compta_caisses SET note = $2 WHERE edition_id = $1 AND nom = 'Caisse du bar'`, [ed[2026],
      'Caisse mise en commun avec celle des entrées : voir sa note. Reste déposé le 16/08 : 225 € en billets et 7 € en pièces.']);
    journal.push('Caisses 2026 : notes mises à jour (caisses mises en commun)');
  }
  if (ed[2025]) {
    const r = await db.query(`UPDATE sponsor_editions se SET statut = 'refuse' FROM sponsor_fiches f
                               WHERE f.id = se.fiche_id AND f.nom = 'Araucaria' AND se.edition_id = $1 AND se.statut = 'accord'`, [ed[2025]])
      .catch(() => ({ rowCount: 0 }));
    if (r.rowCount) journal.push('Araucaria 2025 (75 €), jamais reçu : statut « refusé »');
  }
  if (ed[2027]) {
    const cle = `simulateur_${ed[2027]}`;
    const row = (await db.query('SELECT valeur FROM compta_parametres WHERE cle = $1', [cle])).rows[0];
    let etat = null;
    try { etat = row ? JSON.parse(row.valeur) : null; } catch { etat = null; }
    if (etat && etat.v === 2 && etat.hyp && etat.hyp.presence === 87.2 && etat.hyp.bar === 10.36 && etat.hyp.resto === 2.94) {
      Object.assign(etat.hyp, { presence: 84.8, bar: 12.69, resto: 3.6 });
      await db.query('UPDATE compta_parametres SET valeur = $2 WHERE cle = $1', [cle, JSON.stringify(etat)]);
      journal.push('Simulation 2027 : présence 84,8 %, boissons 12,69 € et nourriture 3,60 € par personne présente (base 156 présents)');
    }
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// 23/12/2026 (fin) : le versement SumUp du 29/06 et la régularisation de 0,18 € restaient sans mouvement
// bancaire. Le rapprochement automatique sait maintenant relier un virement à toutes les écritures du jour.
async function importGertrudeV7(db) {
  const MARK = 'demo_import_gertrude_v7';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const B = require('../utils/comptaBanque');
  const journal = [];
  const ING = (await db.query("SELECT id FROM compta_comptes WHERE nom = 'Compte courant ING'")).rows[0];
  if (ING) {
    const exercices = await C.listExercices(db);
    const n = await B.rapprochementAuto(db, { compteId: ING.id, auteur: 'Corrections du 23/12/2026', exercices });
    if (n) journal.push(`${n} mouvement(s) bancaire(s) rapproché(s) automatiquement`);
    // Mouvements ignorés à tort : les propositions évidentes sont appliquées
    for (const p of await B.propositionsHorsExtrait(db, ING.id)) {
      try {
        await B.rapprocher(db, { ligneId: p.ligne.id, ecritureIds: p.ecritures.map(e => e.id), auteur: 'Corrections du 23/12/2026', exercices });
        journal.push(`Mouvement du ${C.frDate(p.ligne.date_iso)} (${C.euro(p.ligne.montant)}) relié à ${p.ecritures.length} écriture(s)`);
      } catch (err) { journal.push(`Mouvement du ${C.frDate(p.ligne.date_iso)} non relié : ${err.message}`); }
    }
    const reste = await B.horsExtrait(db, ING.id);
    journal.push(reste.length ? `${reste.length} écriture(s) encore sans mouvement bancaire (page Banque)` : 'Toutes les écritures ING ont leur mouvement bancaire');
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// 23/12/2026 : la cotisation de Tanguy Kamp (12 €, 03/12/2026) portait « 2025-2026 » ; il est en ordre pour 2026-27
async function importGertrudeV8(db) {
  const MARK = 'demo_import_gertrude_v8';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const journal = [];
  const { rows } = await db.query(`SELECT * FROM compta_ecritures WHERE NOT annulee AND tiers = 'Tanguy Kamp' AND periode_cotisation = '2025-26'`);
  const C = require('../utils/compta');
  for (const e of rows) {
    const { rows: r2 } = await db.query(
      `UPDATE compta_ecritures SET periode_cotisation = '2026-27', libelle = 'Cotisation 2026-27', version = version + 1, modifie_par_nom = 'Corrections du 23/12/2026', updated_at = now()
        WHERE id = $1 RETURNING *`, [e.id]);
    await db.query('INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
      [e.id, 'modification', 'Corrections du 23/12/2026', JSON.stringify(C.snapshot(e)), JSON.stringify(C.snapshot(r2[0]))]);
    journal.push('Cotisation de Tanguy Kamp (12 €) : comptée pour 2026-27');
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// 23/12/2026 : sponsoring 2027 simulé net du cashback (2 600 € comme en 2026, et non 3 300 € bruts) ;
// contrôle du compte de Bernard (1 190,29 € indiqués par lui) et de la trésorerie, détaillé dans les journaux
async function importGertrudeV9(db, G) {
  const MARK = 'demo_import_gertrude_v9';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const B = require('../utils/comptaBanque');
  const journal = [];
  const ed = Object.fromEntries((await db.query('SELECT id, annee FROM editions')).rows.map(r => [r.annee, r.id]));
  if (ed[2027]) {
    const cle = `simulateur_${ed[2027]}`;
    const row = (await db.query('SELECT valeur FROM compta_parametres WHERE cle = $1', [cle])).rows[0];
    let etat = null;
    try { etat = row ? JSON.parse(row.valeur) : null; } catch { etat = null; }
    if (etat && etat.v === 2 && etat.postes && etat.postes['R-SPON'] === 3300) {
      etat.postes['R-SPON'] = 2600;
      delete etat.postes['D-RETR'];
      await db.query('UPDATE compta_parametres SET valeur = $2 WHERE cle = $1', [cle, JSON.stringify(etat)]);
      journal.push('Simulation 2027 : sponsoring net 2 600 € (3 300 € reçus en 2026 − 700 € de cashback à Wonka)');
    }
  }
  const bernard = (await G.membres(db, null)).find(m => m.nom === 'Bernard Kamp');
  if (bernard) journal.push(`Compte de Bernard : l'ASBL lui doit ${C.euro(bernard.du)} (il a indiqué 1 190,29 €)${Math.abs(bernard.du - 1190.29) > 0.004 ? ' — ÉCART à vérifier sur la page Membres' : ''}`);
  const ING = (await db.query("SELECT id FROM compta_comptes WHERE nom = 'Compte courant ING'")).rows[0];
  if (ING) {
    const k = await B.controleSolde(db, ING.id);
    if (k) journal.push(`Trésorerie ING : la banque a bougé de ${C.euro(k.banque)}, le journal de ${C.euro(k.journal)} (écart ${C.euro(k.ecart)})`);
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// 23/12/2026 (soir) : d'après les captures du site de test. Cotisations de Tanguy saisies une seconde fois
// le 22/12 (12 € et 0,10 €, sur ING sans virement) et petites dépenses passées sur le compte de Bernard
// (impression A2 3,50 €, envoi des étiquettes 9,95 €) : annulées, la trésorerie et le compte de Bernard reviennent.
async function importGertrudeV10(db) {
  const MARK = 'demo_import_gertrude_v10';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const journal = [];
  const AUTEUR = 'Corrections du 23/12/2026';
  const annuler = async (e, motif) => {
    const { rows } = await db.query(
      `UPDATE compta_ecritures SET annulee = true, motif_annulation = $2, annulee_par_nom = $3, annulee_at = now(), version = version + 1, modifie_par_nom = $3, updated_at = now()
        WHERE id = $1 AND NOT annulee RETURNING *`, [e.id, motif, AUTEUR]);
    if (!rows.length) return false;
    await db.query('INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
      [e.id, 'annulation', AUTEUR, JSON.stringify(C.snapshot(e)), JSON.stringify(C.snapshot(rows[0]))]);
    const libres = (await db.query('DELETE FROM compta_rapprochements WHERE ecriture_id = $1 RETURNING ligne_id', [e.id])).rows;
    for (const l of libres) await db.query(`UPDATE compta_banque_lignes SET statut = 'a_traiter' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM compta_rapprochements WHERE ligne_id = $1)`, [l.ligne_id]);
    return true;
  };
  // Cotisations en double : par membre et par période, on garde celle reliée à un virement (sinon la plus ancienne)
  const cotis = (await db.query(
    `SELECT e.*, to_char(e.date_piece, 'DD/MM/YYYY') AS date_fr, EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id) AS rapprochee
       FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
      WHERE p.code = 'R-COTI' AND NOT e.annulee AND e.membre_id IS NOT NULL AND e.periode_cotisation IS NOT NULL
      ORDER BY e.membre_id, e.periode_cotisation, (EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id)) DESC, e.date_piece, e.id`)).rows;
  const vus = new Set();
  for (const e of cotis) {
    const k = `${e.membre_id}|${e.periode_cotisation}`;
    if (!vus.has(k)) { vus.add(k); continue; }
    if (e.rapprochee) continue;
    if (await annuler(e, 'Cotisation saisie deux fois pour la même période (sans virement correspondant)')) {
      journal.push(`Cotisation en double annulée : ${e.tiers || 'membre'} ${e.periode_cotisation}, ${C.euro(e.montant)} du ${e.date_fr}`);
    }
  }
  // Petites dépenses réglées hors de l'ASBL mais passées sur un compte de membre
  const petites = (await db.query(
    `SELECT e.* FROM compta_ecritures e JOIN compta_comptes c ON c.id = e.compte_id
      WHERE NOT e.annulee AND c.type = 'membre' AND e.libelle IN ('Impression NB en A2 (Bureau Vallée)', 'Envoi des étiquettes à Cheers & Buddies')`)).rows;
  for (const e of petites) {
    if (await annuler(e, 'Réglée hors de l\'ASBL, sans avance à rembourser')) journal.push(`« ${e.libelle} » (${C.euro(e.montant)}) retirée du compte de membre`);
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// Patrimoine hors trésorerie : stock de bières restant après le festival et matériel acheté en 2025
// (part encore à compter selon le fichier du trésorier). Les Ecocups restent à inscrire à la main.
async function importGertrudeV11(db) {
  const MARK = 'demo_import_gertrude_v11';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const C = require('../utils/compta');
  const journal = [];
  const biens = [
    ['Bières Gertrude (bouteilles)', 'stock', 80, 2.20, '2026-06-28', null,
      'Restées après le festival 2026. Valeur au prix d\'achat (2,20 €), revendues 3,50 € pièce.'],
    ['Matériel acheté en 2025 (lecteurs SumUp, générateur, cruches…)', 'materiel', 1, 239.60, '2026-05-01', null,
      'Part encore à compter selon le fichier du trésorier (achats de 2025 étalés sur 2025, 2026 et 2027). Achats de 2025 : 4 lecteurs SumUp 80 €, platines 150 €, générateur 75,01 €, cruches 55 €, multiprise 15 €, bambou et rubalise 145,18 €. Une cruche prêtée aux scouts n\'est pas encore rendue.'],
  ];
  for (const [nom, categorie, quantite, unitaire, entree, lieu, note] of biens) {
    const exists = (await db.query('SELECT 1 FROM compta_biens WHERE nom = $1', [nom])).rows.length;
    if (exists) continue;
    await db.query('INSERT INTO compta_biens (nom, categorie, quantite, valeur_unitaire, lieu, note, date_entree) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [nom, categorie, quantite, unitaire, lieu, note, entree]);
    journal.push(`${nom} inscrit au patrimoine : ${C.euro(quantite * unitaire)}`);
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

// Prêt en cours : la cruche prêtée aux scouts en mai 2026 et pas encore rendue (fichier du trésorier)
async function importGertrudeV12(db) {
  const MARK = 'demo_import_gertrude_v12';
  const done = await db.query('SELECT 1 FROM settings WHERE key = $1', [MARK]).catch(() => ({ rows: [] }));
  if (done.rows.length) return null;
  const journal = [];
  const exists = (await db.query(`SELECT 1 FROM compta_prets WHERE objet = 'Cruche' AND emprunteur = 'Les scouts'`)).rows.length;
  if (!exists) {
    const bien = (await db.query(`SELECT id FROM compta_biens WHERE nom LIKE 'Matériel acheté en 2025%' LIMIT 1`)).rows[0];
    await db.query(`INSERT INTO compta_prets (objet, bien_id, quantite, emprunteur, date_pret, note) VALUES ('Cruche', $1, 1, 'Les scouts', '2026-05-01', $2)`,
      [bien ? bien.id : null, 'Prêtée en mai 2026 (jour à préciser), pas encore rendue selon le fichier du trésorier.']);
    journal.push('Prêt en cours : une cruche aux scouts depuis mai 2026');
  }
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [MARK, new Date().toISOString()]);
  return journal;
}

module.exports = { importGertrudeV3, importGertrudeV4, importGertrudeV5, importGertrudeV6, importGertrudeV7, importGertrudeV8, importGertrudeV9, importGertrudeV10, importGertrudeV11, importGertrudeV12 };
