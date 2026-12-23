```
 ██████╗ ███████╗██████╗ ████████╗██████╗ ██╗   ██╗██████╗ ███████╗
██╔════╝ ██╔════╝██╔══██╗╚══██╔══╝██╔══██╗██║   ██║██╔══██╗██╔════╝
██║  ███╗█████╗  ██████╔╝   ██║   ██████╔╝██║   ██║██║  ██║█████╗
██║   ██║██╔══╝  ██╔══██╗   ██║   ██╔══██╗██║   ██║██║  ██║██╔══╝
╚██████╔╝███████╗██║  ██║   ██║   ██║  ██║╚██████╔╝██████╔╝███████╗
 ╚═════╝ ╚══════╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝
                    F E S T I V A L  ·  2 0 2 6
              Rhode-Saint-Genèse · 27 juin · Belgium
```

**v1.2.0** — Site web officiel du **Gertrude Festival** (Rhode-Saint-Genèse, Belgique) : billetterie en ligne, lineup, galerie photo, scanner de billets et panel d'administration sécurisé.

---

## Stack technique

| Couche | Technologie |
|---|---|
| Runtime | Node.js + Express |
| Templating | Handlebars (HBS) |
| Base de données | PostgreSQL |
| Paiement | Stripe Checkout |
| Emails | Brevo (API transactionnelle) |
| Génération PDF | PDFKit + Sharp |
| Stockage fichiers | Volume persistant (Railway) |
| Déploiement | Railway.app |

---

## Structure du projet

```
├── app.js                  # Point d'entrée — Express, middlewares, routes
├── config/                 # Stripe, settings persistants
├── locales/                # Traductions FR / EN (fr.json, en.json)
├── middlewares/            # Auth (isAdmin, isScannerOrAdmin), i18n, devMode
├── migrations/             # Scripts SQL de migration de schéma
├── models/                 # Accès base de données (Billets, LineUp, Users)
├── public/                 # Assets statiques (CSS, images, fonts)
│   ├── images/
│   │   ├── gertrudefestival-photo/   # Galerie photos édition 2025
│   │   ├── normal_ticket/            # Fonds ticket normal
│   │   └── student_ticket/           # Fonds ticket étudiant
│   └── stylesheets/
├── routes/                 # Routeurs Express par feature
├── utils/                  # Modules utilitaires
│   ├── activeUsers.js      # Visiteurs connectés (SSE)
│   ├── auditLog.js         # Journal des actions admin
│   ├── banList.js          # Gestion des IPs bannies
│   ├── errorLog.js         # Erreurs applicatives (persistance JSONL + résolution)
│   ├── generateTicket.js   # Génération PDF billet
│   ├── loginAttempts.js    # Anti-brute force (lockout 10 tentatives / 15 min)
│   ├── panicMode.js        # Mode panique (lockdown)
│   ├── sendEmail.js        # Envoi email via Brevo
│   ├── signatureService.js # Signature de PDF : tamponnage, certificat, emails
│   ├── threatDetector.js   # Détection de menaces (scan, injection, DDoS, flood 404)
│   ├── verifyTokens.js     # Tokens de vérification email
│   ├── resetTokens.js      # Tokens de réinitialisation mot de passe
│   ├── visitLog.js         # Statistiques de trafic
│   └── whiteList.js        # IPs de confiance
└── views/                  # Templates Handlebars
```

---

## Variables d'environnement

Créer un fichier `.env` à la racine (ne jamais commiter) :

```env
# Base de données
DB_URL=                     # URL complète (prod) — ou variables séparées ci-dessous
DB_USER=
DB_HOST=
DB_NAME=
DB_PASSWORD=
DB_PORT=5432

# Application
PORT=3000
NODE_ENV=development
SESSION_SECRET=             # Clé longue et aléatoire (obligatoire en prod)
BASE_URL=https://www.gertrudefestival.be

# Stockage fichiers
DATA_DIR=/data              # Volume persistant Railway — fallback : ./data

# Paiement
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

# Emails
BREVO_API_KEY=
EMAIL_USER=                 # Adresse expéditrice vérifiée dans Brevo

# Sécurité
ADMIN_ALERT_EMAIL=          # Email destinataire des alertes critiques
PANIC_KEY=                  # Clé de déverrouillage du mode panique (WIPE_KEY reste lue si PANIC_KEY est absente)
```

---

## Installation locale

```bash
npm install
node app.js
```

L'application tourne sur `http://localhost:3000`.

---

## Base de données

### Tables principales

| Table | Description |
|---|---|
| `users` | Comptes utilisateurs (roles : user, admin, scanner, tester) |
| `billets` | Types de billets (nom, prix, galerie photo) |
| `billets_emis` | Billets achetés ou offerts (PDF, QR code, statut) |
| `billets_utilisateurs` | Statut d'utilisation par billet/utilisateur |
| `artistes` | Lineup (photo recto/verso, heure de passage) |
| `app_settings` | Paramètres persistants (mode restreint, etc.) |
| `compta_*` | Comptabilité : exercices, comptes, postes, écritures et historique, soldes d'ouverture, banque et rapprochements, membres, caisses, fréquentation, subsides, budgets par édition (versions, simulations, verrouillage), échéances, patrimoine (`compta_biens`), prêts de matériel (`compta_prets`), paramètres |

### Migrations

Les scripts dans `migrations/` documentent l'évolution du schéma. À appliquer manuellement via le query tool Railway ou `psql`.

---

## Fonctionnalités

### Billetterie
- Achat via **Stripe Checkout** (carte bancaire)
- Génération de billets PDF personnalisés avec QR code et fond photo aléatoire selon le type
- Envoi automatique par email après confirmation du webhook Stripe
- Panier multi-billets avec codes promo
- Billets offerts sans paiement (admin)
- CGV accessibles depuis le panier et via `/cgv`

### Comptes utilisateurs
- Inscription avec **vérification email obligatoire** (lien à usage unique, 24h)
- Page d'attente de vérification : renvoi du lien (cooldown 60s) et modification de l'adresse email sans recréer un compte
- Réinitialisation de mot de passe par email sécurisé
- Indicateur de complexité du mot de passe en temps réel (inscription, réinitialisation, compte)
- Protection anti-brute force : verrouillage après **10 tentatives** échouées, déverrouillage automatique après 15 min
- Interface multilingue **FR / EN**

### Scanner
- Interface AJAX — caméra active en continu entre les scans
- Vérification QR code en temps réel
- Retours sonores (succès / déjà utilisé / invalide)
- Accessible aux rôles `admin` et `scanner`

### Panel admin (`/admin`)
- Statistiques : billets vendus, revenus, ventes par jour et par type
- Gestion des types de billets et de la galerie photo associée
- Gestion de la lineup (photos recto/verso, heure de passage)
- Gestion des comptes utilisateurs et des rôles
- Envoi de billets gratuits par email
- Export CSV des acheteurs
- Mode restreint (masque la billetterie publique)

### Signatures (`/admin/signatures`)

Signature de PDF à distance par des personnes sans compte sur le site.

- L'admin dépose un PDF (20 Mo maximum, non protégé), ajoute les signataires et place leurs encarts sur les pages
- Chaque signataire reçoit un lien personnel par email et signe uniquement dans ses encarts, en dessinant, en écrivant son nom ou en important une image
- Le suivi affiche les ouvertures et les signatures, avec relance, copie du lien, annulation et suppression
- Chaque signataire peut avoir des encarts de signature et de date. La date se remplit automatiquement à la signature
- Deux fichiers sont générés : le PDF signé, diffusable, avec les signatures et sans certificat, et une archive privée qui y ajoute le certificat (empreinte SHA-256, dates, IP, navigateur)
- `/verifier` permet à tout lecteur de contrôler un exemplaire : l'empreinte est calculée dans le navigateur, le fichier n'est pas envoyé
- Il s'agit d'une signature électronique simple au sens d'eIDAS, sans sceau cryptographique PAdES

### Export d'une édition (Paramètres > Éditions)

- Classeur Excel par édition : synthèse, enseignements rédigés, ventes, moments d'achat, anticipation, commandes, arrivées, lineup, codes promo, invitations, fidélité, campagnes, comparaison entre éditions et détail des billets
- Heures moyenne, médiane et quartiles d'arrivée, globalement et par groupe
- Version pseudonymisée par défaut, version nominative sur confirmation

### Dépenses (`/admin/depenses`)

- Déclaration d'une dépense avancée : objet, fournisseur, montant, justificatif et IBAN
- Remboursement par la trésorerie, avec bénéficiaire, IBAN, montant et communication à copier
- Historique consultable : date, moyen, référence et personne ayant traité. Export comptable par édition
- Demandes de paiement envoyées par la trésorerie à une ou plusieurs personnes, avec relance et suivi de réception
- IBAN enregistrable sur le compte, modifiable depuis le profil

### Comptabilité (`/admin/comptabilite`)

Comptabilité simplifiée de l'ASBL, réservée aux rôles `admin` et `tresorier`. Comptabilité de caisse : une recette ou une dépense compte dans le résultat à sa date de règlement ; non réglée, elle figure à l'état du patrimoine comme créance ou dette.

- **Exercices** : dates libres, sans chevauchement (24 mois maximum). Données de départ : premier exercice du 20/06/2025 au 30/04/2026, exercice transitoire du 01/05/2026 au 31/08/2027, puis exercices du 1er septembre au 31 août. Clôture par la trésorerie (identité confirmée récemment), réouverture par l'administration uniquement
- **Comptes de trésorerie** : banque, caisse, Stripe, terminal de paiement, cashless. Soldes d'ouverture saisis ou repris de la clôture précédente. Un virement interne n'est ni une recette ni une dépense
- **Plan de postes** : chaque poste est rattaché à une rubrique de l'état des recettes et dépenses (cotisations, dons et legs, subsides, autres recettes, marchandises, rémunérations, biens et services divers, autres dépenses). Un poste utilisé se désactive, il ne se supprime pas
- **Journal** : numéro de pièce continu par exercice (`2026-27/0001`), justificatif (PDF ou image, contenu vérifié), tiers, référence, étiquette (ex. un subside à justifier), édition du festival. Filtres et totaux à l'écran
- **Traçabilité** : rien ne se supprime. Une écriture se modifie tant que son exercice est ouvert (contrôle de version contre les modifications simultanées) ; une annulation exige un motif et laisse la pièce au journal. Chaque version est gardée dans `compta_historique` et l'action dans le journal d'audit
- **Vue d'ensemble** : résultat, trésorerie, à encaisser, à payer ; compte de résultat par poste avec budget et écart ; état des recettes et dépenses par rubrique ; état du patrimoine ; contrôles (dépenses sans justificatif, pièces échues, écart entre trésorerie et résultat)
- **Budget** par édition, en versions (initial, révisé, scénarios) dont une de référence ; le budget d'un exercice est la somme des versions de référence des éditions qui y ont lieu
- **Simulateur** de budget par édition, lié au journal : comptes de l'édition précédente, dettes et trésorerie recalculés à chaque ouverture ; hypothèses (affluence, prix, postes, dettes comptées) enregistrées automatiquement et partagées, sans effet sur le journal. « Exporter vers le budget » crée une version du budget (de référence et verrouillée au choix) avec les hypothèses
- **Tableau de bord** du trésorier, **suivi du budget** (réalisé, reste, alerte à 80 %), **comparaison** de deux versions, **patrimoine** (stocks, matériel, cautions) et **prêts de matériel**, **justificatifs manquants** (photo depuis le téléphone, relance préparée), **assemblée générale** (convocation, procuration, rapport d'activité, comptes et budget en un PDF), **année civile** pour la déclaration IPM
- **Archives** de l'exercice (ZIP : PDF, Excel, CSV, justificatifs renommés par pièce) et **sauvegarde complète** : export ZIP de toute la comptabilité, import sur un autre site (éditions retrouvées par année, copie de sécurité avant remplacement)
- **Par édition** : coût complet d'une édition du festival, quel que soit l'exercice (une édition peut chevaucher une clôture) : recettes et dépenses réglées ou non, comparaison avec une version de son budget et avec l'édition précédente, pièces à régler et export Excel. Le journal se filtre aussi par édition
- **Exports** : journal CSV et classeur Excel des comptes (état des recettes et dépenses, compte de résultat, trésorerie, patrimoine, stocks et matériel, créances et dettes, journal)
- Pièces justificatives stockées dans `DATA_DIR/compta`, hors de tout dossier public ; copies de sécurité faites avant un import dans `DATA_DIR/compta-sauvegardes`

### Messagerie (`/admin/mail`)

- Boîte `@gertrudefestival.be` en IMAP : dossiers, recherche, lu/non lu, suivi, déplacement, corbeille, pièces jointes, brouillons
- Réponse, réponse à tous et transfert, avec plusieurs designs d'email et aperçu
- Variables facultatives : `MAIL_IMAP_HOST`, `MAIL_IMAP_PORT`, `MAIL_IMAP_SECURE`, `MAIL_USER`, `MAIL_PASS`

### Sponsors (`/admin/sponsors`)

- Une fiche par sponsor ou prospect : statut, responsable, prochaine action, coordonnées, montant
- Affichage sur le site depuis la fiche : logo, texte, masquage et retrait. L'ordre des logos a son propre onglet
- Journal daté et signé : emails, appels, rendez-vous, notes et modifications
- Envoi d'email depuis la fiche, avec alerte si une autre personne suit déjà le dossier
- Protection contre les modifications simultanées et notification des échéances au responsable

### Agenda (`/admin/agenda`)

- Création, modification et suppression des réunions : horaires ou journée entière, lieu, lien et description
- Lien d'abonnement iCalendar, sans compte, pour Google Agenda, Apple Calendrier, Outlook et tout agenda compatible
- « Remplacer le lien » coupe les abonnements existants

### Security Center (`/admin/security`)
- **Vue d'ensemble** : menaces actives, IPs bannies, visiteurs en ligne, erreurs 24h
- **Carte du site** : visualisation des visiteurs par page avec indicateurs d'erreur
- **Détection de menaces** : scan de vulnérabilités, injections SQL/XSS, flood 404, DDoS
- **Gestion des bans** : bannissement manuel ou automatique, durée configurable, débannissement
- **Erreurs système** : journal 24h avec résolution persistante — les erreurs résolues restent visibles mais sont exclues des compteurs et de la carte du site
- **Flux en direct** : flux temps réel des événements de sécurité (SSE)
- **Visiteurs en ligne** : IP, géolocalisation, compte, pages récentes
- **IP de confiance** : IPs de confiance exemptées de détection
- **Trafic** : graphiques 24h et 7 jours
- **Journal d'audit** : historique des actions admin sensibles
- **Mode panique** : verrouillage d'urgence du panel, du scanner, des liens de signature et du flux d'agenda ; déverrouillage sur `/panic` avec `PANIC_KEY`

### Galerie
- Photos de l'édition 2025 — grille masonry 4 colonnes
- Lightbox plein écran avec navigation clavier
- Pagination 60 photos par page

---

## Rôles utilisateurs

| Rôle | Accès |
|---|---|
| `user` | Achat de billets, téléchargement, compte |
| `admin` | Tout — panel admin, security center, scanner |
| `scanner` | Interface de scan QR uniquement |
| `tester` | Accès en mode restreint |

---

## Déploiement (Railway)

1. Connecter le dépôt GitHub au service Railway
2. Créer un service **PostgreSQL** et récupérer `DATABASE_URL`
3. Créer un **Volume** monté sur `/data` et définir `DATA_DIR=/data`
4. Configurer toutes les variables d'environnement
5. Configurer le webhook Stripe vers `https://gertrudefestival.be/webhook/stripe`
