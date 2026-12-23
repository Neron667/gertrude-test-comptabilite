# Copie de TEST du site Gertrude Festival — module Comptabilité

Cette copie sert uniquement à essayer le nouveau module Comptabilité. Elle ne doit jamais remplacer le vrai site.

Différences avec le vrai site :

- `npm start` lance `demo/start.js`, qui crée les tables de départ sur une base vide, démarre le site, puis crée le compte administrateur de test
- les photos du festival ont été retirées (images manquantes sur les pages publiques, sans importance pour le test)
- aucune clé réelle : pas de paiement Stripe, pas d'email, pas de messagerie
- au premier démarrage, `demo/import-gertrude.js` puis `demo/import-gertrude-v2.js` importent une seule fois les comptes réels : bilan 2025-2026 (exercice clôturé), édition 2025 hors journal, mouvements ING 2026 (sans numéros de compte), membres et leurs avances, caisses, fréquentation, sponsors et les trois budgets 2026 ; l'édition 2027 est créée. Pour ne pas importer : variable `DEMO_IMPORT=false`
- le dépôt GitHub de test doit rester privé : il contient des noms de membres et de sponsors et des communications bancaires

Après le premier démarrage, onglet Banque :

1. importer les deux extraits CSV d'ING (ils ne sont pas dans le dépôt, exprès) ;
2. cliquer « Rapprocher automatiquement » : les 113 mouvements non nuls se rapprochent seuls (y compris le versement SumUp de 2 841,54 € et les deux régularisations) ;
3. vérifier que la page Banque n'affiche aucune « écriture absente de l'extrait » ;
4. saisir le solde indiqué par ING : 1 124,32 €. L'écart doit être nul.

Au démarrage suivant, `demo/import-gertrude-v3.js` applique une fois les corrections du 22/12/2026 (doublons, sponsors jamais reçus, caisse, SumUp, Stripe, Théotime, Colruyt, sinistres, fréquentation) et remet à payer les dettes marquées payées sur ING sans virement. Le détail s'affiche dans les journaux de Railway (lignes « · »). Les hypothèses du budget 2027 sont posées dans le simulateur, lié au journal. Les étapes du 23/12/2026 ajoutent les billets non utilisés (28), retirent les petites dépenses réglées hors de l'ASBL, ajoutent le cashback de 700 € dû à Wonka, ramènent les entrées en liquide à 13 (comptées dans SumUp) passent les sponsors jamais reçus en « refusé » relient le versement SumUp du 29/06 et la régularisation de 0,18 € à leurs mouvements bancaires, comptent la cotisation de Tanguy pour 2026-27 et passent le sponsoring 2027 simulé en net (2 600 €). Les journaux Railway affichent aussi le compte de Bernard et le contrôle de la trésorerie ING. Le patrimoine reçoit aussi les 80 bières restantes (176 €) et la part restante du matériel acheté en 2025 (239,60 €) ; les Ecocups sont à inscrire à la main dans l'onglet « Patrimoine ». La cruche prêtée aux scouts en mai 2026 y figure comme prêt en cours. Pour ne pas appliquer les corrections : variable `DEMO_CORRECTIONS=false`.

Variables Railway du service du site :

| Variable | Valeur |
|---|---|
| `DB_URL` | `${{Postgres.DATABASE_URL}}` |
| `SESSION_SECRET` | une longue suite de caractères au hasard |
| `DEMO_ADMIN_USER` | l'identifiant de connexion choisi |
| `DEMO_ADMIN_PASSWORD` | le mot de passe choisi (8 caractères minimum) |

Connexion : `https://<adresse-railway>/auth/login`, puis menu Comptabilité.

Les justificatifs déposés disparaissent à chaque redéploiement (pas de volume persistant) : normal pour un test.
Une fois le test terminé, supprimer le projet Railway.

## Transférer la comptabilité vers le vrai site

Quand le module est installé sur le vrai site : sur cette copie de test, Comptabilité > Paramètres > « Sauvegarde et transfert » > « Télécharger la sauvegarde complète ». Sur le vrai site, même endroit, « Importer » (compte administrateur). Tout le détail est dans `A_LIRE_MODULE_COMPTABILITE.md`, livré avec le module.
