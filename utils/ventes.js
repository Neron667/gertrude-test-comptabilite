// Définitions communes des ventes, partagées par le tableau de bord, Finances et le Jour J.
// Un billet est payant s'il vient d'un paiement Stripe : une commande entièrement couverte par
// un code promo porte un pseudo-identifiant « free_… » et compte comme offerte.
const PAYANT = "(be.stripe_session_id IS NOT NULL AND be.stripe_session_id NOT LIKE 'free\\_%')";

// Revenu net d'un billet payant : montant encaissé moins le montant remboursé, même partiel.
const NET = '(COALESCE(be.price_paid, b.prix) - COALESCE(be.rembourse_montant, 0))';

module.exports = { PAYANT, NET };
