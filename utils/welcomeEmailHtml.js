const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');

// Email de bienvenue envoyé à la création d'un compte (email déjà vérifié,
// typiquement via Google — pas besoin de lien de confirmation).
// { username, fullName, accountUrl, ticketsUrl, avatarUrl }
function welcomeEmailHtml({ username, fullName, accountUrl, ticketsUrl, avatarUrl }) {
  const prenom = (fullName || username || '').split(' ')[0] || username;

  const avatarBlock = avatarUrl
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;"><tr><td align="center">
         <img src="${esc(avatarUrl)}" alt="" width="72" height="72" style="width:72px;height:72px;border-radius:50%;display:block;border:3px solid #FFDE00;">
       </td></tr></table>`
    : '';

  const bodyHtml =
    avatarBlock
    + paragraph(`Ton compte est créé et déjà actif — aucune confirmation d'email nécessaire, tu peux profiter du festival dès maintenant. 🎉`)
    + button(ticketsUrl, 'Découvrir la billetterie →')
    + infoBox(`Tu t'es inscrit·e avec <strong>Google</strong> : pour te reconnecter, utilise simplement le bouton « Se connecter avec Google ». Ton compte n'a pas de mot de passe à retenir.`)
    + paragraph(`Tu peux gérer ton compte à tout moment depuis <a href="${esc(accountUrl)}" style="color:#000026;">ton espace personnel</a>.`);

  return emailLayout({
    title: 'Bienvenue sur Gertrude Festival 🎉',
    badge: 'BIENVENUE',
    badgeIcon: '🎉',
    greeting: `Bonjour ${esc(prenom)},`,
    bodyHtml
  });
}

module.exports = welcomeEmailHtml;
