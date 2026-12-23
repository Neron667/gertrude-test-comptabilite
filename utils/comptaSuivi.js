// Comptabilité, troisième vague : suivi du budget pendant l'année, comparaison de versions, prêts de
// matériel, justificatifs manquants, chiffres de l'année civile (IPM) et tableau de bord du trésorier.
const C = require('./compta');
const G = require('./comptaGestion');

const pct = (part, total) => (total > 0 ? Math.round((part / total) * 1000) / 10 : null);

// ── Suivi du budget ──
// Budget de la version (de référence par défaut) face au réalisé de l'édition : écritures réglées ou non,
// plus les montants hors journal. Une dépense à partir du seuil (80 % par défaut) est « proche », au-delà
// de 100 % « dépassée ». Une recette suit ce qui est déjà acquis.
async function suiviBudget(db, editionId, versionId = null) {
  const seuil = Number(await G.parametre(db, 'alerte_budget_pct', '80')) || 80;
  const vid = versionId || await G.referenceId(db, editionId);
  if (!vid) return null;
  const version = (await db.query('SELECT id, nom, reference, verrouillee, participants FROM compta_budget_versions WHERE id = $1 AND edition_id = $2', [vid, editionId])).rows[0];
  if (!version) return null;
  const r = await C.rapportEdition(db, editionId, null, vid);
  const lignes = r.lignes.filter(l => l.budget || l.total).map(l => {
    const p = pct(l.total, l.budget);
    const etat = l.sens === 'depense'
      ? (l.budget === 0 ? (l.total > 0 ? 'hors_budget' : 'ok') : p > 100 ? 'depasse' : p >= seuil ? 'proche' : 'ok')
      : (l.budget === 0 ? 'ok' : p >= 100 ? 'atteint' : 'ok');
    return { id: l.id, code: l.code, libelle: l.libelle, sens: l.sens, budget: l.budget, realise: l.total, regle: l.regle, a_regler: l.a_regler,
      reste: C.round(l.budget - l.total), pct: p, barre: Math.min(100, Math.max(0, p || (l.total > 0 ? 100 : 0))), etat };
  });
  const bloc = sens => {
    const list = lignes.filter(l => l.sens === sens);
    const budget = C.round(list.reduce((t, l) => t + l.budget, 0));
    const realise = C.round(list.reduce((t, l) => t + l.realise, 0));
    return { lignes: list, budget, realise, reste: C.round(budget - realise), pct: pct(realise, budget) };
  };
  const recettes = bloc('recette');
  const depenses = bloc('depense');
  return {
    version, seuil, recettes, depenses,
    resultat: { budget: C.round(recettes.budget - depenses.budget), realise: C.round(recettes.realise - depenses.realise) },
    proches: depenses.lignes.filter(l => l.etat === 'proche'),
    depasses: depenses.lignes.filter(l => l.etat === 'depasse' || l.etat === 'hors_budget'),
  };
}

// Éditions suivies (alertes, tableau de bord) : celles qui n'ont pas encore eu lieu, ou dont le festival date
// de moins de 30 jours (dernières factures), et qui ont un budget de référence
async function editionsSuivies(db) {
  const today = C.today();
  return (await db.query(
    `SELECT ed.id, ed.nom, ed.annee FROM editions ed
      WHERE COALESCE(ed.date_event::date, make_date(ed.annee, 12, 31)) >= $1::date - 30
        AND EXISTS (SELECT 1 FROM compta_budget_versions v WHERE v.edition_id = ed.id AND v.reference)
      ORDER BY ed.annee`, [today])).rows;
}

// ── Comparaison de deux versions du budget ──
async function comparerVersions(db, editionId, aId, bId) {
  const vs = (await db.query('SELECT id, nom, reference, verrouillee, participants, simulation FROM compta_budget_versions WHERE edition_id = $1 AND id = ANY($2)', [editionId, [aId, bId]])).rows;
  const a = vs.find(v => v.id === aId);
  const b = vs.find(v => v.id === bId);
  if (!a || !b) return null;
  const [la, lb] = await Promise.all([G.lignesVersion(db, a.id), G.lignesVersion(db, b.id)]);
  const postes = (await db.query('SELECT id, code, libelle, sens, ordre FROM compta_postes ORDER BY sens DESC, ordre, libelle')).rows;
  const lignes = postes.map(p => ({ ...p, a: C.round(la[p.id] || 0), b: C.round(lb[p.id] || 0) }))
    .filter(l => l.a || l.b).map(l => ({ ...l, ecart: C.round(l.b - l.a) }));
  const tot = (sens, k) => C.round(lignes.filter(l => l.sens === sens).reduce((t, l) => t + l[k], 0));
  const totaux = k => ({ recettes: tot('recette', k), depenses: tot('depense', k), resultat: C.round(tot('recette', k) - tot('depense', k)) });
  // Hypothèses du simulateur, si les deux (ou l'une) en viennent
  const HYP = [
    ['payants', 'Billets payés', 'n'], ['presence', 'Taux de présence', '%'], ['personnes', 'Personnes présentes', 'n'], ['invites', 'Invités', 'n'],
    ['prix', 'Prix moyen d\'entrée', '€'], ['bar', 'Boissons par présent', '€'], ['coutBar', 'Achats du bar (% des ventes)', '%'],
    ['resto', 'Nourriture par présent', '€'], ['coutResto', 'Achats de nourriture (% des ventes)', '%'],
    ['membres', 'Membres cotisants', 'n'], ['cotisation', 'Cotisation', '€'], ['objectif', 'Dette à rattraper', '€'], ['reste', 'Reste après dette', '€'],
  ];
  const ra = a.simulation && a.simulation.resume;
  const rb = b.simulation && b.simulation.resume;
  const fmt = (v, t) => (v === undefined || v === null ? '—' : t === '€' ? C.euro(v) : t === '%' ? `${String(Math.round(v * 10) / 10).replace('.', ',')} %` : String(v));
  const hypotheses = ra || rb ? HYP.map(([k, label, t]) => ({ label, a: fmt(ra && ra[k], t), b: fmt(rb && rb[k], t), different: (ra && ra[k]) !== (rb && rb[k]) })) : [];
  return { a: { ...a, simulation: undefined, ...totaux('a') }, b: { ...b, simulation: undefined, ...totaux('b') }, lignes, hypotheses };
}

// ── Prêts de matériel ──
async function prets(db) {
  const today = C.today();
  const { rows } = await db.query(
    `SELECT p.id, p.objet, p.bien_id, b.nom AS bien_nom, p.quantite::float AS quantite, p.emprunteur, p.contact, p.caution::float AS caution,
            p.etat_retour, p.note, to_char(p.date_pret, 'YYYY-MM-DD') AS date_pret, to_char(p.retour_prevu, 'YYYY-MM-DD') AS retour_prevu,
            to_char(p.rendu_le, 'YYYY-MM-DD') AS rendu_le
       FROM compta_prets p LEFT JOIN compta_biens b ON b.id = p.bien_id
      ORDER BY p.rendu_le IS NOT NULL, p.rendu_le DESC, p.date_pret`
  ).catch(err => (err.code === '42P01' ? { rows: [] } : Promise.reject(err)));
  return rows.map(p => {
    const jours = Math.round((Date.parse(today) - Date.parse(p.date_pret)) / 86400000);
    const enRetard = !p.rendu_le && (p.retour_prevu ? p.retour_prevu < today : jours > 60);
    return { ...p, jours, enRetard, enCours: !p.rendu_le };
  });
}

// ── Justificatifs manquants ──
// Dépenses payées sans pièce, regroupées par la personne qui a payé (compte de membre) ou par compte.
async function justificatifsManquants(db) {
  const { rows } = await db.query(
    `SELECT e.id, e.libelle, e.tiers, e.montant::float AS montant, e.version, to_char(e.date_reglement, 'YYYY-MM-DD') AS date_reglement,
            to_char(e.date_piece, 'YYYY-MM-DD') AS date_piece, c.nom AS compte, c.type AS compte_type, m.id AS membre_id, m.nom AS membre, m.email,
            x.code AS exercice_code, e.numero, x.statut = 'cloture' AS cloture, p.libelle AS poste
       FROM compta_ecritures e
       JOIN compta_exercices x ON x.id = e.exercice_id
       LEFT JOIN compta_comptes c ON c.id = e.compte_id
       LEFT JOIN compta_membres m ON m.compte_id = e.compte_id
       LEFT JOIN compta_postes p ON p.id = e.poste_id
      WHERE NOT e.annulee AND e.sens = 'depense' AND e.date_reglement IS NOT NULL AND e.justificatif_fichier IS NULL
      ORDER BY x.statut = 'cloture', m.nom NULLS LAST, e.date_reglement DESC, e.id`
  );
  const groupes = [];
  for (const e of rows) {
    const cle = e.membre_id ? `m${e.membre_id}` : `c${e.compte || ''}`;
    let g = groupes.find(x => x.cle === cle);
    if (!g) groupes.push(g = { cle, nom: e.membre || e.compte || 'Sans compte', membre: !!e.membre_id, email: e.email || null, pieces: [] });
    g.pieces.push({ ...e, piece: C.pieceLabel(e.exercice_code, e.numero) });
  }
  for (const g of groupes) g.total = C.round(g.pieces.reduce((t, e) => t + e.montant, 0));
  return { total: rows.length, ouvertes: rows.filter(e => !e.cloture).length, groupes };
}

// Message de relance prêt à envoyer (le site n'envoie rien lui-même)
function messageRelance(groupe, nomAsbl) {
  const lignes = groupe.pieces.filter(e => !e.cloture).map(e => `- ${C.frDate(e.date_reglement)} : ${e.libelle}${e.tiers ? ` (${e.tiers})` : ''}, ${C.euro(e.montant)}`);
  return {
    sujet: `${nomAsbl} : tickets et factures à retrouver`,
    corps: `Bonjour ${groupe.nom.split(' ')[0]},\n\nPour boucler les comptes, il nous manque la pièce justificative (ticket, facture ou capture d'écran du paiement) de ${lignes.length > 1 ? 'ces dépenses' : 'cette dépense'} :\n\n${lignes.join('\n')}\n\nUne photo suffit : tu peux me l'envoyer en réponse à ce message.\n\nMerci !`,
  };
}

// ── Année civile (déclaration à l'impôt des personnes morales) ──
// La période imposable d'une ASBL à l'IPM est l'année civile, même si son exercice comptable est décalé :
// recettes et dépenses réglées du 1er janvier au 31 décembre, situation au 31 décembre.
async function anneeCivile(db, annee) {
  const debut = `${annee}-01-01`;
  const fin = `${annee}-12-31`;
  const arret = fin < C.today() ? fin : C.today();
  const exercices = await C.listExercices(db);
  const postes = await C.resultatParPoste(db, { debut, fin });
  const sum = sens => C.round(postes.filter(p => p.sens === sens).reduce((t, p) => t + p.realise, 0));
  const rubriques = Object.entries(C.RUBRIQUES).sort((a, b) => a[1].ordre - b[1].ordre)
    .map(([key, r]) => ({ key, label: r.label, sens: r.sens, montant: C.round(postes.filter(p => p.rubrique === key).reduce((t, p) => t + p.realise, 0)) }))
    .filter(x => x.montant);
  // Trésorerie au début et à la fin : soldes des comptes de l'ASBL (hors comptes de membres)
  const tresoAu = async iso => {
    const ex = C.containing(exercices, iso);
    if (!ex) return null;
    const soldes = await C.soldesComptes(db, ex, iso);
    return C.round(soldes.filter(c => c.type !== 'membre').reduce((t, c) => t + c.solde, 0));
  };
  const avant = C.shiftDate(debut, -1);
  const [tresoDebut, tresoFin, ouverts, biens, membres] = await Promise.all([
    tresoAu(avant), tresoAu(arret), C.nonRegles(db, arret), C.biens(db, arret), G.membres(db, null),
  ]);
  const creances = C.round(ouverts.filter(o => o.sens === 'recette').reduce((t, o) => t + o.montant, 0));
  const dettes = C.round(ouverts.filter(o => o.sens === 'depense').reduce((t, o) => t + o.montant, 0));
  const dettesMembres = C.round(membres.filter(m => m.du > 0.005).reduce((t, m) => t + m.du, 0));
  const totalBiens = C.round(biens.filter(b => b.present).reduce((t, b) => t + b.valeur, 0));
  // Points à examiner pour la déclaration
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const interets = await q(`SELECT e.libelle, e.montant::float AS montant, to_char(e.date_reglement, 'YYYY-MM-DD') AS d FROM compta_ecritures e
                             WHERE NOT e.annulee AND e.sens = 'recette' AND e.date_reglement BETWEEN $1 AND $2
                               AND (e.libelle ILIKE '%intér%' OR e.libelle ILIKE '%interet%' OR e.libelle ILIKE '%dividende%') ORDER BY e.date_reglement`, [debut, fin]);
  // Paiements à une même personne ou un même prestataire (honoraires, cachets, prestations) :
  // à examiner pour les fiches 281.50
  const beneficiaires = await q(`SELECT COALESCE(NULLIF(TRIM(e.tiers), ''), e.libelle) AS tiers, string_agg(DISTINCT p.libelle, ', ') AS postes,
                                        COUNT(*)::int AS n, SUM(e.montant)::float AS total
                                   FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
                                  WHERE NOT e.annulee AND e.sens = 'depense' AND e.date_reglement BETWEEN $1 AND $2
                                    AND p.code IN ('D-ART', 'D-TECH', 'D-SECU', 'D-ADM')
                                  GROUP BY 1 HAVING SUM(e.montant) >= 125 ORDER BY SUM(e.montant) DESC`, [debut, fin]);
  const immobilier = biens.filter(b => b.present && /immeuble|terrain|bâtiment|batiment|local/i.test(b.nom));
  return {
    annee, debut, fin, arret, enCours: arret !== fin,
    exercices: exercices.filter(e => e.debut <= fin && e.fin >= debut).map(e => ({ libelle: e.libelle, debut: e.debut, fin: e.fin })),
    recettes: sum('recette'), depenses: sum('depense'), resultat: C.round(sum('recette') - sum('depense')),
    postes: postes.filter(p => p.realise), rubriques,
    tresoDebut, tresoFin, creances, dettes, dettesMembres, totalBiens,
    patrimoineNet: tresoFin === null ? null : C.round(tresoFin + totalBiens + creances - dettes - dettesMembres),
    interets: interets.map(i => ({ ...i, montant: C.round(i.montant) })),
    beneficiaires: beneficiaires.map(b => ({ ...b, total: C.round(b.total) })),
    immobilier,
  };
}

// ── Tableau de bord du trésorier ──
async function tableauDeBord(db) {
  const today = C.today();
  const exercices = await C.listExercices(db);
  const courant = C.containing(exercices, today) || exercices[0] || null;
  const r = courant ? await C.rapport(db, courant) : null;
  const [alertes, echeances, just, listePrets, membres, suivies] = await Promise.all([
    G.alertes(db), G.echeances(db, { aVenir: true }), justificatifsManquants(db), prets(db),
    G.membres(db, courant ? courant.code : null), editionsSuivies(db),
  ]);
  const budgets = [];
  for (const ed of suivies) {
    const s = await suiviBudget(db, ed.id);
    if (s) budgets.push({ edition: ed, ...s });
  }
  const derniers = (await db.query(
    `SELECT c.nom, to_char(MAX(l.date_operation), 'YYYY-MM-DD') AS dernier, COUNT(*) FILTER (WHERE l.statut = 'a_traiter')::int AS a_traiter
       FROM compta_banque_lignes l JOIN compta_comptes c ON c.id = l.compte_id GROUP BY c.nom ORDER BY c.nom`)).rows;
  const actifs = membres.filter(m => m.actif && m.effectif);
  return {
    exercice: courant, rapport: r, alertes, echeances: echeances.slice(0, 6), justificatifs: just,
    prets: listePrets.filter(p => p.enCours), pretsEnRetard: listePrets.filter(p => p.enRetard),
    dus: membres.filter(m => m.du > 0.005).sort((a, b) => b.du - a.du),
    cotisations: { periode: courant ? courant.code : null, payees: actifs.filter(m => m.cotisationPayee).length, membres: actifs.length,
      manquantes: actifs.filter(m => !m.cotisationPayee).map(m => m.nom) },
    budgets, banques: derniers,
  };
}

module.exports = { suiviBudget, editionsSuivies, comparerVersions, prets, justificatifsManquants, messageRelance, anneeCivile, tableauDeBord };
