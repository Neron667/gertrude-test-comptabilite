// Envoi d'un message de la messagerie : champs de la rédaction, contrôles et remise à Brevo.
// Partagé par l'envoi immédiat (routes/adminMail.js) et les envois différés (utils/mailDiffere.js).
const crypto = require('crypto');
const sendEmail = require('./sendEmail');
const mailbox = require('./mailbox');
const templates = require('./mailTemplates');
const mailPrefs = require('./mailPrefs');

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
const displayName = user => user.displayName || user.username;
const refused = message => Object.assign(new Error(message), { refused: true });

function parseRecipients(raw, label) {
  const list = String(raw || '').split(/[,;\n]+/).map(item => item.trim()).filter(Boolean).map(item => {
    const match = /<([^>]+)>\s*$/.exec(item);
    return (match ? match[1] : item).trim();
  });
  for (const email of list) {
    if (!EMAIL_RE.test(email)) throw refused(`${label} : adresse invalide (${email.slice(0, 80)}).`);
  }
  return [...new Set(list.map(email => email.toLowerCase()))];
}

// body.signature : « oui » ou « non » pour ce message ; sinon le réglage du compte s'applique.
function signatureFor(body, user, prefs) {
  const source = body.signatureApercu ? mailPrefs.normalizeSignature(body.signatureApercu) : prefs.signature;
  const wanted = body.signature === 'oui' || (body.signature !== 'non' && source.active);
  if (!wanted) return null;
  return { nom: source.nom || displayName(user), fonction: source.fonction, telephone: source.telephone, mention: source.mention };
}

// `user` est l'auteur du message : sa signature et sa mise en page par défaut s'appliquent,
// même quand une autre personne relit ou que l'envoi part plus tard.
// notes : « retirer » (ce qui part, par défaut), « garder » (brouillon) ou « surligner » (relecture).
async function composeFields(body, user, { notes = 'retirer' } = {}) {
  const prefs = await mailPrefs.load(user.id);
  const corps = templates.cleanBody(String(body.corps == null ? '' : body.corps).slice(0, 80000));
  return {
    gabarit: templates.exists(body.gabarit) ? body.gabarit : prefs.design,
    sujet: text(body.sujet, 200).replace(/[\r\n]+/g, ' '),
    corpsHtml: notes === 'garder' ? corps : (notes === 'surligner' ? templates.markNotes(corps) : templates.stripNotes(corps)),
    citation: String(body.citation == null ? '' : body.citation).slice(0, 10000),
    titre: text(body.titre, 150),
    bouton: text(body.bouton, 60),
    lien: text(body.lien, 500),
    signature: signatureFor(body, user, prefs),
  };
}

const renderMail = fields => templates.render(fields.gabarit, fields);
const plainText = fields => templates.plainMessage(fields);

function headersFor(body, messageId) {
  const headers = { 'Message-ID': messageId };
  const inReplyTo = text(body.inReplyTo, 500).replace(/[\r\n]+/g, ' ');
  if (inReplyTo) headers['In-Reply-To'] = inReplyTo;
  const references = text(body.references, 4000).replace(/[\r\n]+/g, ' ');
  if (references) headers.References = references;
  return headers;
}

async function keptAttachments(box, body) {
  const indexes = String(body.piecesGardees || '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
  if (!indexes.length || !body.refDossier || !body.refUid) return [];
  const folders = await box.listFolders();
  if (!folders.some(folder => folder.path === body.refDossier)) return [];
  return (await box.getAttachmentsByIndex(body.refDossier, Number(body.refUid), indexes))
    .map(item => ({ filename: item.filename || 'piece-jointe', content: item.content }));
}

const composerMail = ({ account, fields, to, cc, bcc, html, attachments, headers, user }) => ({
  from: { name: account ? account.nom : 'Gertrude Festival', address: account ? account.box.address() : mailbox.address() },
  to, cc, bcc,
  subject: fields.sujet,
  text: plainText(fields),
  html,
  attachments,
  headers: { ...headers, 'X-GF-Auteur': displayName(user), 'X-GF-Gabarit': fields.gabarit },
});

// Contrôles d'un message individuel : mêmes règles qu'il parte tout de suite ou plus tard.
async function prepare(body, user) {
  const to = parseRecipients(body.a, 'Destinataire');
  const cc = parseRecipients(body.cc, 'Copie');
  const bcc = parseRecipients(body.cci, 'Copie cachée');
  if (!to.length) throw refused('Ajouter au moins un destinataire.');
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw refused(`${MAX_RECIPIENTS} destinataires maximum. Utiliser un envoi groupé.`);
  const fields = await composeFields(body, user);
  if (!fields.sujet) throw refused('Objet obligatoire.');
  if (!plainText(fields)) throw refused('Le message est vide.');
  return { to, cc, bcc, fields };
}

function checkSize(attachments) {
  if (attachments.reduce((total, item) => total + item.content.length, 0) > MAX_ATTACHMENT_BYTES) {
    throw refused('Pièces jointes trop lourdes : 10 Mo maximum au total.');
  }
}

/* Remise à Brevo puis copie dans Envoyés. Une erreur levée avant la remise signifie que rien n'est parti
   (err.notSent) ; après, l'envoi est acquis et seules les suites peuvent manquer (copie: false). */
async function deliver({ account, user, body, to, cc, bcc, fields, attachments }) {
  const box = account.box;
  const html = renderMail(fields);
  const domain = box.address().split('@')[1] || 'gertrudefestival.be';
  const headers = headersFor(body, `<${crypto.randomUUID()}@${domain}>`);
  try {
    await sendEmail(to, fields.sujet, plainText(fields), null, html, {
      cc, bcc, headers,
      replyTo: { email: box.address(), name: account.nom },
      sender: { email: box.address(), name: account.nom },
      attachments: attachments.map(item => ({ name: item.filename, content: item.content.toString('base64') })),
    });
  } catch (err) {
    throw Object.assign(new Error('L\'envoi a échoué. Le message n\'est pas parti.'), { notSent: true, cause: err });
  }
  let copie = true;
  try {
    await box.appendSent(composerMail({ account, fields, to, cc, bcc, html, attachments, headers, user }));
  } catch (err) {
    copie = false;
    console.error('❌ Copie dans Envoyés:', err.message);
  }
  try {
    const answered = Number(body.repondUid);
    if (body.mode === 'repondre' && answered && body.repondDossier) await box.setFlag(String(body.repondDossier), answered, '\\Answered', true);
  } catch (err) {
    console.error('❌ Suites d\'envoi:', err.message);
  }
  return { copie };
}

module.exports = {
  MAX_ATTACHMENT_BYTES, MAX_RECIPIENTS, EMAIL_RE, displayName, parseRecipients, composeFields, renderMail, plainText,
  headersFor, keptAttachments, composerMail, prepare, checkSize, deliver,
};
