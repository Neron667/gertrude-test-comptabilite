// Compte de résultat d'une édition : billetterie, sponsors, demandes de paiement et notes de frais.
// « Réalisé » ne compte que l'argent effectivement reçu ou versé ; « à venir » ce qui est acquis
// sans être encore réglé. Les frais Stripe ne sont pas déduits.
const { PAYANT, NET } = require('./ventes');
const { local, localTz } = require('./heureLocale');

const SPONSOR_STATUTS = {
  a_contacter: 'À contacter', contacte: 'Contacté', en_discussion: 'En discussion', accord: 'Accord', paye: 'Payé', refuse: 'Refusé',
};
const PAIEMENT_STATUTS = { a_payer: 'À payer', declare_paye: 'Paiement déclaré', recu: 'Reçu', annule: 'Annulé' };
const DEPENSE_STATUTS = { a_rembourser: 'À rembourser', rembourse: 'Remboursé', refuse: 'Refusé' };
const MOYENS = { virement: 'Virement', especes: 'Espèces', autre: 'Autre' };

const round = n => Math.round(n * 100) / 100;
const sum = (rows, keep, value) => round(rows.filter(keep).reduce((total, row) => total + (value(row) || 0), 0));

// Une ligne par billet payant ; partagée par l'export CSV et le classeur. Aucun code de billet.
async function ventesLignes(db, editionId) {
  const { rows } = await db.query(
    `SELECT TO_CHAR(${local('be.created_at')}, 'DD/MM/YYYY HH24:MI') AS date, be.stripe_session_id AS reference, b.nom AS billet,
            COALESCE(be.price_paid, b.prix)::float AS montant, COALESCE(be.promo_code, '') AS promo,
            COALESCE(be.rembourse_montant, 0)::float AS rembourse, COALESCE(TO_CHAR(${localTz('be.rembourse_at')}, 'DD/MM/YYYY HH24:MI'), '') AS rembourse_le,
            COALESCE(be.stripe_refund_id, '') AS reference_remboursement, ${NET}::float AS net
     FROM billets_emis be JOIN billets b ON b.id = be.billet_id
     WHERE b.edition_id = $1 AND ${PAYANT} ORDER BY be.created_at`,
    [editionId]
  );
  return rows;
}

async function bilanEdition(db, editionId) {
  const [billetterie, sponsors, paiements, depenses] = await Promise.all([
    db.query(
      `SELECT COALESCE(SUM(${NET}) FILTER (WHERE ${PAYANT}), 0)::float AS net
         FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE b.edition_id = $1`,
      [editionId]
    ),
    db.query(
      `SELECT f.nom, se.statut, se.montant::float AS montant, COALESCE(se.contreparties, '') AS contreparties
         FROM sponsor_editions se JOIN sponsor_fiches f ON f.id = se.fiche_id
        WHERE se.edition_id = $1 ORDER BY f.nom`,
      [editionId]
    ),
    db.query(
      `SELECT id, objet, destinataire_nom, montant::float AS montant, statut,
              TO_CHAR(${localTz('created_at')}, 'DD/MM/YYYY') AS cree_le, COALESCE(TO_CHAR(echeance, 'DD/MM/YYYY'), '') AS echeance,
              COALESCE(TO_CHAR(recu_le, 'DD/MM/YYYY'), '') AS recu_le, COALESCE(reference, '') AS reference
         FROM demandes_paiement WHERE edition_id = $1 ORDER BY id`,
      [editionId]
    ),
    db.query(
      `SELECT id, TO_CHAR(date_depense, 'DD/MM/YYYY') AS date, objet, fournisseur, categorie, montant::float AS montant,
              montant_rembourse::float AS montant_rembourse, statut, COALESCE(TO_CHAR(rembourse_le, 'DD/MM/YYYY'), '') AS rembourse_le,
              moyen, COALESCE(reference, '') AS reference, demandeur_nom, justificatif_fichier IS NOT NULL AS justificatif
         FROM depenses WHERE edition_id = $1 ORDER BY date_depense, id`,
      [editionId]
    ),
  ]);

  const s = sponsors.rows;
  const p = paiements.rows;
  const d = depenses.rows;
  const lignes = {
    billetterie: { realise: round(billetterie.rows[0].net), aVenir: 0 },
    sponsors: { realise: sum(s, r => r.statut === 'paye', r => r.montant), aVenir: sum(s, r => r.statut === 'accord', r => r.montant) },
    paiements: { realise: sum(p, r => r.statut === 'recu', r => r.montant), aVenir: sum(p, r => r.statut === 'a_payer' || r.statut === 'declare_paye', r => r.montant) },
    depenses: {
      realise: sum(d, r => r.statut === 'rembourse', r => r.montant_rembourse ?? r.montant),
      aVenir: sum(d, r => r.statut === 'a_rembourser', r => r.montant),
    },
  };
  const recettes = {
    realise: round(lignes.billetterie.realise + lignes.sponsors.realise + lignes.paiements.realise),
    aVenir: round(lignes.sponsors.aVenir + lignes.paiements.aVenir),
  };
  const solde = {
    realise: round(recettes.realise - lignes.depenses.realise),
    aVenir: round(recettes.aVenir - lignes.depenses.aVenir),
  };
  solde.prevision = round(solde.realise + solde.aVenir);

  return {
    lignes,
    recettes,
    solde,
    compteurs: {
      sponsorsPayes: s.filter(r => r.statut === 'paye').length,
      sponsorsAccord: s.filter(r => r.statut === 'accord').length,
      // Un accord sans montant ne pèse pas dans la prévision : à signaler
      sponsorsSansMontant: s.filter(r => (r.statut === 'accord' || r.statut === 'paye') && r.montant === null).length,
      paiementsRecus: p.filter(r => r.statut === 'recu').length,
      paiementsAttendus: p.filter(r => r.statut === 'a_payer' || r.statut === 'declare_paye').length,
      depensesRemboursees: d.filter(r => r.statut === 'rembourse').length,
      depensesARembourser: d.filter(r => r.statut === 'a_rembourser').length,
    },
    details: {
      sponsors: s.map(r => ({
        ...r,
        statutLabel: SPONSOR_STATUTS[r.statut] || r.statut,
        compte: r.statut === 'paye' ? 'Encaissé' : r.statut === 'accord' ? 'À venir' : 'Non compté',
      })),
      paiements: p.map(r => ({
        ...r,
        numero: `P-${String(r.id).padStart(4, '0')}`,
        statutLabel: PAIEMENT_STATUTS[r.statut] || r.statut,
      })),
      depenses: d.map(r => ({
        ...r,
        numero: `D-${String(r.id).padStart(4, '0')}`,
        statutLabel: DEPENSE_STATUTS[r.statut] || r.statut,
        moyenLabel: MOYENS[r.moyen] || '',
        justificatifLabel: r.justificatif ? 'Oui' : 'Non',
      })),
    },
  };
}

module.exports = { bilanEdition, ventesLignes };
