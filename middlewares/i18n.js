const fr = require('../locales/fr.json');
const en = require('../locales/en.json');

const locales = { fr, en };

function i18n(req, res, next) {
    // Priorité : query param > session > défaut FR (les pages publiques sont déjà passées par seo.languageRouting)
    if (req.query.lang && locales[req.query.lang]) {
        req.session.lang = req.query.lang;
    }
    const lang = (req.session.lang && locales[req.session.lang]) ? req.session.lang : 'fr';
    res.locals.lang = lang;
    res.locals.tr   = locales[lang];
    // Préfixe des liens vers les pages publiques : la version anglaise vit sous /en
    res.locals.langPrefix = lang === 'en' ? '/en' : '';
    next();
}

module.exports = i18n;
