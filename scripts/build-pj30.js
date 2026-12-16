// Email des 30 ans du Parlement Jeunesse. Une seule source pour la version à envoyer, la version web et le texte brut.
// node scripts/build-pj30.js
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '../public/pj30');
const SITE = 'https://www.gertrudefestival.be/pj30';
// Envoi depuis Zimbra, qui ne gère pas de liste : la désinscription passe par un simple email à l'ASBL.
const UNSUBSCRIBE = 'mailto:contact@parlementjeunesse.be?subject=D%C3%A9sinscription';

// Repris de parlementjeunesse.be : titres en Oswald majuscule italique, pointillés jaunes, bandeau mauve, pied noir.
const RED = '#9c140c';
const INK = '#333333';
const SOFT = '#6e6661';
const YELLOW = '#f2b342';
const MAUVE = '#6c4949';
const BLACK = '#151515';
const FONT = "'Nunito Sans','Helvetica Neue',Helvetica,Arial,sans-serif";
const TITLE = "Oswald,'Arial Narrow','Helvetica Neue',Arial,sans-serif";

const SUBJECT = 'En 2027, le Parlement Jeunesse fête ses 30 ans !';
const PREHEADER = 'Rendez-vous le samedi 10 avril 2027, en soirée, au Coin Culture à Bruxelles.';
const INSTAGRAM = 'https://www.instagram.com/parlementjeunesse/';
const FACEBOOK = 'https://www.facebook.com/parlementjeunesseWB';
const GOOGLE = 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=30%20ans%20du%20Parlement%20Jeunesse&dates=20270410/20270411&location=Coin%20Culture%2C%20Campus%20du%20Solbosch%20ULB%2C%20Avenue%20Paul%20H%C3%A9ger%2C%201000%20Bruxelles&details=Soir%C3%A9e%20des%20alumni%20du%20Parlement%20Jeunesse.%20Programme%20et%20inscriptions%20%C3%A0%20venir.';

// Espace insécable avant la ponctuation haute, comme le veut la typographie française.
const nb = text => text.replace(/ ([!?:;])/g, ' $1').replace(/(\d) (avril)/g, '$1 $2').replace('Coin Culture', 'Coin\u00a0Culture');
const esc = text => text.replace(/&/g, '&amp;');

const P = {
  intro: ['Cher·ères alumni,'],
  retrouvailles: 'Cela fait peut-être quelque temps, voire quelques années, que le Parlement Jeunesse n’avait plus trouvé le chemin de votre boîte mail. Quelques années ou quelques mois depuis votre dernière simulation, votre dernier amendement, votre dernier débat ou votre dernière soirée passée ensemble. Nous nous sommes dit qu’il était grand temps d’y remédier. Et, à vrai dire, nous avions une assez belle occasion de le faire.',
  editions: 'Bientôt trente éditions qu’environ 90 jeunes venus des quatre coins de la Wallonie et de Bruxelles participent à débattre ensemble autour d’enjeux de sociétés, trente éditions de rencontres souvent inattendues, d’amitiés qui ont traversé les années et d’engagements qui, pour beaucoup, ont laissé des souvenirs bien au-delà des murs du Parlement.',
  histoire: 'Et ces trente éditions, nous les devons avant tout à celles et ceux qui ont fait vivre le Parlement Jeunesse au fil des éditions. Que vous ayez participé à une seule simulation, rejoint l’équipe le temps d’une édition ou consacré plusieurs années à faire grandir l’ASBL, vous avez contribué à écrire une partie de son histoire. Et c’est cette histoire, et toutes les personnes qui l’ont rendue possible, que nous aimerions célébrer avec vous.',
  agenda: ['Alors, à vos agendas ! Nous vous donnons rendez-vous le ', 'samedi 10 avril 2027, en soirée, au Coin Culture', ', sur le campus du Solbosch de l’ULB à Bruxelles (avenue Paul Héger, 1000 Bruxelles), pour une soirée qui, nous l’espérons, réunira les alumni de toutes les éditions. L’occasion de retrouver des visages familiers, de découvrir celles et ceux qui ont pris le relais et de se rappeler quelques anecdotes et débats mémorables !'],
  circuler: 'Et puisque trente années de Parlement Jeunesse, ce sont aussi trente années d’adresses mail qui changent, de boîtes de réception oubliées et de messages qui se perdent parfois dans les spams, nous comptons aussi un peu sur vous ! N’hésitez pas à faire circuler l’information autour de vous, à réveiller vos anciens groupes de simulation, à en parler aux personnes avec qui vous avez partagé une simulation et l’aventure du PJ. Nous aimerions pouvoir retrouver le plus grand nombre d’entre vous, y compris celles et ceux que nos mails ne parviennent peut-être plus à atteindre.',
  reseaux: ['Gardez également un œil sur nos comptes ', 'Instagram', ' et ', 'Facebook', ', où nous partagerons les prochaines informations.'],
  suite: 'Le programme et les modalités d’inscription suivront prochainement. Pour l’instant, nous voulions surtout vous donner une bonne raison de réserver votre soirée et de prévoir le trajet jusqu’à Bruxelles. Trente ans, cela ne se fête pas tous les jours, et certainement pas sans vous !',
  fin: 'Au plaisir de vous retrouver,',
  signature: 'L’organe d’Administration de la 30ème édition du Parlement Jeunesse.',
  soutien: 'Avec le soutien du parlement de la Fédération Wallonie-Bruxelles',
};

const para = (html, bottom = 20) => `<p style="margin:0 0 ${bottom}px 0;font-family:${FONT};font-size:16px;line-height:26px;color:${INK};">${html}</p>`;
const link = (href, text, color = RED) => `<a href="${esc(href)}" target="_blank" style="color:${color};font-weight:700;text-decoration:underline;">${text}</a>`;
const button = (href, text, filled) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btn"><tr><td align="center" bgcolor="${filled ? YELLOW : MAUVE}" style="background:${filled ? YELLOW : MAUVE};border:2px solid ${filled ? YELLOW : '#ffffff'};border-radius:3px;">
  <a href="${href}" target="_blank" style="display:inline-block;padding:9px 20px;font-family:${TITLE};font-size:16px;font-weight:500;line-height:22px;letter-spacing:.3px;text-transform:uppercase;color:${filled ? '#2b1a1a' : '#ffffff'};text-decoration:none;">${text}</a>
</td></tr></table>`;

function letter({ img, ics, top, foot, robots }) {
  return `<!DOCTYPE html>
<html lang="fr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,address=no,date=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">${robots}
<title>${nb(SUBJECT)}</title>
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=Nunito+Sans:wght@400;700;800&family=Oswald:wght@400;500;600;700&display=swap" rel="stylesheet"><!--<![endif]-->
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><style>table,td,p,a{font-family:Arial,sans-serif !important;}</style><![endif]-->
<style>
  :root{color-scheme:light;supported-color-schemes:light;}
  body{margin:0;padding:0;-webkit-text-size-adjust:100%;background:#eeeeee;}
  a{text-decoration-thickness:1px;text-underline-offset:2px;}
  @media screen and (max-width:620px){
    .wrap{padding:0 !important;}
    .card{width:100% !important;}
    .px{padding-left:24px !important;padding-right:24px !important;}
    .num{font-size:88px !important;line-height:98px !important;}
    .hero-line{font-size:20px !important;line-height:27px !important;}
    .hero-date{font-size:20px !important;line-height:27px !important;}
    .stack{display:block !important;width:100% !important;padding:0 0 10px 0 !important;box-sizing:border-box;}
    .stack img{width:100% !important;max-width:100% !important;}
    .btn{width:100% !important;}
    .btn a{display:block !important;}
    .btn-cell{display:block !important;width:100% !important;padding:0 0 10px 0 !important;box-sizing:border-box;}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#eeeeee;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#eeeeee;">${nb(PREHEADER)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eeeeee" style="background:#eeeeee;">
<tr><td align="center" class="wrap" style="padding:24px 12px 36px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
${top}
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:26px 32px 22px;">
  <a href="https://www.parlementjeunesse.be/" target="_blank"><img src="${img}logo.png" width="176" alt="Parlement Jeunesse Wallonie Bruxelles" style="display:block;width:176px;height:auto;border:0;color:${RED};font-family:${FONT};font-size:22px;font-weight:900;"></a>
</td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;font-size:0;line-height:0;">
  <img src="${img}groupe.jpg" width="600" alt="Une édition du Parlement Jeunesse réunie dans la campagne" style="display:block;width:100%;max-width:600px;height:auto;border:0;color:${SOFT};font-family:${FONT};font-size:14px;line-height:20px;">
</td></tr>
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:34px 32px 8px;">
  ${para(nb(P.intro[0]))}
  ${para(nb(P.retrouvailles), 26)}
</td></tr>
<tr><td bgcolor="#ffffff" align="center" class="px" style="background:#ffffff;padding:4px 16px 0;">
  <p class="hero-line" style="margin:0;font-family:${TITLE};font-size:25px;font-style:italic;font-weight:600;line-height:33px;text-transform:uppercase;color:${RED};">En 2027, le Parlement Jeunesse fête&nbsp;ses</p>
  <p class="num" style="margin:0;font-family:${TITLE};font-size:104px;font-style:italic;font-weight:700;line-height:112px;text-transform:uppercase;color:${RED};mso-line-height-rule:exactly;">30 ans&nbsp;!</p>
  <p class="hero-date" style="margin:0;font-family:${TITLE};font-size:25px;font-weight:500;line-height:33px;text-transform:uppercase;color:${INK};">Samedi 10&nbsp;avril 2027 au Coin&nbsp;Culture</p>
</td></tr>
<tr><td bgcolor="#ffffff" align="center" style="background:#ffffff;padding:22px 60px 0;font-size:0;line-height:0;"><div style="border-top:4px dotted ${YELLOW};font-size:0;line-height:0;">&nbsp;</div></td></tr>
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:22px 32px 6px;">
  ${para(nb(P.editions))}
  ${para(nb(P.histoire), 24)}
</td></tr>
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:0 32px 26px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td class="stack" width="50%" valign="top" style="padding-right:6px;"><img src="${img}commission.jpg" width="249" alt="Une édition du Parlement Jeunesse réunie devant le Parlement" style="display:block;width:100%;max-width:249px;height:auto;border:0;color:${SOFT};font-family:${FONT};font-size:13px;"></td>
    <td class="stack" width="50%" valign="top" style="padding-left:6px;"><img src="${img}hemicycle.jpg" width="249" alt="Un débat dans l’hémicycle, une participante sourit" style="display:block;width:100%;max-width:249px;height:auto;border:0;color:${SOFT};font-family:${FONT};font-size:13px;"></td>
  </tr></table>
</td></tr>
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:0 32px 6px;">
  ${para(`${nb(P.agenda[0])}<strong class="rdv" style="font-family:${TITLE};font-size:20px;font-weight:600;color:${RED};">${nb(P.agenda[1])}</strong>${nb(P.agenda[2])}`, 22)}
</td></tr>
<tr><td bgcolor="${MAUVE}" align="center" class="px" style="background:${MAUVE};padding:26px 20px 20px;">
  <p style="margin:0;font-family:${TITLE};font-size:30px;font-weight:500;line-height:38px;text-transform:uppercase;color:#ffffff;">Samedi 10&nbsp;avril 2027</p>
  <p style="margin:2px 0 0;font-family:${FONT};font-size:15px;font-weight:700;line-height:23px;color:#ffffff;">En soirée, au Coin&nbsp;Culture</p>
  <p style="margin:0 0 18px;font-family:${FONT};font-size:14px;line-height:22px;color:#ffffff;">Campus du Solbosch (ULB), avenue Paul Héger, 1000 Bruxelles</p>
  <div style="display:inline-block;margin:0 4px 8px;vertical-align:top;">${button(esc(GOOGLE), 'Google Agenda', true)}</div>
  <div style="display:inline-block;margin:0 4px 8px;vertical-align:top;">${button(ics, 'Apple ou Outlook', false)}</div>
</td></tr>
<tr><td bgcolor="#ffffff" class="px" style="background:#ffffff;padding:28px 32px 12px;">
  ${para(nb(P.circuler))}
  ${para(`${P.reseaux[0]}${link(INSTAGRAM, P.reseaux[1])}${P.reseaux[2]}${link(FACEBOOK, P.reseaux[3])}${P.reseaux[4]}`)}
  ${para(nb(P.suite), 28)}
  <p style="margin:0 0 4px;font-family:${FONT};font-size:16px;line-height:26px;color:${INK};">${P.fin}</p>
  <p style="margin:0 0 30px;font-family:${TITLE};font-size:19px;font-style:italic;font-weight:600;line-height:27px;color:${RED};">${P.signature}</p>
</td></tr>
<tr><td bgcolor="${BLACK}" align="center" class="px" style="background:${BLACK};padding:26px 32px 26px;font-family:${FONT};font-size:13px;line-height:20px;color:#ffffff;">
  <p style="margin:0 0 10px;font-family:${TITLE};font-size:16px;font-weight:500;line-height:22px;color:${YELLOW};">${P.soutien}</p>
  <p style="margin:0;color:#ffffff;">Parlement Jeunesse ASBL · 24 Place du XX Août, 4000 Liège<br>
  <a href="mailto:contact@parlementjeunesse.be" style="color:#ffffff;">contact@parlementjeunesse.be</a> · <a href="https://www.parlementjeunesse.be/" target="_blank" style="color:#ffffff;">parlementjeunesse.be</a></p>
  ${foot}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>
`;
}

const email = letter({
  img: `${SITE}/img/`,
  ics: `${SITE}/pj30.ics`,
  robots: '',
  top: `<tr><td align="center" style="padding:0 0 12px;font-family:${FONT};font-size:12px;line-height:18px;color:${SOFT};"><a href="${SITE}/" target="_blank" style="color:${SOFT};">Ouvrir dans le navigateur</a></td></tr>`,
  foot: `<p style="margin:12px 0 0;font-size:12px;line-height:18px;color:#cccccc;">Vous recevez ce message en tant qu’ancien·ne du Parlement Jeunesse. <a href="${UNSUBSCRIBE}" style="color:#cccccc;">Se désinscrire</a></p>`,
});

const web = letter({ img: 'img/', ics: 'pj30.ics', robots: '\n<meta name="robots" content="noindex">', top: '', foot: '' })
  .replace(/<!--\[if mso\][\s\S]*?<!\[endif\]-->\n?/g, '')
  .replace(/<!--\[if !mso\]><!-->|<!--<!\[endif\]-->/g, '')
  .replace(/ xmlns:v="[^"]*" xmlns:o="[^"]*"/, '');

const text = [
  nb(P.intro[0]), nb(P.retrouvailles), `${nb(SUBJECT)}\nSamedi 10\u00a0avril 2027 au Coin\u00a0Culture`, nb(P.editions), nb(P.histoire),
  nb(P.agenda.join('')), `Google Agenda : ${GOOGLE}\nApple ou Outlook : ${SITE}/pj30.ics`,
  nb(P.circuler), `${P.reseaux.join('')}\nInstagram : ${INSTAGRAM}\nFacebook : ${FACEBOOK}`,
  nb(P.suite), `${P.fin}\n${P.signature}`,
  `${P.soutien}\nParlement Jeunesse ASBL, 24 Place du XX Août, 4000 Liège\ncontact@parlementjeunesse.be`,
  `Vous recevez ce message en tant qu’ancien·ne du Parlement Jeunesse.\nSe désinscrire : ${UNSUBSCRIBE}`,
].join('\n\n') + '\n';

// Journée entière : l'heure exacte n'est pas encore annoncée.
const ics = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Parlement Jeunesse//30 ans//FR', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
  'UID:pj-30-ans-2027@parlementjeunesse.be', 'DTSTAMP:20261102T120000Z', 'DTSTART;VALUE=DATE:20270410', 'DTEND;VALUE=DATE:20270411',
  'SUMMARY:30 ans du Parlement Jeunesse',
  'LOCATION:Coin Culture\\, Campus du Solbosch ULB\\, Avenue Paul Héger\\, 1000 ',
  ' Bruxelles',
  'DESCRIPTION:Soirée des alumni du Parlement Jeunesse. Programme et inscript',
  ' ions à venir.',
  'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n');

fs.writeFileSync(path.join(OUT, 'email.html'), email);
fs.writeFileSync(path.join(OUT, 'index.html'), web);
fs.writeFileSync(path.join(OUT, 'email.txt'), text);
fs.writeFileSync(path.join(OUT, 'pj30.ics'), ics);
console.log(`email.html ${Math.round(email.length / 1024)} Ko`);
