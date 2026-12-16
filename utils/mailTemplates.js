// Mises en page des messages : tableaux et styles en ligne, seuls fiables dans les messageries.
// Une colonne de 600 px, titres à empattements pour rappeler Classica, images hébergées sur le site.
const sanitizeHtml = require('sanitize-html');
const { esc } = require('./emailLayout');

const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';
const asset = name => `${baseUrl()}/images/email/${name}`;
const LEGAL = 'Gertrude Festival ASBL · BE 1024.526.866';
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',serif";
const NAVY = '#00007C';
const INK = '#000026';
const TEXT = '#2b2d3a';
const MUTED = '#6f7480';

const TEMPLATES = [
  { id: 'classique', nom: 'Classique', description: 'Email ordinaire, comme depuis une messagerie', fields: [] },
  { id: 'simple', nom: 'Message', description: 'Correspondance courante, avec signature', fields: [] },
  { id: 'festival', nom: 'Festival', description: 'Les arches du festival en en-tête', fields: ['titre', 'bouton'] },
  { id: 'annonce', nom: 'Annonce', description: 'Grande photo et titre mis en avant', fields: ['titre', 'bouton'] },
  { id: 'newsletter', nom: 'Newsletter', description: 'Jaune et coloré, pour les envois groupés', fields: ['titre', 'bouton'] },
  { id: 'partenaire', nom: 'Partenaire', description: 'Courrier officiel de l\'ASBL', fields: ['titre', 'bouton'] },
];

const SAMPLE = {
  sujet: 'Exemple',
  titre: 'Rendez-vous à la ferme',
  corpsHtml: '<p>Bonjour,</p><p>Voici à quoi ressemble cette mise en page avec quelques lignes de texte et une liste.</p><ul><li>Un premier point</li><li>Un second point</li></ul><p>À très vite.</p>',
  bouton: 'En savoir plus',
  lien: 'https://www.gertrudefestival.be',
  signature: { nom: 'Prénom Nom', fonction: 'Fonction' },
};

const ALLOWED_TAGS = ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'a', 'blockquote', 'div', 'span'];
// Tailles proposées par l'éditeur, relatives au texte de chaque mise en page : petit, grand, très grand.
const FONT_SIZES = /^(0\.85|1\.25|1\.6)em$/;

// Seules ces balises sortent de l'éditeur : un collage ou une requête forgée n'apporte rien d'autre.
function cleanBody(html) {
  return sanitizeHtml(String(html || ''), {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href'], span: ['style'] },
    allowedStyles: { span: { 'font-size': [FONT_SIZES] } },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: { div: 'p', b: 'strong', i: 'em' },
  }).replace(/<p>\s*<\/p>/g, '<p><br></p>');
}

/* Notes internes : une ligne qui commence par « ## » sert à l'équipe (relecture, rappel) et ne part jamais.
   Elle est retirée de l'email envoyé, gardée dans les brouillons et surlignée pour le relecteur. */
const NOTE = /^\s*##/;
const textOfHtml = html => html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');

function mapNotes(html, onNote) {
  return String(html || '').replace(/<(p|li)>([\s\S]*?)<\/\1>/g, (block, tag, inner) => {
    const lines = inner.split(/<br\s*\/?>/);
    if (!lines.some(line => NOTE.test(textOfHtml(line)))) return block;
    const kept = lines.map(line => (NOTE.test(textOfHtml(line)) ? onNote(line) : line)).filter(line => line !== null);
    return kept.some(line => textOfHtml(line).trim()) ? `<${tag}>${kept.join('<br>')}</${tag}>` : '';
  }).replace(/<(ul|ol)>\s*<\/\1>/g, '');
}

const stripNotes = html => mapNotes(html, () => null);
const markNotes = html => mapNotes(html, line => `<span style="background:#fff3bf;color:#6b5000;border-radius:3px;padding:0 3px;">${line}</span>`);

// compact : un paragraphe est une ligne (mise en page Classique) ; sinon les paragraphes sont séparés par une ligne vide.
function bodyToText(html, { compact = false } = {}) {
  return String(html || '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, (_, href, label) => (label === href ? href : `${label} (${href})`))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li>/gi, '- ')
    .replace(/<p>\s*<\/p>/gi, compact ? '\n' : '\n\n')
    .replace(/<\/(p|blockquote)>/gi, compact ? '\n' : '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/(ul|ol)>/gi, compact ? '' : '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

// Rend cliquables les adresses tapées au fil du texte, hors des liens existants.
function autolink(html) {
  let insideLink = 0;
  return html.split(/(<[^>]+>)/).map(part => {
    if (/^<a\b/i.test(part)) insideLink++;
    else if (/^<\/a>/i.test(part)) insideLink--;
    else if (!part.startsWith('<') && !insideLink) {
      return part.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, before, url) => `${before}<a href="${url}">${url}</a>`);
    }
    return part;
  }).join('');
}

function themed(html, { color = TEXT, link = NAVY } = {}) {
  const p = `margin:0 0 18px;font-family:${SANS};font-size:16px;line-height:1.65;color:${color};`;
  const wrapper = `font-family:${SANS};font-size:16px;line-height:1.65;color:${color};`;
  const list = `margin:0 0 18px;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.65;color:${color};`;
  const styled = autolink(html)
    .replace(/<p>/g, `<p style="${p}">`)
    .replace(/<ul>/g, `<ul style="${list}">`)
    .replace(/<ol>/g, `<ol style="${list}">`)
    .replace(/<li>/g, '<li style="margin:0 0 6px;">')
    .replace(/<blockquote>/g, `<blockquote style="margin:0 0 18px;padding:2px 0 2px 16px;border-left:3px solid ${link};color:${color};">`)
    .replace(/<a href=/g, `<a style="color:${link};text-decoration:underline;" href=`);
  return `<div style="${wrapper}">${styled}</div>`;
}

// Texte brut des envois groupés et ancien format : mêmes règles que l'éditeur, sans balise possible.
function plainToBody(raw) {
  return String(raw || '').split(/\r?\n{2,}/).map(block => {
    const lines = block.trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) return '';
    const bold = line => esc(line).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    if (lines.every(line => /^[-•]\s/.test(line))) return `<ul>${lines.map(line => `<li>${bold(line.replace(/^[-•]\s/, ''))}</li>`).join('')}</ul>`;
    return `<p>${lines.map(bold).join('<br>')}</p>`;
  }).join('');
}

const citationBlock = (citation, color) => (citation
  ? `<div style="margin:26px 0 0;padding:2px 0 2px 14px;border-left:2px solid #d6d9e0;font-family:${SANS};font-size:14px;line-height:1.55;color:${color};">${esc(citation).replace(/\r?\n/g, '<br>')}</div>`
  : '');

const isHttpUrl = value => /^https?:\/\/\S+$/i.test(String(value || ''));

function cta(data, background, color) {
  if (!data.bouton || !isHttpUrl(data.lien)) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0 26px;"><tr><td bgcolor="${background}" style="background:${background};border-radius:999px;">
    <a href="${esc(data.lien)}" style="display:inline-block;padding:14px 30px;font-family:${SANS};font-size:15px;font-weight:700;line-height:1;color:${color};text-decoration:none;border-radius:999px;">${esc(data.bouton)}</a>
  </td></tr></table>`;
}

// La signature vient des réglages de chaque compte : { nom, fonction, telephone, mention }.
const multiline = value => esc(value).replace(/\r?\n/g, '<br>');
const telLink = (phone, color) => `<a href="tel:${esc(String(phone).replace(/[^+\d]/g, ''))}" style="color:${color};text-decoration:none;">${esc(phone)}</a>`;

function signatureDetails(sig, color) {
  const parts = [sig.fonction ? esc(sig.fonction) : '', sig.telephone ? telLink(sig.telephone, color) : ''].filter(Boolean);
  return parts.length ? `<p style="margin:2px 0 0;font-family:${SANS};font-size:14px;line-height:1.5;color:${color};">${parts.join(' · ')}</p>` : '';
}

const signatureMention = (sig, color) => (sig.mention
  ? `<p style="margin:12px 0 0;font-family:${SANS};font-size:12.5px;line-height:1.5;color:${color};">${multiline(sig.mention)}</p>`
  : '');

const signature = (data, color = TEXT, muted = MUTED) => (data.signature
  ? `<p style="margin:6px 0 0;font-family:${SANS};font-size:16px;font-weight:600;line-height:1.5;color:${color};">${esc(data.signature.nom)}</p>${signatureDetails(data.signature, muted)}${signatureMention(data.signature, muted)}`
  : '');

function signatureText(sig) {
  if (!sig) return '';
  return [sig.nom, sig.fonction, 'Gertrude Festival', sig.telephone, sig.mention].filter(Boolean).join('\n');
}

const heading = (text, color, size = 32) => `<h1 style="margin:0 0 20px;font-family:${SERIF};font-size:${size}px;font-weight:700;line-height:1.18;letter-spacing:-.3px;color:${color};">${esc(text)}</h1>`;

const footerLinks = (data, color) => (data.footerHtml ? `<br>${data.footerHtml.replace(/<a /g, `<a style="color:${color};" `)}` : '');

function preheader(data) {
  const preview = bodyToText(data.corpsHtml).replace(/\s+/g, ' ').slice(0, 110);
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:transparent;">${esc(preview)}</div>`;
}

function page(data, background, inner) {
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(data.sujet)}</title>
<style>
@media (max-width:620px){.gf-pad{padding-left:24px!important;padding-right:24px!important}.gf-outer{padding:0!important}.gf-card{border-radius:0!important}h1{font-size:28px!important}}
</style></head>
<body style="margin:0;padding:0;background:${background};-webkit-text-size-adjust:100%;">
${preheader(data)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${background}" style="background:${background};"><tr><td align="center" class="gf-outer" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">${inner}</table>
</td></tr></table></body></html>`;
}

const fullImage = (name, alt, radius) => `<img src="${asset(name)}" width="600" alt="${esc(alt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;${radius ? `border-radius:${radius};` : ''}">`;

// Partie texte des emails : corps, signature et message cité.
function plainMessage(data) {
  return [bodyToText(data.corpsHtml, { compact: data.gabarit === 'classique' }), signatureText(data.signature), data.citation].filter(Boolean).join('\n\n');
}

// Classique : le rendu d'une messagerie ordinaire, sans en-tête ni colonne. Gras, listes et liens restent.
const CLASSIC_FONT = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;';
const CLASSIC_LINK = '#1155cc';

// Comme Gmail ou Outlook : aucun espace entre les lignes, Entrée passe à la ligne et une ligne vide fait l'espace.
function classicBody(html) {
  const block = `margin:0;${CLASSIC_FONT}color:#222222;`;
  return autolink(html)
    .replace(/<p>/g, `<p style="${block}">`)
    .replace(/<ul>/g, `<ul style="${block}padding-left:24px;">`)
    .replace(/<ol>/g, `<ol style="${block}padding-left:24px;">`)
    .replace(/<blockquote>/g, '<blockquote style="margin:0 0 0 .8ex;padding-left:1ex;border-left:1px solid #cccccc;color:#555555;">')
    .replace(/<a href=/g, `<a style="color:${CLASSIC_LINK};" href=`);
}

function classicSignature(sig) {
  if (!sig) return '';
  const lines = [
    `<strong style="color:#222222;">${esc(sig.nom)}</strong>`,
    sig.fonction ? esc(sig.fonction) : '',
    'Gertrude Festival',
    sig.telephone ? telLink(sig.telephone, '#555555') : '',
    `<a href="https://www.gertrudefestival.be" style="color:${CLASSIC_LINK};text-decoration:none;">gertrudefestival.be</a>`,
  ].filter(Boolean);
  return `<div style="margin:20px 0 0;${CLASSIC_FONT}font-size:13px;color:#555555;">${lines.join('<br>')}</div>${signatureMention(sig, '#777777')}`;
}

const RENDERERS = {
  classique: data => `<!DOCTYPE html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(data.sujet)}</title></head>
<body style="margin:0;padding:12px;background:#ffffff;">
<div style="${CLASSIC_FONT}color:#222222;overflow-wrap:anywhere;">${classicBody(data.corpsHtml)}${classicSignature(data.signature)}${citationBlock(data.citation, '#555555')}</div>
${data.footerHtml ? `<p style="margin:22px 0 0;${CLASSIC_FONT}font-size:12px;color:${MUTED};">${LEGAL}${footerLinks(data, MUTED)}</p>` : ''}
</body></html>`,

  simple: data => page(data, '#ffffff', `
    <tr><td class="gf-pad" style="padding:16px 8px;">
      ${themed(data.corpsHtml)}
      ${data.signature ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;"><tr>
        <td valign="middle" style="padding-right:14px;"><img src="${asset('badge.png')}" width="48" height="48" alt="Gertrude Festival" style="display:block;border:0;"></td>
        <td valign="middle" style="padding-left:14px;border-left:2px solid #FFDE00;font-family:${SANS};font-size:14px;line-height:1.45;color:${MUTED};">
          <strong style="color:${INK};font-weight:600;">${esc(data.signature.nom)}</strong>${data.signature.fonction ? `<br>${esc(data.signature.fonction)}` : ''}<br>Gertrude Festival${data.signature.telephone ? `<br>${telLink(data.signature.telephone, MUTED)}` : ''}<br><a href="https://www.gertrudefestival.be" style="color:${NAVY};text-decoration:none;">gertrudefestival.be</a>
        </td></tr></table>${signatureMention(data.signature, MUTED)}` : ''}
      ${citationBlock(data.citation, MUTED)}
      ${data.footerHtml ? `<p style="margin:22px 0 0;font-family:${SANS};font-size:12px;color:${MUTED};">${LEGAL}${footerLinks(data, MUTED)}</p>` : ''}
    </td></tr>`),

  festival: data => page(data, '#f3f2ee', `
    <tr><td bgcolor="${NAVY}" class="gf-card" style="background:${NAVY};font-size:0;line-height:0;border-radius:16px 16px 0 0;">${fullImage('arches-festival.png', 'Gertrude Festival', '16px 16px 0 0')}</td></tr>
    <tr><td bgcolor="#ffffff" class="gf-pad gf-card" style="background:#ffffff;padding:38px 44px 34px;border-radius:0 0 16px 16px;">
      ${heading(data.titre || data.sujet, NAVY)}
      ${themed(data.corpsHtml)}${cta(data, '#FFDE00', INK)}${signature(data)}${citationBlock(data.citation, MUTED)}
    </td></tr>
    <tr><td align="center" class="gf-pad" style="padding:22px 24px;font-family:${SANS};font-size:12px;line-height:1.6;color:${MUTED};">${LEGAL}${footerLinks(data, MUTED)}</td></tr>`),

  annonce: data => page(data, '#ffffff', `
    <tr><td class="gf-card" style="font-size:0;line-height:0;">${fullImage('photo.jpg', 'Le Gertrude Festival', '16px')}</td></tr>
    <tr><td class="gf-pad" style="padding:34px 12px 8px;">
      <img src="${asset('logo-bleu.png')}" height="32" alt="Gertrude Festival" style="display:block;height:32px;border:0;margin:0 0 24px;">
      ${heading(data.titre || data.sujet, INK, 38)}
      ${themed(data.corpsHtml)}${cta(data, NAVY, '#ffffff')}${signature(data)}${citationBlock(data.citation, MUTED)}
    </td></tr>
    <tr><td class="gf-pad" style="padding:22px 12px;border-top:1px solid #e9eaee;font-family:${SANS};font-size:12px;line-height:1.6;color:${MUTED};">${LEGAL}${footerLinks(data, MUTED)}</td></tr>`),

  newsletter: data => page(data, '#FFDE00', `
    <tr><td align="center" style="padding:6px 24px 24px;"><img src="${asset('logo-bleu.png')}" height="52" alt="Gertrude Festival" style="display:block;height:52px;border:0;"></td></tr>
    <tr><td bgcolor="#ffffff" class="gf-card" style="background:#ffffff;border-radius:18px;overflow:hidden;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr><td style="font-size:0;line-height:0;">${fullImage('arches-newsletter.png', '', '18px 18px 0 0')}</td></tr>
        <tr><td class="gf-pad" style="padding:36px 44px 34px;">
          ${heading(data.titre || data.sujet, NAVY, 34)}
          ${themed(data.corpsHtml)}${cta(data, '#ED0980', '#ffffff')}${signature(data)}${citationBlock(data.citation, MUTED)}
        </td></tr>
      </table>
    </td></tr>
    <tr><td align="center" class="gf-pad" style="padding:22px 24px 6px;font-family:${SANS};font-size:12px;line-height:1.6;color:${INK};">${LEGAL}${footerLinks(data, INK)}</td></tr>`),

  partenaire: data => page(data, '#f5f5f7', `
    <tr><td bgcolor="#ffffff" class="gf-pad gf-card" style="background:#ffffff;padding:40px 52px 44px;border-radius:6px;border-top:5px solid ${NAVY};">
      <img src="${asset('logo-bleu.png')}" height="38" alt="Gertrude Festival" style="display:block;height:38px;border:0;margin:0 0 34px;">
      ${data.titre ? heading(data.titre, INK, 24) : ''}
      ${themed(data.corpsHtml)}${cta(data, NAVY, '#ffffff')}
      ${data.signature ? `<p style="margin:26px 0 0;font-family:${SERIF};font-size:17px;line-height:1.4;color:${INK};">${esc(data.signature.nom)}</p><p style="margin:2px 0 0;font-family:${SANS};font-size:13px;line-height:1.5;color:${MUTED};">${data.signature.fonction ? `${esc(data.signature.fonction)}, ` : ''}Gertrude Festival ASBL${data.signature.telephone ? ` · ${telLink(data.signature.telephone, MUTED)}` : ''}</p>${signatureMention(data.signature, MUTED)}` : ''}
      ${citationBlock(data.citation, MUTED)}
    </td></tr>
    <tr><td align="center" class="gf-pad" style="padding:20px 24px;font-family:${SANS};font-size:12px;line-height:1.6;color:${MUTED};">${LEGAL}<br><a href="mailto:info@gertrudefestival.be" style="color:${MUTED};">info@gertrudefestival.be</a> · <a href="https://www.gertrudefestival.be" style="color:${MUTED};">gertrudefestival.be</a>${footerLinks(data, MUTED)}</td></tr>`),
};

const exists = id => TEMPLATES.some(template => template.id === id);

// data : { sujet, corps (texte) ou corpsHtml (issu de cleanBody), citation, titre, bouton, lien, signature, footerHtml }
// « texte » : nom de la mise en page Classique pendant quelques heures, gardé pour les brouillons de cette période.
function render(templateId, data) {
  if (templateId === 'texte') templateId = 'classique';
  const corpsHtml = data.corpsHtml !== undefined ? data.corpsHtml : plainToBody(data.corps);
  return (RENDERERS[templateId] || RENDERERS.simple)({ ...data, corpsHtml });
}

const catalog = () => TEMPLATES.map(template => ({ ...template, apercu: render(template.id, SAMPLE) }));

module.exports = { TEMPLATES, exists, stripNotes, markNotes, render, catalog, cleanBody, bodyToText, signatureText, plainMessage };
