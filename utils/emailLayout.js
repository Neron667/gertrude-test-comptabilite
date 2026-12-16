// Module d'email transactionnel — coquille de marque Gertrude Festival
// partagée par tous les emails (vérification, reset, bienvenue…).
// Pour créer un nouvel email : composer un `bodyHtml` (avec les helpers
// `button` / `infoBox` / `paragraph`) et appeler `emailLayout({ ... })`.

// Échappe les entités HTML — à utiliser sur TOUTE valeur dynamique
// (pseudo, nom, URL d'avatar) injectée dans un email pour éviter
// l'injection HTML (le pseudo et le nom Google ne sont pas de confiance).
function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

// Bouton CTA jaune
function button(href, label) {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
    <tr><td align="center">
      <a href="${href}" style="display:inline-block;background:#FFDE00;color:#000026;font-weight:700;font-size:14px;padding:13px 32px;border-radius:6px;text-decoration:none;letter-spacing:0.5px;">
        ${label}
      </a>
    </td></tr>
  </table>`;
}

// Encadré d'information gris
function infoBox(html) {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eee;border-radius:8px;margin-bottom:28px;">
    <tr><td style="padding:14px 20px;">
      <p style="margin:0;font-size:13px;color:#888;line-height:1.6;">${html}</p>
    </td></tr>
  </table>`;
}

// Paragraphe de corps standard
function paragraph(html) {
  return `<p style="margin:0 0 28px;font-size:15px;color:#333;line-height:1.6;">${html}</p>`;
}

// Coquille complète : bande couleurs + header (logo + badge) + corps + footer.
// { title, badge, badgeIcon, greeting, bodyHtml }
function emailLayout({ title, badge, badgeIcon, greeting, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f0;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;">

  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f0;padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Bande couleurs -->
        <tr>
          <td style="height:5px;background:linear-gradient(to right,#FFDE00,#FEC00E,#83F379,#2AC255,#EF5CA1,#ED0980);border-radius:8px 8px 0 0;"></td>
        </tr>

        <!-- Header -->
        <tr>
          <td style="background:#000026;padding:32px 40px 24px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td>
                  <p style="margin:0;font-size:22px;font-weight:800;color:#FFDE00;letter-spacing:1px;">GERTRUDE FESTIVAL</p>
                  <p style="margin:4px 0 0;font-size:13px;color:rgba(255,255,255,0.5);letter-spacing:2px;">27 JUIN 2026 · RHODE-SAINT-GENÈSE</p>
                </td>
                <td align="right">
                  <p style="margin:0;font-size:24px;">${badgeIcon}</p>
                  <p style="margin:2px 0 0;font-size:11px;color:rgba(255,255,255,0.5);letter-spacing:1px;">${badge}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background:#ffffff;padding:36px 40px;">

            ${greeting ? `<p style="margin:0 0 8px;font-size:16px;color:#000026;">${greeting}</p>` : ''}
            ${bodyHtml}

            <p style="margin:0;font-size:13px;color:#888;line-height:1.6;">
              Une question ? Écris-nous à <a href="mailto:info@gertrudefestival.be" style="color:#000026;">info@gertrudefestival.be</a>
            </p>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#000026;padding:20px 40px;border-radius:0 0 8px 8px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:11px;color:rgba(255,255,255,0.35);">© 2026 Gertrude Festival ASBL</td>
                <td align="right">
                  <a href="https://www.instagram.com/gertrudefestival/" style="font-size:11px;color:rgba(255,255,255,0.4);text-decoration:none;margin-left:12px;">Instagram</a>
                  <a href="https://www.facebook.com/profile.php?id=61574763195554" style="font-size:11px;color:rgba(255,255,255,0.4);text-decoration:none;margin-left:12px;">Facebook</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>

</body>
</html>`;
}

module.exports = { emailLayout, button, infoBox, paragraph, esc };
