// Boîte mail partagée en IMAP : le serveur reste la source de vérité, rien n'est copié en base.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const sanitizeHtml = require('sanitize-html');
const MailComposer = require('nodemailer/lib/mail-composer');
const crypto = require('crypto');
const errorLog = require('./errorLog');

const DEFAULT_PER_PAGE = 50;
const MAX_MESSAGE_BYTES = 40 * 1024 * 1024;
const IDLE_CLOSE_MS = 120000;
const FOLDERS_TTL_MS = 30000;
const UNREAD_TTL_MS = 60000;
const SPECIAL = {
  inbox: { label: 'Reçus', order: 0 },
  drafts: { label: 'Brouillons', order: 1 },
  sent: { label: 'Envoyés', order: 2 },
  archive: { label: 'Archives', order: 3 },
  junk: { label: 'Indésirables', order: 4 },
  trash: { label: 'Corbeille', order: 5 },
};
const ROLE_BY_FLAG = { '\\Drafts': 'drafts', '\\Sent': 'sent', '\\Archive': 'archive', '\\Junk': 'junk', '\\Trash': 'trash' };
const ROLE_NAMES = {
  drafts: ['drafts', 'draft', 'brouillons'],
  sent: ['sent', 'sent messages', 'sent items', 'sent mail', 'envoyés', 'messages envoyés', 'éléments envoyés'],
  archive: ['archive', 'archives'],
  junk: ['junk', 'spam', 'junk e-mail', 'indésirables', 'courrier indésirable'],
  trash: ['trash', 'deleted messages', 'deleted items', 'bin', 'corbeille', 'éléments supprimés'],
};
const refused = message => Object.assign(new Error(message), { refused: true });

const defaultSettings = () => ({
  host: process.env.MAIL_IMAP_HOST || 'imap.mail.ovh.net',
  port: Number(process.env.MAIL_IMAP_PORT) || 993,
  secure: process.env.MAIL_IMAP_SECURE !== 'false',
  user: process.env.MAIL_USER || process.env.EMAIL_USER,
  pass: process.env.MAIL_PASS || process.env.EMAIL_PASS,
});

const cleanId = raw => String(raw || '').trim().replace(/^<|>$/g, '').toLowerCase();

// « Re : », « TR: », « AW: », « Fwd: » répétés ne changent pas le sujet d'une conversation.
function threadSubject(raw) {
  let subject = String(raw || '').trim();
  let previous;
  do {
    previous = subject;
    subject = subject.replace(/^(re|fwd?|tr|aw|sv|rv|réf|ref)\s*(\[\d+\])?\s*:\s*/i, '');
  } while (subject !== previous);
  return subject.toLowerCase().replace(/\s+/g, ' ');
}
const REPLY_PREFIX = /^\s*(re|aw|sv|rv|réf|ref)\s*(\[\d+\])?\s*:/i;

// Comme Gmail : deux messages se rejoignent par Message-ID, In-Reply-To ou References, à sujet égal,
// car certains logiciels recyclent ces en-têtes pour un sujet sans rapport. Sans lien exploitable,
// une réponse se rattache à un message que la boîte a envoyé à cette personne sous le même sujet.
function groupEntries(entries, own) {
  const parent = new Map();
  const find = key => {
    if (!parent.has(key)) parent.set(key, key);
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(key, root);
    return root;
  };
  const union = (a, b) => parent.set(find(a), find(b));
  const keys = new Map();
  entries.forEach((entry, position) => {
    const subject = threadSubject(entry.sujetBrut);
    const key = `${subject}|${entry.id || `solo:${position}`}`;
    keys.set(entry, key);
    find(key);
    entry.liens.forEach(link => union(key, `${subject}|${link}`));
    if (!subject) return;
    if (entry.expediteur === own) entry.vers.filter(to => to !== own).forEach(to => union(key, `peer|${subject}|${to}`));
    else if (REPLY_PREFIX.test(entry.sujetBrut)) union(key, `peer|${subject}|${entry.expediteur}`);
  });
  const byRoot = new Map();
  const byEntry = new Map();
  for (const entry of entries) {
    const root = find(keys.get(entry));
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(entry);
    byEntry.set(entry, byRoot.get(root));
  }
  return byEntry;
}

// Une instance par boîte : connexion et caches lui sont propres.
function createMailbox(settings = defaultSettings) {

  const isConfigured = () => {
    const { user, pass } = settings();
    return Boolean(user && pass);
  };
  const address = () => settings().user;

  let client = null;
  let connecting = null;
  let closeTimer = null;
  let foldersCache = null;
  let unreadCache = null;

  function scheduleClose() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      if (client) client.logout().catch(() => {});
      client = null;
    }, IDLE_CLOSE_MS);
    closeTimer.unref();
  }

  async function getClient() {
    if (client && client.usable) {
      scheduleClose();
      return client;
    }
    if (connecting) return connecting;
    const { host, port, secure, user, pass } = settings();
    const next = new ImapFlow({ host, port, secure, auth: { user, pass }, logger: false, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 120000 });
    next.on('error', () => {});
    next.on('close', () => { if (client === next) client = null; });
    connecting = next.connect().then(() => {
      client = next;
      scheduleClose();
      return next;
    }).catch(err => {
      errorLog.record('mail', `Connexion IMAP impossible : ${err.authenticationFailed ? 'identifiants refusés' : err.message}`, null);
      throw err;
    }).finally(() => { connecting = null; });
    return connecting;
  }

  async function withFolder(path, fn, readOnly = true) {
    const imap = await getClient();
    const lock = await imap.getMailboxLock(path, { readOnly });
    try {
      return await fn(imap);
    } finally {
      lock.release();
    }
  }

  const invalidate = () => { foldersCache = null; unreadCache = null; };

  // Sur OVH, tout est sous INBOX., parfois deux fois après une migration.
  function logicalSegments(path, delimiter) {
    const segments = path.split(delimiter);
    while (segments.length > 1 && segments[0].toUpperCase() === 'INBOX') segments.shift();
    return segments;
  }

  // Sans SPECIAL-USE, plusieurs dossiers peuvent prétendre au même rôle (restes de migration, clients
  // mail différents). On garde celui auquel la boîte est abonnée, puis celui du groupe le plus complet :
  // un critère comme le nombre de messages ferait changer le rôle en vidant la corbeille.
  function assignRoles(boxes) {
    const roles = new Map();
    const claims = [];
    for (const box of boxes) {
      const delimiter = box.delimiter || '.';
      if (box.path.toUpperCase() === 'INBOX') {
        roles.set(box.path, 'inbox');
      } else if (box.specialUseSource === 'extension' && ROLE_BY_FLAG[box.specialUse]) {
        claims.push({ box, role: ROLE_BY_FLAG[box.specialUse], declared: true });
      } else {
        const segments = logicalSegments(box.path, delimiter);
        const name = segments[0].toLocaleLowerCase('fr');
        const role = segments.length === 1 && Object.keys(ROLE_NAMES).find(key => ROLE_NAMES[key].includes(name));
        if (role) claims.push({ box, role, declared: false });
      }
    }
    const groupSize = claim => claims.filter(other => other.box.parentPath === claim.box.parentPath).length;
    const rank = claim => [claim.declared ? 1 : 0, claim.box.subscribed ? 1 : 0, groupSize(claim)];
    for (const role of Object.keys(ROLE_NAMES)) {
      const [best] = claims.filter(claim => claim.role === role).sort((a, b) => {
        const [ra, rb] = [rank(a), rank(b)];
        return rb[0] - ra[0] || rb[1] - ra[1] || rb[2] - ra[2] || a.box.path.localeCompare(b.box.path);
      });
      if (best) roles.set(best.box.path, role);
    }
    return roles;
  }

  async function listFolders() {
    if (foldersCache && Date.now() - foldersCache.at < FOLDERS_TTL_MS) return foldersCache.folders;
    const imap = await getClient();
    const boxes = (await imap.list({ statusQuery: { messages: true, unseen: true, uidNext: true, uidValidity: true } })).filter(box => !(box.flags && box.flags.has('\\NonExistent')));
    const roles = assignRoles(boxes);
    const paths = new Set(boxes.map(box => box.path));
    const folders = boxes.map(box => {
      const role = roles.get(box.path) || null;
      const delimiter = box.delimiter || '.';
      const segments = logicalSegments(box.path, delimiter);
      const parent = box.path.slice(0, Math.max(box.path.lastIndexOf(delimiter), 0));
      return {
        path: box.path,
        // « ^ » : séparateur d'un ancien client mail, conservé tel quel dans le nom du dossier.
        label: role ? SPECIAL[role].label : segments[segments.length - 1].replace(/\^/g, ' / '),
        role,
        parent: role || !paths.has(parent) || roles.get(parent) === 'inbox' ? null : parent,
        delimiter,
        selectable: !(box.flags && box.flags.has('\\Noselect')),
        order: role ? SPECIAL[role].order : 10,
        sortKey: role ? '' : segments.join('\u0000').toLocaleLowerCase('fr'),
        messages: box.status?.messages ?? 0,
        unseen: box.status?.unseen ?? 0,
        uidNext: Number(box.status?.uidNext) || 0,
        uidValidity: String(box.status?.uidValidity ?? ''),
      };
    }).sort((a, b) => a.order - b.order || a.sortKey.localeCompare(b.sortKey, 'fr', { numeric: true }));
    // Un parent non sélectionnable sans enfant affiché n'est qu'un reste de hiérarchie.
    const visible = folders.filter(folder => folder.selectable || folders.some(other => other.parent === folder.path));
    foldersCache = { at: Date.now(), folders: visible };
    return visible;
  }

  const folderByRole = async role => (await listFolders()).find(folder => folder.role === role) || null;

  async function unreadCount() {
    if (unreadCache && Date.now() - unreadCache.at < UNREAD_TTL_MS) return unreadCache.count;
    const imap = await getClient();
    const status = await imap.status('INBOX', { unseen: true });
    unreadCache = { at: Date.now(), count: status.unseen || 0 };
    return unreadCache.count;
  }

  const firstAddress = list => (list && list[0] ? { name: list[0].name || '', address: list[0].address || '' } : { name: '', address: '' });
  const addressLabel = list => (list || []).map(item => item.name || item.address).filter(Boolean).join(', ');

  function hasAttachment(node) {
    if (!node) return false;
    if (node.disposition === 'attachment') return true;
    return (node.childNodes || []).some(hasAttachment);
  }

  // La date d'un email vient de l'expéditeur : illisible ou absente, elle ne doit pas bloquer tout un dossier.
  function isoDate(...candidates) {
    for (const value of candidates) {
      const date = value ? new Date(value) : null;
      if (date && !Number.isNaN(date.getTime())) return date.toISOString();
    }
    return new Date().toISOString();
  }

  // Identifiant stable d'un message. Sans Message-ID (rare), une empreinte de l'enveloppe en tient lieu.
  function messageKey(envelope = {}) {
    const id = String(envelope.messageId || '').trim().replace(/^<|>$/g, '').toLowerCase();
    if (id) return id;
    const from = firstAddress(envelope.from).address;
    const stamp = String(envelope.date instanceof Date ? envelope.date.getTime() : envelope.date || '');
    return `sha:${crypto.createHash('sha256').update(`${from}|${stamp}|${envelope.subject || ''}`).digest('hex')}`;
  }

  function summarize(message) {
    const envelope = message.envelope || {};
    return {
      uid: message.uid,
      cle: messageKey(envelope),
      sujet: envelope.subject || '(sans objet)',
      de: firstAddress(envelope.from),
      a: addressLabel(envelope.to),
      date: isoDate(envelope.date, message.internalDate),
      lu: message.flags.has('\\Seen'),
      suivi: message.flags.has('\\Flagged'),
      repondu: message.flags.has('\\Answered'),
      pieceJointe: hasAttachment(message.bodyStructure),
    };
  }

  const FETCH_FIELDS = { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true };

  async function listMessages(path, { page = 1, q = '', perPage = DEFAULT_PER_PAGE } = {}) {
    return withFolder(path, async imap => {
      const items = [];
      let total;
      if (q) {
        const uids = await imap.search({ or: [{ subject: q }, { from: q }, { to: q }, { body: q }] }, { uid: true }) || [];
        total = uids.length;
        const pageUids = [...uids].sort((a, b) => b - a).slice((page - 1) * perPage, page * perPage);
        if (pageUids.length) {
          for await (const message of imap.fetch(pageUids.join(','), FETCH_FIELDS, { uid: true })) items.push(summarize(message));
        }
      } else {
        total = imap.mailbox.exists;
        const last = total - (page - 1) * perPage;
        if (last > 0) {
          const first = Math.max(last - perPage + 1, 1);
          for await (const message of imap.fetch(`${first}:${last}`, FETCH_FIELDS)) items.push(summarize(message));
        }
      }
      items.sort((a, b) => b.uid - a.uid);
      return { items, total, page, perPage };
    });
  }

  // Le message est affiché dans un iframe isolé ; ce nettoyage reste la première barrière.
  function sanitize(html, allowRemote) {
    let hasRemote = false;
    const clean = sanitizeHtml(html, {
      allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'center', 'font', 'h1', 'h2', 'u', 's', 'del', 'ins', 'tfoot']),
      allowedAttributes: {
        '*': ['class', 'id', 'style', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'dir', 'lang', 'title', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'face', 'size'],
        a: ['href', 'target', 'rel', 'name'],
        blockquote: ['type', 'cite'],
        img: ['src', 'alt', 'width', 'height', 'style'],
      },
      allowedSchemes: ['http', 'https', 'mailto', 'tel'],
      allowedSchemesByTag: { img: ['http', 'https', 'data'] },
      allowProtocolRelative: false,
      transformTags: {
        a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
        img: (tagName, attribs) => {
          const src = attribs.src || '';
          if (/^data:/i.test(src)) {
            return { tagName, attribs: /^data:image\/(png|jpe?g|gif|webp);/i.test(src) ? attribs : { ...attribs, src: '' } };
          }
          if (/^https?:/i.test(src) && !allowRemote) {
            hasRemote = true;
            return { tagName, attribs: { alt: attribs.alt || '', width: attribs.width || '', height: attribs.height || '' } };
          }
          if (/^https?:/i.test(src)) hasRemote = true;
          return { tagName, attribs };
        },
      },
    });
    return { html: clean, hasRemote };
  }

  const addressList = field => (field ? (field.value || []) : []).map(item => ({ name: item.name || '', address: item.address || '' }));

  async function parseSource(path, uid) {
    return withFolder(path, async imap => {
      const message = await imap.fetchOne(String(uid), { uid: true, flags: true, envelope: true, source: true, size: true }, { uid: true });
      if (!message) return null;
      if (message.size > MAX_MESSAGE_BYTES) throw Object.assign(new Error('Message trop volumineux pour être affiché.'), { tooLarge: true });
      return { message, parsed: await simpleParser(message.source, { skipImageLinks: false }) };
    });
  }

  // Source d'un brouillon créé ici : éditeur, design et citation survivent à la réouverture.
  const DRAFT_SOURCE = '.gf-brouillon.json';
  const isDraftSource = attachment => attachment.filename === DRAFT_SOURCE;

  function readDraftSource(parsed) {
    const part = parsed.attachments.find(isDraftSource);
    if (!part) return null;
    try {
      return JSON.parse(part.content.toString('utf8'));
    } catch {
      return null;
    }
  }

  async function getMessage(path, uid, { allowRemote = false } = {}) {
    const found = await parseSource(path, uid);
    if (!found) return null;
    const { message, parsed } = found;
    const body = parsed.html ? sanitize(parsed.html, allowRemote) : { html: null, hasRemote: false };
    const references = parsed.references ? [].concat(parsed.references) : [];
    return {
      uid: Number(uid),
      cle: messageKey(message.envelope),
      sujet: parsed.subject || '(sans objet)',
      de: addressList(parsed.from)[0] || { name: '', address: '' },
      a: addressList(parsed.to),
      cc: addressList(parsed.cc),
      cci: addressList(parsed.bcc),
      repondreA: addressList(parsed.replyTo)[0] || null,
      date: isoDate(parsed.date, message.envelope && message.envelope.date),
      messageId: parsed.messageId || null,
      references,
      html: body.html,
      imagesBloquees: body.hasRemote && !allowRemote,
      texte: parsed.text || '',
      auteur: parsed.headers.get('x-gf-auteur') || null,
      gabarit: parsed.headers.get('x-gf-gabarit') || null,
      lu: message.flags.has('\\Seen'),
      suivi: message.flags.has('\\Flagged'),
      repondu: message.flags.has('\\Answered'),
      pieces: parsed.attachments.map((attachment, index) => ({ index, nom: attachment.filename || `piece-${index + 1}`, taille: attachment.size, type: attachment.contentType, inline: Boolean(attachment.related) }))
        .filter(attachment => !attachment.inline && attachment.nom !== DRAFT_SOURCE),
      brouillon: readDraftSource(parsed),
    };
  }

  async function messageSnapshot(path, uid) {
    return withFolder(path, async imap => {
      const message = await imap.fetchOne(String(uid), { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true });
      return message ? { ...summarize(message), dossier: path } : null;
    });
  }

  // Le suivi garde un emplacement connu, parfois périmé (déplacement depuis le webmail) :
  // on le tente d'abord, puis on parcourt la boîte par Message-ID.
  async function locateMessage(key, known) {
    const folders = (await listFolders()).filter(folder => folder.selectable);
    const paths = folders.map(folder => folder.path);
    const order = known && paths.includes(known.dossier) ? [known.dossier, ...paths.filter(path => path !== known.dossier)] : paths;
    const sansId = key.startsWith('sha:');
    const criteria = sansId
      ? { ...(known && known.sujet && known.sujet !== '(sans objet)' ? { subject: known.sujet } : {}), ...(known && known.expediteur_email ? { from: known.expediteur_email } : {}) }
      : { header: { 'message-id': `<${key}>` } };
    if (!Object.keys(criteria).length) return null;
    let failure = null;
    for (const path of order) {
      try {
        const uids = await withFolder(path, imap => imap.search(criteria, { uid: true }));
        for (const uid of (uids || []).sort((x, y) => y - x)) {
          // Sans Message-ID, la recherche ne fait que réduire les candidats : l'empreinte tranche.
          if (!sansId || (await messageSnapshot(path, uid))?.cle === key) return { dossier: path, uid };
        }
      } catch (err) {
        failure = err;
      }
    }
    // Un dossier illisible ne prouve pas que le message a disparu : le suivi ne doit pas être effacé.
    if (failure) throw failure;
    return null;
  }

  async function getAttachment(path, uid, index) {
    const found = await parseSource(path, uid);
    if (!found) return null;
    return found.parsed.attachments[index] || null;
  }

  async function getAttachmentsByIndex(path, uid, indexes) {
    const found = await parseSource(path, uid);
    if (!found) return [];
    return found.parsed.attachments.filter((attachment, index) => indexes.includes(index) && !isDraftSource(attachment));
  }

  async function setFlag(path, uid, flag, enabled) {
    await withFolder(path, async imap => {
      if (enabled) await imap.messageFlagsAdd(String(uid), [flag], { uid: true });
      else await imap.messageFlagsRemove(String(uid), [flag], { uid: true });
    }, false);
    invalidate();
  }

  async function moveMessage(path, uid, target) {
    const moved = await withFolder(path, imap => imap.messageMove(String(uid), target, { uid: true }), false);
    invalidate();
    return moved;
  }

  async function deleteMessage(path, uid) {
    await withFolder(path, imap => imap.messageDelete(String(uid), { uid: true }), false);
    invalidate();
  }

  async function ensureFolder(role, fallbackName) {
    const existing = await folderByRole(role);
    if (existing) return existing.path;
    const imap = await getClient();
    const created = await imap.mailboxCreate(fallbackName).catch(err => {
      if (err.mailboxExists || /exist/i.test(err.responseText || err.message)) return { path: fallbackName };
      throw err;
    });
    invalidate();
    return created.path;
  }

  const descendantsOf = (folders, folder) => folders.filter(item => item.path.startsWith(`${folder.path}${folder.delimiter}`));
  const FORBIDDEN_NAME = /[\u0000-\u001f\u007f*%\\]/;

  function checkName(rawName, delimiter) {
    const name = String(rawName == null ? '' : rawName).trim();
    if (!name) throw refused('Nom du dossier manquant.');
    if (name.length > 80) throw refused('Nom trop long : 80 caractères maximum.');
    if (FORBIDDEN_NAME.test(name)) throw refused('Ce nom contient un caractère non accepté.');
    if (name.includes(delimiter)) throw refused(`Le caractère « ${delimiter} » n'est pas accepté dans un nom de dossier.`);
    if (name.toUpperCase() === 'INBOX' || Object.values(ROLE_NAMES).flat().includes(name.toLocaleLowerCase('fr'))) throw refused('Ce nom est réservé à un dossier de la boîte.');
    return name;
  }

  function checkFree(folders, parent, name) {
    const taken = folders.some(item => item.parent === (parent ? parent.path : null) && !item.role && item.label.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr'));
    if (taken) throw refused('Un dossier porte déjà ce nom à cet emplacement.');
  }

  // Sans parent, imapflow place le dossier au premier niveau de la boîte, préfixe compris.
  const childPath = (parent, name) => (parent ? `${parent.path}${parent.delimiter}${name}` : name);

  async function createFolder(rawName, parentPath) {
    const folders = await listFolders();
    const parent = parentPath ? folders.find(item => item.path === parentPath) : null;
    if (parentPath && (!parent || parent.role)) throw refused('Emplacement invalide.');
    const name = checkName(rawName, parent ? parent.delimiter : (folders[0] || {}).delimiter || '.');
    checkFree(folders, parent, name);
    const imap = await getClient();
    const created = await imap.mailboxCreate(childPath(parent, name));
    invalidate();
    return created.path;
  }

  // RENAME emporte les sous-dossiers ; l'abonnement suit, sinon le webmail ne les afficherait plus.
  async function relocate(folders, folder, newPath) {
    const imap = await getClient();
    const tree = [folder, ...descendantsOf(folders, folder)];
    const renamed = await imap.mailboxRename(folder.path, newPath);
    for (const item of tree) {
      await imap.mailboxUnsubscribe(item.path).catch(() => {});
      await imap.mailboxSubscribe(`${renamed.newPath}${item.path.slice(folder.path.length)}`).catch(() => {});
    }
    invalidate();
    return renamed.newPath;
  }

  function ownedFolder(folders, path) {
    const folder = folders.find(item => item.path === path);
    if (!folder) throw refused('Dossier introuvable.');
    if (folder.role) throw refused('Ce dossier appartient à la boîte et ne peut pas être modifié.');
    return folder;
  }

  async function renameFolder(path, rawName) {
    const folders = await listFolders();
    const folder = ownedFolder(folders, path);
    const name = checkName(rawName, folder.delimiter);
    if (name === folder.label) return path;
    const parent = folder.parent ? folders.find(item => item.path === folder.parent) : null;
    checkFree(folders.filter(item => item.path !== path), parent, name);
    return relocate(folders, folder, `${path.slice(0, path.lastIndexOf(folder.delimiter) + 1)}${name}`);
  }

  async function moveFolder(path, parentPath) {
    const folders = await listFolders();
    const folder = ownedFolder(folders, path);
    const parent = parentPath ? folders.find(item => item.path === parentPath) : null;
    if (parentPath && (!parent || parent.role)) throw refused('Emplacement invalide.');
    if (parent && (parent.path === path || descendantsOf(folders, folder).includes(parent))) throw refused('Un dossier ne peut pas être placé dans lui-même.');
    if ((folder.parent || null) === (parent ? parent.path : null)) return path;
    const name = path.slice(path.lastIndexOf(folder.delimiter) + 1);
    checkFree(folders, parent, folder.label);
    return relocate(folders, folder, childPath(parent, name));
  }

  // Les messages passent d'abord en corbeille : si une étape échoue, rien n'est perdu.
  async function deleteFolder(path) {
    const folders = await listFolders();
    const folder = ownedFolder(folders, path);
    const tree = [...descendantsOf(folders, folder), folder].sort((a, b) => b.path.length - a.path.length);
    if (tree.some(item => item.role)) throw refused('Ce dossier contient un dossier de la boîte.');
    const trash = await ensureFolder('trash', 'Trash');
    const imap = await getClient();
    let moved = 0;
    try {
      for (const item of tree) {
        if (item.selectable) {
          moved += await withFolder(item.path, async client => {
            const count = client.mailbox.exists;
            if (count) await client.messageMove('1:*', trash);
            return count;
          }, false);
        }
        await imap.mailboxUnsubscribe(item.path).catch(() => {});
        await imap.mailboxDelete(item.path);
      }
    } finally {
      invalidate();
    }
    return { moved, trash };
  }

  async function emptyFolder(path) {
    const folder = (await listFolders()).find(item => item.path === path);
    if (!folder || !['trash', 'junk'].includes(folder.role)) throw refused('Seuls la corbeille et les indésirables peuvent être vidés.');
    const keys = await withFolder(path, async imap => {
      if (!imap.mailbox.exists) return [];
      const found = [];
      for await (const message of imap.fetch('1:*', { envelope: true })) found.push(messageKey(message.envelope));
      await imap.messageDelete('1:*');
      return found;
    }, false);
    invalidate();
    return keys;
  }

  async function markFolderRead(path) {
    await withFolder(path, async imap => {
      if (imap.mailbox.exists) await imap.messageFlagsAdd('1:*', ['\\Seen']);
    }, false);
    invalidate();
  }

  function buildRaw(mail) {
    return new Promise((resolve, reject) => {
      const node = new MailComposer(mail).compile();
      // La copie reste interne : la copie cachée doit y figurer pour rester visible et reprise des brouillons.
      node.keepBcc = true;
      node.build((err, message) => (err ? reject(err) : resolve(message)));
    });
  }

  // L'envoi passe par Brevo : sans cette copie, le message n'apparaîtrait pas dans la boîte.
  async function appendSent(mail) {
    const target = await ensureFolder('sent', 'Sent');
    const imap = await getClient();
    await imap.append(target, await buildRaw(mail), ['\\Seen']);
    invalidate();
  }

  async function saveDraft(mail, previousUid) {
    const target = await ensureFolder('drafts', 'Drafts');
    const imap = await getClient();
    const saved = await imap.append(target, await buildRaw(mail), ['\\Draft', '\\Seen']);
    if (previousUid) await deleteMessage(target, previousUid).catch(() => {});
    invalidate();
    const uid = saved && saved.uid ? saved.uid : null;
    const reread = uid ? await getMessage(target, uid) : null;
    return { path: target, uid, pieces: reread ? reread.pieces : [] };
  }

  // Conversations. Une conversation traverse les dossiers (reçus, envoyés, classés) et IMAP ne sait pas
  // les regrouper ainsi : un index des en-têtes reste en mémoire et se met à jour par différence.
  const index = new Map();
  let indexVersion = 0;
  let syncing = null;
  let groupsCache = null;

  function toEntry(message, path) {
    const envelope = message.envelope || {};
    const references = (message.headers ? message.headers.toString() : '').match(/<[^<>\s]+>/g) || [];
    return {
      ...summarize(message),
      dossier: path,
      sujetBrut: envelope.subject || '',
      id: cleanId(envelope.messageId),
      liens: [...references, envelope.inReplyTo].map(cleanId).filter(Boolean),
      expediteur: firstAddress(envelope.from).address.toLowerCase(),
      vers: (envelope.to || []).map(item => String(item.address || '').toLowerCase()).filter(Boolean),
    };
  }

  const INDEX_FIELDS = { ...FETCH_FIELDS, headers: ['references'] };

  async function refreshFlags(imap, known) {
    if (!imap.mailbox.exists) return;
    for await (const message of imap.fetch('1:*', { uid: true, flags: true })) {
      const entry = known.entries.get(message.uid);
      if (!entry) continue;
      entry.lu = message.flags.has('\\Seen');
      entry.suivi = message.flags.has('\\Flagged');
      entry.repondu = message.flags.has('\\Answered');
    }
  }

  async function scanFolder(folder) {
    let known = index.get(folder.path);
    if (!known || known.uidValidity !== folder.uidValidity) {
      known = { uidValidity: folder.uidValidity, uidNext: 1, entries: new Map() };
      index.set(folder.path, known);
    }
    const unchanged = known.uidNext === folder.uidNext && known.entries.size === folder.messages && known.unseen === folder.unseen;
    if (unchanged && folder.uidNext) return;
    await withFolder(folder.path, async imap => {
      if (folder.messages && (!folder.uidNext || folder.uidNext > known.uidNext)) {
        for await (const message of imap.fetch(`${known.uidNext}:*`, INDEX_FIELDS, { uid: true })) {
          if (message.uid >= known.uidNext) known.entries.set(message.uid, toEntry(message, folder.path));
        }
      }
      if (known.entries.size !== folder.messages) {
        const uids = new Set(folder.messages ? await imap.search({ all: true }, { uid: true }) || [] : []);
        for (const uid of known.entries.keys()) if (!uids.has(uid)) known.entries.delete(uid);
      }
      if (known.unseen !== folder.unseen) await refreshFlags(imap, known);
    });
    known.uidNext = folder.uidNext;
    known.unseen = folder.unseen;
    indexVersion += 1;
  }

  // Un dossier illisible garde son dernier état : il ne doit pas priver les autres de leurs conversations.
  async function syncAll() {
    const folders = (await listFolders()).filter(folder => folder.selectable);
    const paths = new Set(folders.map(folder => folder.path));
    for (const path of index.keys()) {
      if (!paths.has(path)) {
        index.delete(path);
        indexVersion += 1;
      }
    }
    for (const folder of folders) {
      try {
        await scanFolder(folder);
      } catch (err) {
        errorLog.record('mail', `Index du dossier impossible : ${err.message}`, null);
      }
    }
    return folders;
  }

  function sync() {
    if (!syncing) syncing = syncAll().finally(() => { syncing = null; });
    return syncing;
  }

  const roleOf = (folders, path) => (folders.find(folder => folder.path === path) || {}).role || null;

  // Corbeille et indésirables restent à part : leur contenu n'entre pas dans les conversations.
  function globalGroups(folders) {
    if (groupsCache && groupsCache.version === indexVersion) return groupsCache.byEntry;
    const excluded = new Set(folders.filter(folder => ['trash', 'junk', 'drafts'].includes(folder.role)).map(folder => folder.path));
    const entries = [...index.entries()].filter(([path]) => !excluded.has(path)).flatMap(([, known]) => [...known.entries.values()]);
    const byEntry = groupEntries(entries, address().toLowerCase());
    groupsCache = { version: indexVersion, byEntry };
    return byEntry;
  }

  function groupsFor(folders, path) {
    if (['trash', 'junk'].includes(roleOf(folders, path))) {
      return groupEntries([...(index.get(path)?.entries.values() || [])], address().toLowerCase());
    }
    return globalGroups(folders);
  }

  // Un même email peut exister dans deux dossiers : il ne compte qu'une fois, de préférence dans le dossier affiché.
  function distinctMembers(group, path) {
    const seen = new Map();
    for (const entry of group) {
      const current = seen.get(entry.cle);
      if (!current || (entry.dossier === path && current.dossier !== path)) seen.set(entry.cle, entry);
    }
    return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date) || a.uid - b.uid);
  }

  function conversationRow(group, path) {
    const own = address().toLowerCase();
    const members = distinctMembers(group, path);
    const visible = members.filter(entry => entry.dossier === path);
    const last = visible[visible.length - 1];
    const received = members.filter(entry => entry.expediteur !== own);
    const names = [];
    for (const entry of members) {
      const name = entry.expediteur === own ? 'Nous' : (entry.de.name || entry.de.address || 'Expéditeur inconnu');
      if (!names.includes(name)) names.push(name);
    }
    return {
      uid: last.uid,
      dossier: path,
      cle: last.cle,
      de: last.de,
      a: last.a,
      date: last.date,
      sujet: members[0].sujet,
      nombre: members.length,
      participants: names,
      lu: visible.every(entry => entry.lu),
      suivi: members.some(entry => entry.suivi),
      repondu: members.some(entry => entry.repondu || entry.expediteur === own),
      pieceJointe: members.some(entry => entry.pieceJointe),
      cles: members.map(entry => entry.cle),
      membres: members.map(entry => ({ dossier: entry.dossier, uid: entry.uid })),
      dernierRecu: received.length ? received[received.length - 1].date : null,
    };
  }

  // epingles : clés épinglées ; leurs conversations passent en tête, avant le tri par date.
  async function listConversations(path, { page = 1, q = '', perPage = DEFAULT_PER_PAGE, epingles = new Set() } = {}) {
    const folders = await sync();
    if (roleOf(folders, path) === 'drafts') {
      const drafts = await listMessages(path, { page, q, perPage });
      drafts.items.forEach(item => {
        Object.assign(item, { nombre: 1, dossier: path, cles: [item.cle], membres: [{ dossier: path, uid: item.uid }] });
      });
      return drafts;
    }
    const known = index.get(path);
    if (!known) return { items: [], total: 0, page, perPage };
    await withFolder(path, imap => refreshFlags(imap, known));
    const groups = groupsFor(folders, path);
    let entries = [...known.entries.values()];
    if (q) {
      const uids = new Set(await withFolder(path, imap => imap.search({ or: [{ subject: q }, { from: q }, { to: q }, { body: q }] }, { uid: true })) || []);
      entries = entries.filter(entry => uids.has(entry.uid));
    }
    const distinct = [...new Set(entries.map(entry => groups.get(entry)).filter(Boolean))];
    const rows = distinct.map(group => conversationRow(group, path));
    rows.forEach(row => { row.epingle = row.cles.some(cle => epingles.has(cle)); });
    rows.sort((a, b) => (b.epingle - a.epingle) || b.date.localeCompare(a.date) || b.uid - a.uid);
    return { items: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage };
  }

  // Les messages sont listés sans leur corps : chacun se charge ensuite par getMessage.
  async function getConversation(path, uid) {
    let folders = await sync();
    let entry = index.get(path)?.entries.get(uid);
    if (!entry) {
      foldersCache = null;
      folders = await sync();
      entry = index.get(path)?.entries.get(uid);
    }
    if (!entry) return null;
    const group = groupsFor(folders, path).get(entry) || [entry];
    const members = distinctMembers(group, path);
    const own = address().toLowerCase();
    const received = members.filter(item => item.expediteur !== own);
    return {
      sujet: members[0].sujet,
      cles: members.map(item => item.cle),
      dernierRecu: received.length ? received[received.length - 1].date : null,
      messages: members.map(item => ({
        cle: item.cle, dossier: item.dossier, uid: item.uid, sujet: item.sujet, de: item.de, a: item.a, date: item.date,
        lu: item.lu, suivi: item.suivi, repondu: item.repondu, pieceJointe: item.pieceJointe, expedie: item.expediteur === own,
        role: roleOf(folders, item.dossier),
      })),
    };
  }

  function close() {
    clearTimeout(closeTimer);
    if (client) client.logout().catch(() => {});
    client = null;
  }

  return {
    isConfigured, address, listFolders, folderByRole, unreadCount, listMessages, getMessage, getAttachment, getAttachmentsByIndex, DRAFT_SOURCE,
    setFlag, moveMessage, deleteMessage, appendSent, saveDraft,
    listConversations, getConversation, createFolder, renameFolder, moveFolder, deleteFolder, emptyFolder, markFolderRead, messageSnapshot, locateMessage,
    close, settings,
  };
}

const principal = createMailbox();

module.exports = { ...principal, create: createMailbox };
