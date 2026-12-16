const editions = require('./editions');

function ticketEmailHtml({ qty, nomBeneficiaire, billetNom, gratuit, customMessage }) {
  const edition = editions.current();
  const editionLine = editions.ticketLine(edition).replace(/\s+·\s+/, ' · ');
  const prenom = nomBeneficiaire
    ? nomBeneficiaire.split(' ')[0]
    : null;

  const salutation = prenom ? `Bonjour ${prenom},` : 'Bonjour,';

  const billetLine = billetNom
    ? `<tr><td style="padding:6px 0;color:#888;font-size:13px;">Type de billet</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">${billetNom}</td></tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Tes billets ${edition.nom}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f0;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;">

  <!-- Wrapper -->
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f0;padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Bande couleurs -->
        <tr>
          <td style="height:5px;background:linear-gradient(to right,#FFDE00,#FEC00E,#83F379,#2AC255,#EF5CA1,#ED0980);border-radius:8px 8px 0 0;"></td>
        </tr>

        <!-- Header -->
        <tr>
          <td style="background:#000026;padding:32px 40px 24px;border-radius:0;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td>
                  <p style="margin:0;font-size:22px;font-weight:800;color:#FFDE00;letter-spacing:1px;">GERTRUDE FESTIVAL</p>
                  <p style="margin:4px 0 0;font-size:13px;color:rgba(255,255,255,0.5);letter-spacing:2px;">${editionLine}</p>
                </td>
                <td align="right">
                  <p style="margin:0;font-size:28px;font-weight:800;color:#FFDE00;">${qty}</p>
                  <p style="margin:2px 0 0;font-size:11px;color:rgba(255,255,255,0.5);letter-spacing:1px;">BILLET${qty > 1 ? 'S' : ''}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background:#ffffff;padding:36px 40px;">

            <p style="margin:0 0 8px;font-size:16px;color:#000026;">${salutation}</p>
            ${customMessage ? `<p style="margin:0 0 20px;font-size:15px;color:#000026;line-height:1.7;padding:14px 18px;background:#f7f7f2;border-left:3px solid #FFDE00;border-radius:0 6px 6px 0;">${customMessage.replace(/\n/g, '<br>')}</p>` : ''}
            <p style="margin:0 0 28px;font-size:15px;color:#333;line-height:1.6;">
              ${gratuit
                ? `${qty > 1 ? 'Tes ' + qty + ' billets sont' : 'Ton billet est'} en pièce jointe de cet email.`
                : `Merci pour ton achat ! ${qty > 1 ? 'Tes ' + qty + ' billets sont' : 'Ton billet est'} en pièce jointe de cet email.`
              }
              Imprime-${qty > 1 ? 'les' : 'le'} ou présente-${qty > 1 ? 'les' : 'le'} directement depuis ton téléphone à l'entrée.
            </p>

            <!-- Infos billets -->
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eee;border-radius:8px;margin-bottom:28px;">
              <tr>
                <td style="padding:16px 20px;">
                  <table width="100%" cellpadding="0" cellspacing="0">
                    ${billetLine}
                    <tr><td style="padding:6px 0;color:#888;font-size:13px;">Quantité</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">${qty} billet${qty > 1 ? 's' : ''}</td></tr>
                    <tr><td colspan="2" style="padding:8px 0 0;border-top:1px solid #f0f0f0;"></td></tr>
                    <tr><td style="padding:6px 0;color:#888;font-size:13px;">Date</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">Samedi 27 juin 2026</td></tr>
                    <tr><td style="padding:6px 0;color:#888;font-size:13px;">Ouverture des portes</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">16h00</td></tr>
                    <tr><td style="padding:6px 0;color:#888;font-size:13px;">Lieu</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">Ferme Sainte-Gertrude</td></tr>
                    <tr><td style="padding:6px 0;color:#888;font-size:13px;">Adresse</td><td style="padding:6px 0;font-weight:600;font-size:13px;text-align:right;">Sainte-Gertrude 1, 1640 Rhode-Saint-Genèse · Belgique</td></tr>
                  </table>
                </td>
              </tr>
            </table>

            <!-- CTA -->
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
              <tr>
                <td align="center">
                  <a href="https://www.gertrudefestival.be/info" style="display:inline-block;background:#FFDE00;color:#000026;font-weight:700;font-size:14px;padding:13px 32px;border-radius:6px;text-decoration:none;letter-spacing:0.5px;">
                    Infos pratiques &amp; accès →
                  </a>
                </td>
              </tr>
            </table>

            <p style="margin:0;font-size:13px;color:#888;line-height:1.6;">
              Une question ? Écrivez-nous à <a href="mailto:info@gertrudefestival.be" style="color:#000026;">info@gertrudefestival.be</a>
            </p>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#000026;padding:20px 40px;border-radius:0 0 8px 8px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:11px;color:rgba(255,255,255,0.35);">© ${edition.annee} Gertrude Festival ASBL</td>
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

module.exports = ticketEmailHtml;
