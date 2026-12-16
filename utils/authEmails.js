// Emails de sécurité du compte : ils préviennent le titulaire d'un changement qu'il n'a peut-être pas fait.
const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');
const sendEmail = require('./sendEmail');

const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const when = () => new Date().toLocaleString('fr-BE', { timeZone: 'Europe/Brussels', dateStyle: 'long', timeStyle: 'short' });

function send(to, subject, text, layout) {
  return sendEmail(to, subject, text, [], emailLayout(layout)).catch(() => {});
}

function passwordChanged(user) {
  return send(user.email, 'Ton mot de passe a été modifié — Gertrude Festival',
    `Le mot de passe de ton compte a été modifié le ${when()}. Si ce n'est pas toi : ${baseUrl()}/auth/forgot`, {
      title: 'Mot de passe modifié',
      badge: 'SÉCURITÉ',
      badgeIcon: '🔑',
      greeting: `Bonjour ${esc(user.full_name || user.username)},`,
      bodyHtml:
        paragraph(`Le mot de passe de ton compte a été modifié le <strong>${esc(when())}</strong>. Les autres appareils connectés ont été déconnectés.`)
        + infoBox('Si tu n\'es pas à l\'origine de ce changement, choisis tout de suite un nouveau mot de passe.')
        + button(esc(`${baseUrl()}/auth/forgot`), 'Réinitialiser mon mot de passe →'),
    });
}

function emailChange(user, newEmail, url) {
  return send(newEmail, 'Confirme ta nouvelle adresse — Gertrude Festival', `Confirme ta nouvelle adresse : ${url}`, {
    title: 'Nouvelle adresse email',
    badge: 'COMPTE',
    badgeIcon: '✉️',
    greeting: `Bonjour ${esc(user.full_name || user.username)},`,
    bodyHtml:
      paragraph('Tu as demandé à utiliser cette adresse pour ton compte Gertrude Festival. Confirme-la avec le bouton ci-dessous.')
      + button(esc(url), 'Confirmer cette adresse →')
      + infoBox('Ce lien est valable <strong>7 jours</strong>. Tant qu\'il n\'est pas ouvert, ton adresse actuelle reste utilisée.'),
  });
}

function emailChanged(oldEmail, user, newEmail) {
  return send(oldEmail, 'L\'adresse de ton compte a changé — Gertrude Festival',
    `L'adresse de ton compte est maintenant ${newEmail}.`, {
      title: 'Adresse email modifiée',
      badge: 'SÉCURITÉ',
      badgeIcon: '✉️',
      greeting: `Bonjour ${esc(user.full_name || user.username)},`,
      bodyHtml:
        paragraph(`L'adresse de ton compte est maintenant <strong>${esc(newEmail)}</strong> (changement du ${esc(when())}).`)
        + infoBox('Si tu n\'es pas à l\'origine de ce changement, réponds à cet email sans attendre.'),
    });
}

function newTeamLogin(user, ip) {
  return send(user.email, 'Nouvelle connexion au panel — Gertrude Festival',
    `Connexion au panel le ${when()} depuis l'adresse ${ip}.`, {
      title: 'Nouvelle connexion au panel',
      badge: 'SÉCURITÉ',
      badgeIcon: '🔐',
      greeting: `Bonjour ${esc(user.full_name || user.username)},`,
      bodyHtml:
        paragraph(`Ton compte s'est connecté au panel le <strong>${esc(when())}</strong> depuis une adresse jamais vue : <strong>${esc(ip)}</strong>.`)
        + infoBox('Si c\'est bien toi, rien à faire. Sinon, change ton mot de passe et préviens un administrateur.')
        + button(esc(`${baseUrl()}/auth/account`), 'Ouvrir mon compte →'),
    });
}

function roleGranted(user, roleLabel, by) {
  return send(user.email, 'Ton accès à l\'équipe du Gertrude Festival',
    `${by} t'a donné le rôle « ${roleLabel} ». ${baseUrl()}/auth/login`, {
      title: 'Accès à l\'équipe',
      badge: 'ÉQUIPE',
      badgeIcon: '🎪',
      greeting: `Bonjour ${esc(user.full_name || user.username)},`,
      bodyHtml:
        paragraph(`${esc(by)} t'a donné le rôle <strong>${esc(roleLabel)}</strong> sur le site du Gertrude Festival.`)
        + infoBox('Pense à activer la double authentification depuis « Mon compte ».')
        + button(esc(`${baseUrl()}/auth/login`), 'Se connecter →'),
    });
}

function twoFactorReset(user, by) {
  return send(user.email, 'Double authentification retirée — Gertrude Festival',
    `${by} a retiré la double authentification de ton compte le ${when()}. Réactive-la depuis ${baseUrl()}/auth/account`, {
      title: 'Double authentification retirée',
      badge: 'SÉCURITÉ',
      badgeIcon: '🔐',
      greeting: `Bonjour ${esc(user.full_name || user.username)},`,
      bodyHtml:
        paragraph(`${esc(by)} a retiré la double authentification de ton compte le <strong>${esc(when())}</strong>. Les appareils connectés ont été déconnectés.`)
        + infoBox('Réactive-la dès ta prochaine connexion. Si tu n\'as pas demandé ce retrait, change ton mot de passe et préviens un autre administrateur.')
        + button(esc(`${baseUrl()}/auth/account`), 'Ouvrir mon compte →'),
    });
}

module.exports = { passwordChanged, emailChange, emailChanged, newTeamLogin, roleGranted, twoFactorReset };
