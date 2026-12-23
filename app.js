const express = require('express');
const createError = require('http-errors');
const path = require('path');
const { execSync } = require('child_process');
const logger = require('morgan');
const hbs = require('hbs');
const { Pool } = require('pg');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const compression = require('compression');
require('dotenv').config();

// Identifiant de build pour le cache busting des assets.
// Arbre git propre → SHA stable (cache navigateur efficace en prod).
// Modifs non commitées → suffixe unique par démarrage, sinon le navigateur
// garde les anciens CSS/JS pendant le développement.
const BUILD_ID = (() => {
  try {
    const sha = execSync('git rev-parse --short HEAD', { stdio: ['pipe','pipe','pipe'] }).toString().trim();
    const dirty = execSync('git status --porcelain', { stdio: ['pipe','pipe','pipe'] }).toString().trim();
    return dirty ? sha + '-' + Date.now().toString(36) : sha;
  } catch { return Date.now().toString(36); }
})();

const db = process.env.DB_URL
  ? new Pool({
      connectionString: process.env.DB_URL,
      ssl: { rejectUnauthorized: false }
    })
  : new Pool({
      user: process.env.DB_USER,
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      password: process.env.DB_PASSWORD,
      port: process.env.DB_PORT,
    });

db.connect()
  .then(client => {
    console.log('✅ Connecté à PostgreSQL');
    client.release();
  })
  .catch(err => console.error('❌ Erreur de connexion PostgreSQL', err));

// Absorbe les erreurs sur les connexions idle coupées par Railway (ECONNRESET/SSL EOF).
// Le handler pool-level couvre les erreurs émises par le pool lui-même.
db.on('error', (err) => {
  console.error('⚠️  Pool pg error (connexion idle coupée):', err.message);
});

// Attache un handler d'erreur sur chaque client dès sa création dans le pool.
// Sans cela, une erreur ECONNRESET sur un client idle émet un événement 'error'
// sans listener, ce qui fait crasher Node.js avec "unhandled 'error' event".
db.on('connect', (client) => {
  client.on('error', (err) => {
    console.error('⚠️  pg client error (connexion réinitialisée):', err.message);
  });
});

module.exports = db;

// Express 4 n'attend pas les handlers async : un rejet y devenait une promesse non gérée,
// ce qui arrête Node. Tout rejet est renvoyé au gestionnaire d'erreurs, pour chaque route.
const Layer = require('express/lib/router/layer');
Layer.prototype.handle_request = function handleRequest(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next();
  try {
    const result = fn(req, res, next);
    if (result && typeof result.catch === 'function') {
      result.catch(err => next(err || new Error('Rejet sans motif')));
    }
  } catch (err) {
    next(err);
  }
};


hbs.registerPartials(path.join(__dirname, 'views/partials'));

// Embedding JSON in <script> tags safely — prevents </script> injection
hbs.registerHelper('safeJson', (val) => {
  return JSON.stringify(val)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
});

hbs.registerHelper('exists', function (variable, options) {
  return typeof variable !== 'undefined' ? options.fn(this) : options.inverse(this);
});

hbs.registerHelper('eq', function (a, b) {
  return a === b;
});

hbs.registerHelper('includes', function (haystack, needle) {
  return haystack.includes(needle);
});

// Texte des locales où une adresse email doit rester cliquable (mentions légales)
hbs.registerHelper('linkEmails', function (value) {
  const escaped = hbs.handlebars.escapeExpression(value == null ? '' : value);
  return new hbs.handlebars.SafeString(escaped.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<a href="mailto:$&">$&</a>'));
});

hbs.registerHelper('gt', function (a, b) {
  return a > b;
});

const rateLimit  = require('express-rate-limit');

const indexRouter = require("./routes/index.js");
const billetsRouter = require('./routes/billets.js');
const authRouter = require('./routes/auth.js');
const lineUpRouter = require('./routes/lineUp.js');
const infoRouter = require('./routes/info.js');
const webhookRouter = require('./routes/webhook.js');
const checkRouter = require('./routes/check.js');
const adminRouter = require('./routes/admin.js');
const scannerRouter = require('./routes/scanner.js');
const cartRouter    = require('./routes/cart.js');
const langRouter    = require('./routes/lang.js');
const galerieRouter = require('./routes/galerie.js');
const promoRouter    = require('./routes/promo.js');
const sponsorsRouter = require('./routes/sponsors.js');
const adminSignaturesRouter = require('./routes/adminSignatures.js');
const adminGestionRouter = require('./routes/adminGestion.js');
const panelContext = require('./middlewares/panelContext');
const signerRouter   = require('./routes/signer.js');
const verifierRouter = require('./routes/verifier.js');
const adminAgendaRouter = require('./routes/adminAgenda.js');
const adminMailRouter = require('./routes/adminMail.js');
const adminDepensesRouter = require('./routes/adminDepenses.js');
const adminPaiementsRouter = require('./routes/adminPaiements.js');
const adminComptaRouter = require('./routes/adminCompta.js');
const adminComptaGestionRouter = require('./routes/adminComptaGestion.js');
const adminSponsorSuiviRouter = require('./routes/adminSponsorSuivi.js');
const adminLineupRouter = require('./routes/adminLineup.js');
const adminBilletsGratuitsRouter = require('./routes/adminBilletsGratuits.js');
const agendaFeedRouter = require('./routes/agendaFeed.js');
const adminVotesRouter = require('./routes/adminVotes.js');
const voteRouter     = require('./routes/vote.js');
const i18n          = require('./middlewares/i18n.js');
const devMode       = require('./middlewares/devMode.js');
const appSettings   = require('./config/settings.js');
const activeUsers    = require('./utils/activeUsers');
const threatDetector = require('./utils/threatDetector');
const banList        = require('./utils/banList');
const panicMode      = require('./utils/panicMode');
const panicRouter    = require('./routes/panic');
const associationRouter = require('./routes/association');
const errorLog       = require('./utils/errorLog');
const visitLog       = require('./utils/visitLog');
const sessionRoles   = require('./utils/sessionRoles');
const seo            = require('./utils/seo');
const sitemapRouter  = require('./routes/sitemap.js');

const app = express();
const port = process.env.PORT || 3000;

// Sécurité HTTP headers (X-Frame-Options, HSTS, nosniff, etc.)
app.use(helmet({ contentSecurityPolicy: false }));

app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'hbs');

// Seuls les envois de formulaire qui échouent comptent : afficher la page ou se connecter
// du premier coup ne consomme rien, même à plusieurs derrière la même adresse IP.
const postOnly = { skip: req => req.method !== 'POST' };

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  ...postOnly,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).render('error.hbs', {
      errorCode:    '429',
      errorTitle:   'Trop de tentatives',
      errorMessage: 'Tu as effectué trop de tentatives de connexion. Patiente quelques minutes avant de réessayer.',
    });
  }
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  ...postOnly,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).render('error.hbs', {
    errorCode: '429', errorTitle: 'Trop de tentatives',
    errorMessage: 'Trop de créations de compte depuis cette connexion. Réessaie dans une heure.',
  })
});

const forgotLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  ...postOnly,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).render('error.hbs', {
    errorCode: '429', errorTitle: 'Trop de tentatives',
    errorMessage: 'Trop de demandes de réinitialisation. Réessaie dans une heure.',
  })
});

const promoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ valid: false, message: 'Trop de tentatives.' })
});

// Plusieurs scanners partagent souvent la même IP à l'entrée du festival
const checkLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ result: 'Trop de requêtes.', resultClass: 'error' })
});

// Salle d'assemblée générale derrière une seule IP : plafond large, sans bannissement
// automatique (exemptée de threatDetector), chaque lien ayant en plus sa propre limite.
const voteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Trop de requêtes.' })
});

const jsonBody = express.json();

// La clé de déverrouillage ne se devine pas par essais successifs
const panicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).render('panic.hbs', { hideNav: true, error: 'Trop de tentatives. Réessayer dans quelques minutes.' })
});

// Les liens personnels (réinitialisation, vérification, signature, vote, agenda, invitation)
// portent un jeton dans l'URL : il n'a rien à faire dans les journaux.
logger.token('url', req => (req.originalUrl || req.url)
  .replace(/\/(auth\/(?:reset|verify|email-change)|signer(?:\/copie)?|vote|agenda|auth\/desabonnement\/\d+)\/[A-Za-z0-9]{16,}/g, '/$1/[jeton]')
  .replace(/([?&](?:invite|session_id|token)=)[^&]+/g, '$1[jeton]'));
app.use(logger('dev'));
app.use(express.urlencoded({ extended: false }));
app.use((req, res, next) => {
  if (req.path.startsWith('/webhook')) return next();
  // Modèles de billets : parsé au niveau route avec une limite étendue (images en dataURL)
  if (req.path.startsWith('/admin/ticket-templates')) return next();
  // Signature à distance : parsé au niveau route (image de signature en dataURL)
  if (req.path.startsWith('/signer')) return next();
  jsonBody(req, res, next);
});
app.use(compression());
const oneYear = 365 * 24 * 60 * 60 * 1000;
// Les emails affichent le logo depuis d'autres domaines : sans cela, helmet le bloque dans les webmails.
app.use('/images', (req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});
// Version web et images de l'email du Parlement Jeunesse : hébergées pour lui, affichées depuis les webmails, et corrigeables sans attendre un cache.
app.use('/pj30', (req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}, express.static(path.join(__dirname, 'public/pj30'), {
  maxAge: '1h',
  setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
}));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: oneYear }));
app.use('/html5-qrcode', express.static(__dirname + '/node_modules/html5-qrcode', { maxAge: oneYear }));
// Visionneuse PDF de la signature à distance : seuls les fichiers utiles au navigateur
for (const sub of ['legacy/build', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  app.use(`/pdfjs/${sub}`, express.static(path.join(__dirname, 'node_modules/pdfjs-dist', sub), { maxAge: oneYear }));
}
// Bibliothèques du panel (graphiques, export Word du papier à en-tête) : servies localement, sans CDN
for (const [route, dir] of [['chartjs', 'chart.js/dist'], ['docx', 'docx/build'], ['file-saver', 'file-saver/dist']]) {
  app.use(`/vendor/${route}`, express.static(path.join(__dirname, 'node_modules', dir), { maxAge: oneYear }));
}
// Seuls les sous-dossiers publics de DATA_DIR sont servis — jamais sa racine,
// qui contient les journaux internes (error_log, audit_log, visit_log).
const filesDir = process.env.DATA_DIR || path.join(__dirname, 'data');
for (const sub of ['tickets', 'sponsors', 'artistes', 'galerie']) {
  app.use(`/files/${sub}`, express.static(path.join(filesDir, sub), { maxAge: oneYear }));
}


app.set('trust proxy', 1);

// Redirection HTTP → HTTPS en production (#22)
if (process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT) {
  app.use((req, res, next) => {
    if (req.protocol !== 'https') {
      return res.redirect(301, 'https://' + req.get('host') + req.originalUrl);
    }
    next();
  });
}

// Redirection non-www → www
// /webhook est exempté : Stripe ne suit pas les 301 sur les webhooks (il les
// traite comme un échec et retente la même URL). On laisse donc passer l'appel
// quel que soit l'hôte configuré côté Stripe.
app.use((req, res, next) => {
  if (req.path.startsWith('/webhook')) return next();
  if (req.hostname === 'gertrudefestival.be') {
    return res.redirect(301, 'https://www.gertrudefestival.be' + req.originalUrl);
  }
  next();
});

// Titre, canonique, hreflang et noindex de chaque page rendue, y compris les pages d'erreur
app.use(seo.renderLocals);

// Blocage IPs bannies
app.use((req, res, next) => {
  const ip = req.ip || req.socket?.remoteAddress || '';
  if (banList.isBanned(ip)) {
    return res.status(403).render('error.hbs', {
      errorCode: '403',
      errorTitle: 'Accès bloqué',
      errorMessage: 'Votre adresse IP a été temporairement bloquée.'
    });
  }
  next();
});

const isProduction = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT;

if (!process.env.SESSION_SECRET) {
  if (isProduction) {
    throw new Error('SESSION_SECRET must be set in production');
  }
  console.warn('⚠️  SESSION_SECRET non défini — utilisation d\'un secret temporaire (dev only)');
}

app.use(session({
  // En base : les sessions survivent au redémarrage et ne s'accumulent plus en mémoire
  store: new PgSession({ pool: db, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'dev_only_secret_change_me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    // lax : la session suit un lien ouvert depuis un email, et reste absente de tout
    // envoi de formulaire venu d'un autre site
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24
  },
  // La durée repart à chaque visite : on n'est plus déconnecté en plein travail
  rolling: true
}));

// Rôle relu en base : une rétrogradation ou une suppression de compte prend effet tout de suite
app.use(async (req, res, next) => {
  if (!req.session.userId) return next();
  try {
    const role = await sessionRoles.roleOf(req.session.userId);
    if (role === null) return req.session.regenerate(() => next());
    if (role !== req.session.role) req.session.role = role;
  } catch (err) {
    console.error('⚠️  Relecture du rôle impossible :', err.message);
  }
  next();
});

// Version anglaise des pages publiques sous /en : avant i18n et le mode restreint,
// qui voient le chemin sans préfixe
app.use(seo.languageRouting);
app.use(i18n);
// Sponsors du pied de page, écrits dans le HTML (lisibles par les moteurs de recherche)
app.use(async (req, res, next) => {
  if (req.method === 'GET') res.locals.footerSponsors = await require('./utils/publicSponsors').list();
  next();
});
app.use(devMode);
app.use((req, res, next) => {
  const ip = req.ip || req.socket?.remoteAddress;
  if (ip) {
    const user = req.session?.userId
      ? { id: req.session.userId, username: req.session.username, role: req.session.role }
      : null;
    const isAsset = /^\/(stylesheets|images|fonts|javascripts|files|html5-qrcode)/.test(req.path);
    const pagePath = (!isAsset && req.method === 'GET') ? req.path : null;
    activeUsers.touch(ip, user, pagePath);
    if (pagePath) visitLog.record(ip);
    // L'équipe connectée n'est pas soumise au bannissement automatique : le jour J, plusieurs
    // scanners partagent la même IP, et un faux positif bloquerait l'entrée du festival.
    // Même raison pour une salle d'assemblée générale : les membres votent depuis le même Wi-Fi.
    // Les liens de vote ont leur propre limite, par lien (routes/vote.js).
    const votingRoom = /^\/vote\/[a-f0-9]{64}(\/|$)/.test(req.path);
    if (!votingRoom && !['admin', 'scanner', 'tresorier'].includes(req.session?.role)) {
      threatDetector.inspect(ip, req);
      res.on('finish', () => {
        if (res.statusCode === 404) threatDetector.check404(ip, req.path);
      });
    }
  }
  next();
});

app.use((req, res, next) => {
  if (req.session.userId) {
    // Nom affiché partout : « Prénom Nom » si connu, sinon le pseudo
    const displayName = req.session.fullName || req.session.username;
    const user = {
      id: req.session.userId,
      username: req.session.username,
      fullName: req.session.fullName || null,
      displayName,
      email: req.session.email,
      role: req.session.role,
      is_admin: req.session.role === 'admin',
      is_scanner: req.session.role === 'scanner',
      is_treasurer: req.session.role === 'tresorier',
      // Photo de profil (Google) si disponible, sinon initiale pour l'avatar
      avatar: req.session.avatar || null,
      initiale: String(displayName || '?').charAt(0).toUpperCase()
    };
    req.user = user;
    res.locals.user = user;
  } else {
    req.user = null;
    res.locals.user = null;
  }
  res.locals.buildId = BUILD_ID;
  // Les pages HTML ne sont jamais mises en cache navigateur
  if (!req.path.match(/\.(js|css|png|jpg|webp|svg|woff|ttf|ico)$/)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  next();
});


app.use('/sitemap.xml', sitemapRouter);
app.use('/', indexRouter);
app.use('/billets', billetsRouter);
app.use('/auth/login', loginLimiter);
app.use('/auth/2fa', loginLimiter);
app.use('/auth/confirm', loginLimiter);
app.use('/auth/register', registerLimiter);
app.use('/auth/forgot', forgotLimiter);
app.use('/auth/resend-verification', forgotLimiter);
app.use('/auth/change-pending-email', forgotLimiter);
app.use('/auth', authRouter);
app.use('/lineUp', lineUpRouter);
app.use('/info', infoRouter);
app.use('/webhook', webhookRouter);
app.use((req, res, next) => {
  if (!panicMode.isActive()) return next();
  // Le routage Express ignore la casse : /ADMIN atteint les mêmes routes que /admin
  const lockPath = req.path.toLowerCase();
  if (lockPath.startsWith('/panic')) return next();
  if (lockPath.startsWith('/admin') || lockPath.startsWith('/scanner') || lockPath.startsWith('/check')) {
    return res.status(423).render('panic.hbs', { hideNav: true, error: null });
  }
  if (lockPath.startsWith('/agenda/')) return res.sendStatus(423);
  // Documents confidentiels et votes : les liens de signature et de vote sont suspendus aussi,
  // sans montrer aux personnes externes l'écran de déverrouillage réservé à l'équipe.
  if (lockPath.startsWith('/signer') || lockPath.startsWith('/vote/')) {
    return res.status(423).render('error.hbs', {
      errorCode: '423',
      errorTitle: 'Temporairement indisponible',
      errorMessage: 'Cette page n\'est pas accessible pour le moment. Réessayer un peu plus tard.',
    });
  }
  next();
});
app.use('/panic/unlock', panicLimiter);
app.use('/panic', panicRouter);
app.use('/check', checkLimiter, checkRouter);
app.use('/admin', panelContext);
app.use('/admin/signatures', adminSignaturesRouter);
app.use('/admin/agenda', adminAgendaRouter);
app.use('/admin/votes', adminVotesRouter);
app.use('/admin/mail', adminMailRouter);
app.use('/admin/depenses/paiements', adminPaiementsRouter);
app.use('/admin/depenses', adminDepensesRouter);
app.use('/admin/comptabilite', adminComptaRouter);
app.use('/admin/comptabilite', adminComptaGestionRouter);
app.use('/admin/sponsors', adminSponsorSuiviRouter);
app.use('/admin/lineup', adminLineupRouter);
app.use('/admin', adminBilletsGratuitsRouter);
app.use('/admin', adminGestionRouter);
app.use('/admin', adminRouter);
app.use('/signer', signerRouter);
app.use('/verifier', verifierRouter);
app.use('/vote', voteLimiter, voteRouter);
app.use('/agenda', agendaFeedRouter);
app.use('/scanner', scannerRouter);
app.use('/cart',    cartRouter);
app.use('/lang',    langRouter);
app.use('/galerie', galerieRouter);
app.use('/promo/validate', promoLimiter);
app.use('/promo',     promoRouter);
app.use('/sponsors', sponsorsRouter);
app.use('/association', associationRouter);

app.use((_req, _res, next) => next(createError(404)));

app.use((error, req, res, _next) => {
  // Réponse déjà partie : Express ferme la connexion, il n'y a plus de page à rendre
  if (res.headersSent) return _next(error);
  const status = error.status || 500;
  if (status === 500) {
    console.error('❌ Erreur non gérée :', error);
    errorLog.record('internal', error.message || 'Erreur interne', req.path || null);
  }
  const configs = {
    404: { errorCode: '404', errorTitle: 'Page introuvable',  errorMessage: 'La page que tu cherches n\'existe pas ou a été déplacée.' },
    403: { errorCode: '403', errorTitle: 'Accès refusé',      errorMessage: 'Tu n\'as pas les droits pour accéder à cette page.' },
    500: { errorCode: '500', errorTitle: 'Erreur serveur',    errorMessage: 'Une erreur inattendue est survenue. Réessaie dans quelques instants.' },
  };
  const cfg = configs[status] || { errorCode: String(status), errorTitle: 'Erreur', errorMessage: 'Une erreur est survenue.' };
  res.status(status).render('error.hbs', cfg);
});

app.listen(port, async () => {
  await appSettings.init();
  // Auto-migrations
  for (const f of ['009_sponsors.sql', '010_billets_emis_price_paid.sql', '011_email_verified.sql', '012_sponsors_website.sql', '013_billets_emis_generated_by.sql', '014_billets_type.sql', '015_billets_emis_entity_links.sql', '016_billets_type_autre.sql', '017_ticket_templates.sql', '018_billets_stock.sql', '019_billets_emis_email.sql', '020_users_google_oauth.sql', '021_users_avatar.sql', '022_email_tokens.sql', '023_signatures.sql', '024_signature_import.sql', '025_signature_public_version.sql', '026_signature_download_token.sql', '027_panel_editions_finances.sql', '028_agenda.sql', '029_sponsor_suivi.sql', '030_depenses.sql', '031_iban_compte_demandes_paiement.sql', '032_mail_prefs.sql', '033_mail_gestion.sql', '034_campagnes_contenu.sql', '035_campagnes_approbation.sql', '036_mail_comptes.sql', '037_connexion.sql', '038_demandes_paiement_iban_autre.sql', '039_sponsor_editions.sql', '040_index_performance.sql', '041_mail_epingles.sql', '042_mail_epingles_personnelles.sql', '043_mail_differes.sql', '044_votes.sql', '045_vote_points.sql', '046_vote_bulletins.sql', '047_comptabilite.sql', '048_compta_editions.sql', '049_compta_hors_journal.sql', '050_compta_gestion.sql', '051_compta_budget_par_personne.sql', '052_compta_postes_festival.sql', '053_compta_presences.sql', '054_compta_biens.sql', '055_compta_budget_simulation.sql', '056_compta_prets.sql']) {
    try {
      const fs   = require('fs');
      const path = require('path');
      const sql  = fs.readFileSync(path.join(__dirname, 'migrations', f), 'utf8');
      await db.query(sql);
      console.log(`✅ Migration ${f} OK`);
    } catch(e) {
      console.warn(`⚠️  Migration ${f}:`, e.message);
      errorLog.record('db', `Migration ${f} non appliquée — ${e.message}`, null);
    }
  }
  await require('./utils/editions').refresh().catch(e => console.warn('⚠️  Éditions :', e.message));
  // Envois différés de la messagerie (relecture, programmation) : boucle d'envoi
  require('./utils/mailDiffere').start().catch(e => console.warn('⚠️  Envois différés :', e.message));
  // Checks de santé des systèmes : au démarrage puis toutes les 12 h
  require('./utils/systemHealth').start();
  console.log('App listening on : http://localhost:' + port);
});

// Dernier filet : une promesse rejetée hors requête (tâche de fond) est journalisée sans arrêter le site
process.on('unhandledRejection', (reason) => {
  const message = reason && reason.message ? reason.message : String(reason);
  console.error('❌ Promesse rejetée non gérée :', reason);
  errorLog.record('internal', `Promesse rejetée non gérée — ${message}`, null);
});
