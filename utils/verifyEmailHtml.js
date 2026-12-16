const { emailLayout, button, infoBox, paragraph, esc } = require('./emailLayout');

function verifyEmailHtml({ username, verifyUrl }) {
  const bodyHtml =
    paragraph('Bienvenue sur Gertrude Festival ! Pour activer ton compte, confirme ton adresse email en cliquant sur le bouton ci-dessous.')
    + button(esc(verifyUrl), 'Confirmer mon adresse email →')
    + infoBox(`Ce lien est valable <strong>7 jours</strong>. Si tu n'as pas créé de compte sur gertrudefestival.be, ignore simplement cet email.`)
    + `<p style="margin:0 0 20px;font-size:12px;color:#aaa;line-height:1.6;word-break:break-all;">
        Si le bouton ne fonctionne pas :<br>
        <a href="${esc(verifyUrl)}" style="color:#000026;">${esc(verifyUrl)}</a>
      </p>`;

  return emailLayout({
    title: 'Confirme ton adresse email — Gertrude Festival',
    badge: 'VÉRIFICATION',
    badgeIcon: '✉️',
    greeting: `Bonjour ${esc(username)},`,
    bodyHtml
  });
}

module.exports = verifyEmailHtml;
