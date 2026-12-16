// Référencement : URL par langue (anglais sous /en), balises de la page et données structurées.
// Titres et descriptions viennent de la section « seo » des locales ; nom, lieu et date de
// l'édition courante y sont injectés, la date seulement tant qu'elle n'est pas passée.
const locales = { fr: require('../locales/fr.json'), en: require('../locales/en.json') };
const editions = require('./editions');

const SITE = 'https://www.gertrudefestival.be';
const BRAND = 'Gertrude Festival';
const DEFAULT_LIEU = 'Rhode-Saint-Genèse';
const STARTED_AT = new Date().toISOString().slice(0, 10);

// Pages publiques, disponibles en français (sans préfixe) et en anglais (/en).
// `noindex` : page utile mais hors des résultats de recherche (texte juridique).
const PAGES = [
  { path: '/', key: 'home' },
  { path: '/billets', key: 'tickets', crumb: 'tickets' },
  { path: '/lineUp', key: 'lineup', crumb: 'lineup' },
  { path: '/galerie', key: 'gallery', crumb: 'gallery' },
  { path: '/info', key: 'info', crumb: 'info' },
  { path: '/association', key: 'association', crumb: 'association', sitemap: false },
  { path: '/cgv', key: 'cgv', noindex: true },
];
const PAGE_BY_PATH = new Map(PAGES.map(p => [p.path.toLowerCase(), p]));

const NOINDEX_PREFIXES = ['/verifier', '/auth', '/cart', '/admin', '/scanner', '/check', '/signer', '/vote', '/panic', '/billets/merci', '/lang', '/agenda'];
const ERROR_VIEWS = ['error', 'maintenance', 'panic'];
// Pages du panel et du scanner : titre « Page | Panel Gertrude Festival », toujours en noindex
const PANEL_PREFIXES = ['/admin', '/check', '/scanner'];
const PANEL_BRAND = 'Panel ' + BRAND;

// Le routage d'Express ignore la casse et la barre finale : on fait de même
function findPage(pathname) {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PAGE_BY_PATH.get((trimmed || '/').toLowerCase()) || null;
}

function splitLang(pathname) {
  if (pathname === '/en' || pathname.startsWith('/en/')) return { prefixed: true, rest: pathname.slice(3) || '/' };
  return { prefixed: false, rest: pathname };
}

const localized = (path, lang) => (lang === 'en' ? (path === '/' ? '/en' : '/en' + path) : path);

function withoutLang(search) {
  const params = new URLSearchParams(search);
  params.delete('lang');
  const qs = params.toString();
  return qs ? '?' + qs : '';
}

function splitUrl(url) {
  const i = url.indexOf('?');
  return i < 0 ? { pathname: url, search: '' } : { pathname: url.slice(0, i), search: url.slice(i + 1) };
}

const todayBrussels = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date());

// date_event est une colonne DATE : pg la rend en Date à minuit local, parfois en texte
function isoDate(value) {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const d = new Date(value);
  if (isNaN(d)) return null;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function editionFacts(lang) {
  const edition = editions.current();
  const iso = isoDate(edition.date_event);
  const upcoming = !!iso && iso >= todayBrussels();
  const [y, m, d] = iso ? iso.split('-').map(Number) : [];
  const date = upcoming
    ? new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(lang === 'en' ? 'en-GB' : 'fr-BE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    : null;
  return { edition, iso, upcoming, date, lieu: edition.lieu || DEFAULT_LIEU };
}

const fill = (text, vars) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));

function text(lang, key, facts) {
  const s = locales[lang].seo;
  const chosen = facts.upcoming && s[key + '_date'] ? s[key + '_date'] : s[key];
  return fill(chosen, { lieu: facts.lieu, date: facts.date });
}

// JSON-LD dans <script> : les noms d'artistes viennent de la base, < ne doit pas fermer la balise
function jsonLdScript(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return `<script type="application/ld+json">${json}</script>`;
}

// Déclaré sur l'accueil seulement, à son URL canonique : Google en tire le nom du site
// affiché au-dessus des résultats, à la place du domaine.
function websiteSchema(lang, facts) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: BRAND,
    alternateName: ['Gertrude', 'gertrudefestival.be'],
    url: SITE + '/',
    inLanguage: lang,
    description: text(lang, 'site_desc', facts),
    publisher: { ...organizationSchema(), '@context': undefined },
  };
}

// L'ASBL, son numéro d'entreprise (BCE) et son siège, tels qu'enregistrés à la BCE
const COMPANY_NUMBER = '1024.526.866';

function organizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'NGO',
    name: 'Gertrude Festival ASBL',
    legalName: 'Gertrude Festival ASBL',
    url: SITE,
    email: 'info@gertrudefestival.be',
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Avenue des Hospitaliers de St Jean 13',
      postalCode: '1410',
      addressLocality: 'Waterloo',
      addressCountry: 'BE',
    },
    logo: { '@type': 'ImageObject', url: SITE + '/images/logoheader3.png' },
    taxID: 'BE' + COMPANY_NUMBER.replace(/\./g, ''),
    identifier: { '@type': 'PropertyValue', propertyID: 'BCE/KBO', value: COMPANY_NUMBER },
    sameAs: [
      'https://www.instagram.com/gertrudefestival/',
      'https://www.facebook.com/profile.php?id=61574763195554',
      'https://www.linkedin.com/company/gertrude-festival/',
      'https://kbopub.economie.fgov.be/kbopub/toonondernemingps.html?ondernemingsnummer=' + COMPANY_NUMBER.replace(/\./g, ''),
    ],
  };
}

function breadcrumbSchema(lang, page) {
  const tr = locales[lang];
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: tr.seo.breadcrumb_home, item: SITE + localized('/', lang) },
      { '@type': 'ListItem', position: 2, name: tr.nav[page.crumb], item: SITE + localized(page.path, lang) },
    ],
  };
}

function langSwitch(next) {
  const q = next && next !== '/' ? '?next=' + encodeURIComponent(next) : '';
  return { fr: '/lang/fr' + q, en: '/lang/en' + q };
}

// Calculé au moment du rendu : le statut HTTP et les options de la vue sont alors connus
function pageMeta(req, res, view, opts) {
  const lang = res.locals.lang === 'en' ? 'en' : 'fr';
  const facts = editionFacts(lang);
  const { pathname, search } = splitUrl(req.originalUrl || req.url);
  const { rest } = splitLang(pathname);
  const viewName = String(view || '').replace(/\.hbs$/, '');
  const isError = res.statusCode >= 400 || ERROR_VIEWS.includes(viewName);
  const page = isError ? null : findPage(rest);
  const noindex = isError || !!opts.noIndex || !!(page && page.noindex)
    || NOINDEX_PREFIXES.some(p => rest === p || rest.startsWith(p + '/'));

  const isPanel = !page && !isError && PANEL_PREFIXES.some(p => rest.toLowerCase() === p || rest.toLowerCase().startsWith(p + '/'));

  let title = BRAND;
  if (isPanel) title = opts.pageTitle ? `${opts.pageTitle} | ${PANEL_BRAND}` : PANEL_BRAND;
  else if (page) title = text(lang, page.key + '_title', facts);
  else if (opts.pageTitle) title = `${opts.pageTitle} | ${BRAND}`;
  else if (opts.errorTitle) title = `${opts.errorTitle} | ${BRAND}`;

  const description = page ? text(lang, page.key + '_desc', facts) : (opts.pageDesc || text(lang, 'home_desc', facts));
  const canonical = noindex ? null : SITE + (page ? localized(page.path, lang) : pathname);
  const alternates = page && !noindex ? [
    { hreflang: 'fr', href: SITE + page.path },
    { hreflang: 'en', href: SITE + localized(page.path, 'en') },
    { hreflang: 'x-default', href: SITE + page.path },
  ] : null;

  const schemas = page && page.path === '/' ? [websiteSchema(lang, facts)] : [];
  // /info porte déjà son fil d'Ariane dans la vue
  if (page && page.crumb && !noindex) schemas.push(breadcrumbSchema(lang, page));

  return {
    title,
    description,
    canonical,
    alternates,
    noindex,
    ogLocale: lang === 'en' ? 'en_GB' : 'fr_BE',
    ogLocaleAlt: alternates ? (lang === 'en' ? 'fr_BE' : 'en_GB') : null,
    imageAlt: text(lang, 'image_alt', facts),
    home: localized('/', lang),
    langSwitch: langSwitch(page ? page.path : rest + withoutLang(search)),
    jsonLd: schemas.map(jsonLdScript).join(''),
  };
}

// À placer tôt : les pages rendues avant i18n (IP bannie) reçoivent aussi leurs balises
function renderLocals(req, res, next) {
  const render = res.render;
  res.render = function (view, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    options = options || {};
    try {
      res.locals.seo = pageMeta(req, res, view, options);
    } catch (err) {
      console.error('⚠️  Balises SEO :', err.message);
    }
    return render.call(this, view, options, callback);
  };
  next();
}

// À placer après la session et avant i18n et le mode restreint, qui voient ainsi le chemin
// sans préfixe et appliquent les mêmes règles qu'en français.
function languageRouting(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const { pathname, search } = splitUrl(req.url);
  const { prefixed, rest } = splitLang(pathname);
  const page = findPage(rest);
  // /en/admin, /en/auth… ne correspondent à aucune route : 404 naturel
  if (!page) return next();

  const wanted = new URLSearchParams(search).get('lang');
  if (wanted === 'fr' || wanted === 'en') {
    req.session.lang = wanted;
    return res.redirect(302, localized(page.path, wanted) + withoutLang(search));
  }
  if (prefixed) {
    if (req.session.lang !== 'en') req.session.lang = 'en';
    req.url = rest + (search ? '?' + search : '');
    return next();
  }
  // L'URL reflète toujours la langue affichée
  if (req.session.lang === 'en') return res.redirect(302, localized(page.path, 'en') + (search ? '?' + search : ''));
  next();
}

// Retour du sélecteur de langue : chemin local validé, jamais une URL fournie telle quelle
function safeLocalPath(candidate) {
  if (typeof candidate !== 'string' || !candidate.startsWith('/') || /^\/[\/\\]|[\\\u0000-\u001f]/.test(candidate)) return null;
  try {
    const url = new URL(candidate, SITE);
    return url.origin === SITE ? { pathname: url.pathname, search: url.search.slice(1) } : null;
  } catch {
    return null;
  }
}

function switchTarget(req, lang) {
  let target = safeLocalPath(req.query.next);
  if (!target && req.headers.referer) {
    try {
      const ref = new URL(req.headers.referer);
      if (ref.host === req.get('host')) target = safeLocalPath(ref.pathname + ref.search);
    } catch { /* Referer illisible : retour à l'accueil */ }
  }
  if (!target) return localized('/', lang);
  const { rest } = splitLang(target.pathname);
  const page = findPage(rest);
  const qs = withoutLang(target.search);
  return page ? localized(page.path, lang) + qs : rest + qs;
}

module.exports = {
  SITE, PAGES, STARTED_AT, localized, findPage, editionFacts, text, jsonLdScript, organizationSchema,
  renderLocals, languageRouting, switchTarget,
};
