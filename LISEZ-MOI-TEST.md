# Copie de TEST du site Gertrude Festival — module Comptabilité

Cette copie sert uniquement à essayer le nouveau module Comptabilité. Elle ne doit jamais remplacer le vrai site.

Différences avec le vrai site :

- `npm start` lance `demo/start.js`, qui crée les tables de départ sur une base vide, démarre le site, puis crée le compte administrateur de test
- les photos du festival ont été retirées (images manquantes sur les pages publiques, sans importance pour le test)
- aucune clé réelle : pas de paiement Stripe, pas d'email, pas de messagerie
- au premier démarrage, `demo/import-gertrude.js` importe une seule fois les comptes réels : bilan 2025-2026 (exercice clôturé), édition 2025 hors journal, édition 2026 avec son budget, ses sponsors et les avances à rembourser. Pour ne pas importer : variable `DEMO_IMPORT=false`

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
