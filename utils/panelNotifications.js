// Notifications du panel : ce qui attend une action de la personne connectée.
// Chaque source renvoie des éléments { type, title, detail, url, external } ; en ajouter une
// suffit à la faire apparaître dans la cloche et sur le tableau de bord.
const db = () => require('../app');

const fmtDate = date => new Date(date).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long' });

// Le signataire n'a pas de compte : le lien avec l'équipe se fait par l'adresse email.
// Les emails de comptes sont vérifiés, le lien personnel n'est donc montré qu'à son destinataire.
async function signaturesToSign(user) {
  const { rows } = await db().query(
    `SELECT d.titre, d.expires_at, d.created_by_name, s.token
       FROM signature_signers s
       JOIN signature_documents d ON d.id = s.document_id
      WHERE LOWER(s.email) = LOWER($1) AND s.signed_at IS NULL
        AND d.status = 'pending' AND d.expires_at > NOW()
      ORDER BY d.expires_at ASC`,
    [user.email]
  );
  return rows.map(row => ({
    type: 'signature',
    title: `À signer : ${row.titre}`,
    detail: `${row.created_by_name ? `Envoyé par ${row.created_by_name}. ` : ''}À signer avant le ${fmtDate(row.expires_at)}.`,
    url: `/signer/${row.token}`,
    external: true
  }));
}

// Tout le monde a signé mais le PDF final n'a pas pu être généré
async function signaturesBlocked() {
  const { rows } = await db().query(
    `SELECT d.titre
       FROM signature_documents d
      WHERE d.status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM signature_signers s WHERE s.document_id = d.id AND s.signed_at IS NULL)
      ORDER BY d.created_at ASC`
  );
  return rows.map(row => ({
    type: 'signature-blocked',
    title: `PDF final à générer : ${row.titre}`,
    detail: 'Tous les signataires ont signé, mais la génération du PDF a échoué.',
    url: '/admin/signatures'
  }));
}

// Échéances du suivi de l'édition courante : celles d'une archive ne demandent plus d'action.
async function sponsorFollowUps(user) {
  const { rows } = await db().query(
    `SELECT f.id, f.nom, se.prochaine_action, to_char(se.prochaine_date, 'DD/MM/YYYY') AS echeance
       FROM sponsor_fiches f
       JOIN sponsor_editions se ON se.fiche_id = f.id
       JOIN editions e ON e.id = se.edition_id AND e.courante
      WHERE f.responsable_id = $1 AND se.statut <> 'refuse'
        AND se.prochaine_date <= (now() AT TIME ZONE 'Europe/Brussels')::date
      ORDER BY se.prochaine_date ASC`,
    [user.id]
  );
  return rows.map(row => ({
    type: 'sponsor-followup',
    title: `Sponsor : ${row.nom}`,
    detail: `${row.prochaine_action || 'Action à prévoir'}. Échéance : ${row.echeance}.`,
    url: `/admin/sponsors/${row.id}`
  }));
}

// La demande revient à un trésorier autre que son auteur ; à défaut, aux administrateurs.
async function expensesToReimburse(user) {
  const { rows } = await db().query(
    `SELECT d.id, d.objet, d.montant, d.demandeur_nom
       FROM depenses d
      WHERE d.statut = 'a_rembourser' AND d.demandeur_id IS DISTINCT FROM $1
        AND ($2 = 'tresorier' OR NOT EXISTS (
          SELECT 1 FROM users t WHERE t.role = 'tresorier' AND t.id IS DISTINCT FROM d.demandeur_id
        ))
      ORDER BY d.created_at ASC`,
    [user.id, user.role]
  );
  return rows.map(row => ({
    type: 'expense',
    title: `À rembourser : ${Number(row.montant).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' })}`,
    detail: `${row.objet}, demande de ${row.demandeur_nom}.`,
    url: `/admin/depenses/${row.id}`
  }));
}

async function paymentsToMake(user) {
  const { rows } = await db().query(
    `SELECT objet, montant, to_char(echeance, 'DD/MM/YYYY') AS echeance
       FROM demandes_paiement WHERE destinataire_id = $1 AND statut = 'a_payer' ORDER BY echeance ASC NULLS LAST`,
    [user.id]
  );
  return rows.map(row => ({
    type: 'payment-due',
    title: `À payer : ${Number(row.montant).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' })}`,
    detail: `${row.objet}${row.echeance ? `. Échéance : ${row.echeance}` : ''}.`,
    url: '/admin/depenses/paiements'
  }));
}

async function paymentsToConfirm(user) {
  const { rows } = await db().query(
    `SELECT p.objet, p.destinataire_nom
       FROM demandes_paiement p
      WHERE p.statut = 'declare_paye' AND p.destinataire_id IS DISTINCT FROM $1
        AND ($2 = 'tresorier' OR NOT EXISTS (
          SELECT 1 FROM users t WHERE t.role = 'tresorier' AND t.id IS DISTINCT FROM p.destinataire_id
        ))
      ORDER BY p.declare_at ASC`,
    [user.id, user.role]
  );
  return rows.map(row => ({
    type: 'payment-declared',
    title: `Paiement à vérifier : ${row.destinataire_nom}`,
    detail: `${row.objet}.`,
    url: '/admin/depenses/paiements'
  }));
}

async function mailsAssigned(user) {
  const { rows } = await db().query(
    `SELECT cle, sujet, expediteur_nom, expediteur_email, compte_id
       FROM mail_gestion WHERE assigne_id = $1 AND statut IS DISTINCT FROM 'traite'
      ORDER BY date_message ASC LIMIT 20`,
    [user.id]
  );
  return rows.map(row => ({
    type: 'mail-assigned',
    title: `Message attribué : ${row.sujet || '(sans objet)'}`,
    detail: `De ${row.expediteur_nom || row.expediteur_email}.`,
    url: `/admin/mail${row.compte_id ? `?compte=${row.compte_id}` : ''}#message=${encodeURIComponent(row.cle)}`
  }));
}

async function campaignsToApprove(user) {
  const rows = await require('./campaigns').toApprove(user.id);
  return rows.map(row => ({
    type: 'campaign-approval',
    title: `Envoi à approuver : ${row.sujet}`,
    detail: `Demandé par ${row.created_by || 'un compte supprimé'}.`,
    url: `/admin/mail#envoi=${row.id}`
  }));
}

// Alertes urgentes de la comptabilité (retards, trésorerie négative, échéances dépassées)
async function comptaAlerts() {
  try {
    const list = await require('./comptaGestion').alertes(db());
    return list.filter(a => a.danger).slice(0, 5).map(a => ({ type: 'compta', title: a.titre, detail: a.detail, url: a.url }));
  } catch {
    return []; // module comptable pas encore migré : pas d'alerte plutôt qu'une erreur dans la cloche
  }
}

async function forUser(user) {
  if (!user || !user.email) return [];
  const sources = [signaturesToSign(user)];
  if (user.is_admin) sources.push(signaturesBlocked(), sponsorFollowUps(user), mailsAssigned(user), campaignsToApprove(user), require('./mailDiffere').forNotifications(user.id));
  if (user.is_admin || user.is_treasurer) sources.push(expensesToReimburse(user), paymentsToMake(user), paymentsToConfirm(user), comptaAlerts());
  return (await Promise.all(sources)).flat();
}

// Connexion sans destination précise : le panel s'ouvre si une action attend cette personne
async function hasPendingSignature(email) {
  const { rows } = await db().query(
    `SELECT 1 FROM signature_signers s JOIN signature_documents d ON d.id = s.document_id
      WHERE LOWER(s.email) = LOWER($1) AND s.signed_at IS NULL AND d.status = 'pending' AND d.expires_at > NOW()
      LIMIT 1`,
    [email]
  );
  return rows.length > 0;
}

module.exports = { forUser, hasPendingSignature };
