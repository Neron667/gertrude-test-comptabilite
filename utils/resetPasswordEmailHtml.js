const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');

function resetPasswordEmailHtml({ username, resetUrl }) {
  const bodyHtml =
    paragraph('Tu as demandé à réinitialiser ton mot de passe. Clique sur le bouton ci-dessous pour en choisir un nouveau. Ce lien est valable <strong>1 heure</strong>.')
    + button(esc(resetUrl), 'Réinitialiser mon mot de passe →')
    + `<p style="margin:0 0 20px;font-size:12px;color:#aaa;line-height:1.6;word-break:break-all;">
        Si le bouton ne fonctionne pas, copie ce lien dans ton navigateur :<br>
        <a href="${esc(resetUrl)}" style="color:#000026;">${esc(resetUrl)}</a>
      </p>`
    + infoBox(`Si tu n'es pas à l'origine de cette demande, ignore simplement cet email. Ton mot de passe restera inchangé.`);

  return emailLayout({
    title: 'Réinitialisation de mot de passe — Gertrude Festival',
    badge: 'MOT DE PASSE',
    badgeIcon: '🔑',
    greeting: `Bonjour ${esc(username)},`,
    bodyHtml
  });
}

module.exports = resetPasswordEmailHtml;
