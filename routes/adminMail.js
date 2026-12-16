const express   = require('express');
const multer    = require('multer');
const crypto    = require('crypto');
const router    = express.Router();
const db        = require('../app');
const isAdmin   = require('../middlewares/isAdmin');
const auditLog  = require('../utils/auditLog');
const sendEmail = require('../utils/sendEmail');
const mailbox   = require('../utils/mailbox');
const templates = require('../utils/mailTemplates');
const mailPrefs = require('../utils/mailPrefs');
const gestion   = require('../utils/mailGestion');
const campaigns = require('../utils/campaigns');
const accounts  = require('../utils/mailAccounts');
const editions  = require('../utils/editions');
const outgoing  = require('../utils/mailOutgoing');
const differe   = require('../utils/mailDiffere');

const { MAX_ATTACHMENT_BYTES, MAX_RECIPIENTS, EMAIL_RE, displayName, parseRecipients, composeFields, renderMail, plainText, headersFor, composerMail } = outgoing;
const keptAttachments = (req, body) => outgoing.keptAttachments(req.mailbox, body);

const baseUrl = () => process.env.BASE_URL || 'https://www.gertrudefestival.be';

const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 10 } });
function uploadFiles(req, res, next) {
  upload.array('pieces', 10)(req, res, err => {
    if (!err) return next();
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Pièce jointe trop lourde : 10 Mo maximum au total.' : 'Envoi du fichier impossible.' });
  });
}

const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, req.compteId && req.compte ? `[${req.compte.adresse}] ${details}` : details);
const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

// La boîte est portée par chaque requête, jamais par la session : un onglet resté sur une boîte
// ne doit pas agir sur celle choisie dans un autre.
router.use((req, res, next) => {
  req.compteId = Math.max(parseInt(req.query.compte, 10) || 0, 0);
  next();
});

async function requireMailbox(req, res, next) {
  try {
    const account = await accounts.resolve(req.compteId);
    if (!account) return res.status(404).json({ error: 'Boîte introuvable.' });
    if (!account.box.isConfigured()) return res.status(503).json({ error: 'Messagerie non configurée.' });
    req.compte = account;
    req.mailbox = account.box;
    next();
  } catch (err) {
    fail(res, err, 'Boîte inaccessible.');
  }
}

// Les envois groupés portent l'identité du festival : ils partent seulement de la boîte principale.
function requirePrincipal(req, res, next) {
  if (!req.compteId) return next();
  res.status(400).json({ error: 'Les envois groupés partent de la boîte principale.' });
}

// Une panne du serveur de messagerie ne doit ni exposer de détail, ni passer pour une erreur de saisie.
function fail(res, err, fallback) {
  if (err.conflict) return res.status(409).json({ error: err.message });
  if (err.tooLarge) return res.status(413).json({ error: err.message });
  if (err.refused) return res.status(400).json({ error: err.message });
  console.error('❌ Messagerie:', err.message);
  res.status(502).json({ error: fallback });
}

const uidOf = req => {
  const uid = Number(req.params.uid);
  return Number.isInteger(uid) && uid > 0 ? uid : null;
};

async function keepFolderColors(req, from, to) {
  if (from === to) return;
  const { delimiter } = (await req.mailbox.listFolders()).find(item => item.path === to) || {};
  await gestion.moveFolderColors(from, to, delimiter || '.', req.compteId);
}

async function folderOf(req, res, raw) {
  const path = String(raw || 'INBOX');
  const folder = (await req.mailbox.listFolders()).find(item => item.path === path && item.selectable);
  if (!folder) {
    res.status(404).json({ error: 'Dossier introuvable.' });
    return null;
  }
  return folder;
}

router.get('/', isAdmin, async (req, res, next) => {
  let prefs;
  let comptes;
  try {
    [prefs, comptes] = await Promise.all([mailPrefs.load(req.user.id), accounts.list()]);
  } catch (err) {
    return next(err);
  }
  res.render('mail.hbs', {
    prefs,
    comptes,
    nomParDefaut: displayName(req.user),
    hideNav: true,
    noIndex: true,
    pageTitle: 'Messagerie',
    configured: mailbox.isConfigured(),
    themeLock: { toujours: 'dark', jamais: 'light' }[prefs.sombre] || null,
    adresse: mailbox.address(),
    gabarits: templates.TEMPLATES,
  });
});

router.get('/api/gabarits', isAdmin, (req, res) => res.json(templates.catalog()));

// Suggestions de destinataires : fiches sponsors et comptes, sans passer par la boîte mail.
router.get('/api/contacts', isAdmin, async (req, res) => {
  const q = text(req.query.q, 80);
  if (q.length < 2) return res.json([]);
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  try {
    const { rows } = await db.query(
      `SELECT nom, email, detail FROM (
         SELECT COALESCE(NULLIF(f.contact_nom, ''), f.nom) AS nom, f.contact_email AS email, f.nom AS detail, 0 AS rang
           FROM sponsor_fiches f
          WHERE f.contact_email IS NOT NULL AND (f.nom ILIKE $1 OR f.contact_nom ILIKE $1 OR f.contact_email ILIKE $1)
         UNION ALL
         SELECT COALESCE(NULLIF(u.full_name, ''), u.username), u.email, CASE WHEN u.role <> 'user' THEN 'Équipe' END, CASE WHEN u.role <> 'user' THEN 1 ELSE 2 END
           FROM users u
          WHERE u.full_name ILIKE $1 OR u.username ILIKE $1 OR u.email ILIKE $1
       ) contacts ORDER BY rang, nom LIMIT 8`,
      [pattern]
    );
    const seen = new Set();
    const contacts = rows.filter(row => {
      const key = row.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const groups = req.compteId ? [] : await campaigns.groupes(editions.current().id, q);
    res.json([...groups.map(group => ({ groupe: group.id, nom: group.nom, total: group.total })), ...contacts]);
  } catch (err) {
    console.error('❌ Contacts messagerie:', err.message);
    res.json([]);
  }
});

router.get('/api/preferences', isAdmin, async (req, res, next) => {
  try {
    res.json(await mailPrefs.load(req.user.id));
  } catch (err) { next(err); }
});

router.post('/api/preferences', isAdmin, async (req, res) => {
  try {
    const prefs = await mailPrefs.save(req.user.id, req.body || {});
    audit(req, 'mail_prefs', 'Réglages de la messagerie modifiés');
    res.json(prefs);
  } catch (err) {
    console.error('❌ Réglages messagerie:', err.message);
    res.status(500).json({ error: 'Enregistrement impossible.' });
  }
});

router.post('/apercu', isAdmin, async (req, res) => {
  const fields = await composeFields(req.body || {}, req.user);
  const empty = !templates.bodyToText(fields.corpsHtml);
  const shown = empty ? { ...fields, corpsHtml: '<p>Le message apparaîtra ici.</p>' } : fields;
  res.json({ html: campaigns.groupById(req.body?.groupe) ? campaigns.renderCampaign(shown) : renderMail(shown) });
});

router.get('/api/comptes', isAdmin, async (req, res) => {
  try {
    res.json(await accounts.withUnread());
  } catch (err) {
    fail(res, err, 'Chargement des boîtes impossible.');
  }
});

router.post('/api/comptes', isAdmin, async (req, res) => {
  try {
    const id = await accounts.add(req.body || {});
    audit(req, 'mail_compte_ajout', `Boîte ${String(req.body.adresse).trim().toLowerCase()}`);
    res.json({ ok: true, id });
  } catch (err) {
    fail(res, err, 'Ajout de la boîte impossible.');
  }
});

router.post('/api/comptes/:id', isAdmin, async (req, res) => {
  try {
    await accounts.update(Number(req.params.id) || 0, req.body || {});
    audit(req, 'mail_compte_modif', `Boîte ${req.params.id}${req.body?.motDePasse ? ', mot de passe remplacé' : ''}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Modification de la boîte impossible.');
  }
});

router.post('/api/comptes/:id/supprimer', isAdmin, async (req, res) => {
  try {
    const adresse = await accounts.remove(Number(req.params.id) || 0);
    audit(req, 'mail_compte_retrait', `Boîte ${adresse} retirée du panel`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Retrait de la boîte impossible.');
  }
});

router.get('/api/non-lus', isAdmin, async (req, res) => {
  try {
    const list = await accounts.withUnread();
    res.json({ count: list.reduce((sum, account) => sum + account.nonLus, 0) });
  } catch {
    res.json({ count: 0 });
  }
});

router.get('/api/dossiers', isAdmin, requireMailbox, async (req, res) => {
  try {
    const [dossiers, couleurs] = await Promise.all([req.mailbox.listFolders(), gestion.folderColors(req.compteId)]);
    res.json({ dossiers: dossiers.map(folder => ({ ...folder, couleur: couleurs.get(folder.path) || null })), adresse: mailbox.address() });
  } catch (err) {
    fail(res, err, 'Connexion à la boîte mail impossible.');
  }
});

router.post('/api/dossiers', isAdmin, requireMailbox, async (req, res) => {
  try {
    const path = await req.mailbox.createFolder(req.body?.nom, req.body?.parent ? String(req.body.parent) : null);
    audit(req, 'mail_folder_create', `Dossier ${path}`);
    res.json({ ok: true, path });
  } catch (err) {
    fail(res, err, 'Création du dossier impossible.');
  }
});

router.post('/api/dossiers/couleur', isAdmin, requireMailbox, async (req, res) => {
  try {
    const folder = (await req.mailbox.listFolders()).find(item => item.path === String(req.body?.dossier || ''));
    if (!folder) return res.status(404).json({ error: 'Dossier introuvable.' });
    await gestion.setFolderColor(folder.path, req.body?.couleur || null, req.compteId);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Enregistrement de la couleur impossible.');
  }
});

router.post('/api/dossiers/renommer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const path = String(req.body?.dossier || '');
    const renamed = await req.mailbox.renameFolder(path, req.body?.nom);
    await keepFolderColors(req, path, renamed);
    audit(req, 'mail_folder_rename', `Dossier ${path} renommé ${renamed}`);
    res.json({ ok: true, path: renamed });
  } catch (err) {
    fail(res, err, 'Renommage du dossier impossible.');
  }
});

router.post('/api/dossiers/deplacer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const path = String(req.body?.dossier || '');
    const moved = await req.mailbox.moveFolder(path, req.body?.parent ? String(req.body.parent) : null);
    await keepFolderColors(req, path, moved);
    audit(req, 'mail_folder_move', `Dossier ${path} déplacé vers ${moved}`);
    res.json({ ok: true, path: moved });
  } catch (err) {
    fail(res, err, 'Déplacement du dossier impossible.');
  }
});

router.post('/api/dossiers/supprimer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const path = String(req.body?.dossier || '');
    if (req.body?.confirme !== true) return res.status(400).json({ error: 'Suppression non confirmée.' });
    const { delimiter } = (await req.mailbox.listFolders()).find(item => item.path === path) || {};
    const { moved, trash } = await req.mailbox.deleteFolder(path);
    await gestion.dropFolderColors(path, delimiter || '.', req.compteId);
    audit(req, 'mail_folder_delete', `Dossier ${path} supprimé, ${moved} messages placés dans ${trash}`);
    res.json({ ok: true, deplaces: moved });
  } catch (err) {
    fail(res, err, 'Suppression du dossier impossible.');
  }
});

router.post('/api/dossiers/vider', isAdmin, requireMailbox, async (req, res) => {
  try {
    const path = String(req.body?.dossier || '');
    if (req.body?.definitif !== true) return res.status(400).json({ error: 'Suppression définitive non confirmée.' });
    const keys = await req.mailbox.emptyFolder(path);
    await gestion.forget(keys, req.compteId);
    audit(req, 'mail_folder_empty', `Dossier ${path} vidé, ${keys.length} messages supprimés`);
    res.json({ ok: true, supprimes: keys.length });
  } catch (err) {
    fail(res, err, 'Impossible de vider ce dossier.');
  }
});

router.post('/api/dossiers/tout-lu', isAdmin, requireMailbox, async (req, res) => {
  try {
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    await req.mailbox.markFolderRead(folder.path);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Action impossible.');
  }
});

router.get('/api/messages', isAdmin, requireMailbox, async (req, res) => {
  try {
    const folder = await folderOf(req, res, req.query.dossier);
    if (!folder) return;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const { parPage: perPage } = await mailPrefs.load(req.user.id);
    const epingles = await gestion.pinned(req.user.id, req.compteId);
    const data = await req.mailbox.listConversations(folder.path, { page, q: text(req.query.q, 200), perPage, epingles });
    await gestion.attach(data.items, req.compteId);
    res.json(data);
  } catch (err) {
    fail(res, err, 'Chargement des messages impossible.');
  }
});

router.get('/api/conversation', isAdmin, requireMailbox, async (req, res) => {
  try {
    const folder = await folderOf(req, res, req.query.dossier);
    if (!folder) return;
    const uid = Number(req.query.uid);
    const conversation = Number.isInteger(uid) && uid > 0 ? await req.mailbox.getConversation(folder.path, uid) : null;
    if (!conversation) return res.status(404).json({ error: 'Message introuvable.' });
    const [, epingles] = await Promise.all([gestion.attach([conversation], req.compteId), gestion.pinned(req.user.id, req.compteId)]);
    conversation.epingle = conversation.cles.some(cle => epingles.has(cle));
    res.json(conversation);
  } catch (err) {
    fail(res, err, 'Ouverture de la conversation impossible.');
  }
});

router.get('/api/messages/:uid', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const folder = await folderOf(req, res, req.query.dossier);
    if (!folder) return;
    const message = uid && await req.mailbox.getMessage(folder.path, uid, { allowRemote: req.query.images === '1' });
    if (!message) return res.status(404).json({ error: 'Message introuvable.' });
    if (message.brouillon) message.brouillon.corps = templates.cleanBody(message.brouillon.corps);
    await gestion.attach([message], req.compteId);
    res.json(message);
  } catch (err) {
    fail(res, err, 'Ouverture du message impossible.');
  }
});

// Toujours en téléchargement : une pièce jointe ne s'exécute jamais dans la page du panel.
router.get('/api/messages/:uid/pieces/:index', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const index = Number(req.params.index);
    const folder = await folderOf(req, res, req.query.dossier);
    if (!folder) return;
    const attachment = uid && Number.isInteger(index) && await req.mailbox.getAttachment(folder.path, uid, index);
    if (!attachment) return res.status(404).json({ error: 'Pièce jointe introuvable.' });
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.filename || 'piece-jointe')}`,
      'Cache-Control': 'private, no-store',
    });
    res.send(attachment.content);
  } catch (err) {
    fail(res, err, 'Téléchargement impossible.');
  }
});

// Suivi : le catalogue vient de la base, seul l'emplacement du message dépend de la boîte.
router.get('/api/gestion/meta', isAdmin, async (req, res) => {
  try {
    const [tags, equipe, compteurs] = await Promise.all([gestion.listTags(req.compteId), gestion.equipe(), gestion.compteurs(req.user.id, req.compteId)]);
    res.json({ statuts: gestion.STATUTS, couleurs: gestion.COULEURS, tags, equipe, compteurs, moi: req.user.id });
  } catch (err) {
    fail(res, err, 'Chargement du suivi impossible.');
  }
});

router.get('/api/gestion/messages', isAdmin, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const { parPage: perPage } = await mailPrefs.load(req.user.id);
    res.json(await gestion.list({ statut: req.query.statut, tag: req.query.tag, assigne: req.query.assigne }, req.user.id, { page, perPage, compte: req.compteId }));
  } catch (err) {
    fail(res, err, 'Chargement du suivi impossible.');
  }
});

router.get('/api/gestion/localiser', isAdmin, requireMailbox, async (req, res) => {
  try {
    const cle = text(req.query.cle, 1000);
    const known = await gestion.hint(cle, req.compteId);
    if (!known) return res.status(404).json({ error: 'Ce message n\'est plus suivi.' });
    const found = await req.mailbox.locateMessage(cle, known);
    if (!found) {
      await gestion.forget([cle], req.compteId);
      return res.status(404).json({ error: 'Message supprimé de la boîte : il sort du suivi.' });
    }
    if (found.dossier !== known.dossier || found.uid !== known.uid) await gestion.updateHint(cle, found.dossier, found.uid, req.compteId);
    res.json(found);
  } catch (err) {
    fail(res, err, 'Recherche du message impossible.');
  }
});

router.post('/api/messages/:uid/gestion', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    const fields = await gestion.validate(req.body || {});
    const conversation = uid && await req.mailbox.getConversation(folder.path, uid);
    if (!conversation) return res.status(404).json({ error: 'Message introuvable.' });
    // Le suivi reste sur le message qui le porte déjà ; sinon il part du premier de la conversation.
    await gestion.attach([conversation], req.compteId);
    const carrier = conversation.messages.find(item => item.cle === conversation.gestion?.cle) || conversation.messages[0];
    const result = await gestion.update(carrier, fields, displayName(req.user), req.compteId);
    audit(req, 'mail_gestion', `Message ${uid} de ${folder.path} : ${JSON.stringify(fields)}`);
    res.json({ gestion: result });
  } catch (err) {
    fail(res, err, 'Enregistrement impossible.');
  }
});

// Épingle personnelle, sur la conversation : la retirer vaut pour tous ses messages.
router.post('/api/messages/:uid/epingle', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    const conversation = uid && await req.mailbox.getConversation(folder.path, uid);
    if (!conversation) return res.status(404).json({ error: 'Message introuvable.' });
    const valeur = req.body?.valeur === true;
    if (valeur) await gestion.pin(conversation.messages[conversation.messages.length - 1].cle, req.user.id, req.compteId);
    else await gestion.unpin(conversation.cles, req.user.id, req.compteId);
    res.json({ epingle: valeur });
  } catch (err) {
    fail(res, err, 'Action impossible.');
  }
});

router.post('/api/gestion/tags', isAdmin, async (req, res) => {
  try {
    const id = await gestion.createTag(req.body || {});
    audit(req, 'mail_tag_create', `Étiquette ${id}`);
    res.json({ id });
  } catch (err) {
    fail(res, err, 'Création de l\'étiquette impossible.');
  }
});

router.post('/api/gestion/tags/:id', isAdmin, async (req, res) => {
  try {
    await gestion.updateTag(Number(req.params.id) || 0, req.body || {});
    audit(req, 'mail_tag_update', `Étiquette ${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Modification de l\'étiquette impossible.');
  }
});

router.post('/api/gestion/tags/:id/supprimer', isAdmin, async (req, res) => {
  try {
    await gestion.deleteTag(Number(req.params.id) || 0);
    audit(req, 'mail_tag_delete', `Étiquette ${req.params.id}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Suppression de l\'étiquette impossible.');
  }
});

const FLAGS = { lu: '\\Seen', suivi: '\\Flagged' };

router.post('/api/messages/:uid/marque', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const flag = FLAGS[req.body?.marque];
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    if (!uid || !flag) return res.status(400).json({ error: 'Action invalide.' });
    await req.mailbox.setFlag(folder.path, uid, flag, req.body.valeur === true);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Action impossible.');
  }
});

router.post('/api/messages/:uid/deplacer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    const target = await folderOf(req, res, req.body?.cible);
    if (!target) return;
    if (!uid) return res.status(400).json({ error: 'Message invalide.' });
    await req.mailbox.moveMessage(folder.path, uid, target.path);
    audit(req, 'mail_move', `Message ${uid} : ${folder.path} vers ${target.path}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Déplacement impossible.');
  }
});

// Vers la corbeille d'abord. La suppression définitive n'a lieu que depuis la corbeille.
router.post('/api/messages/:uid/supprimer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = uidOf(req);
    const folder = await folderOf(req, res, req.body?.dossier);
    if (!folder) return;
    if (!uid) return res.status(400).json({ error: 'Message invalide.' });
    const trash = await req.mailbox.folderByRole('trash');
    if (trash && folder.path !== trash.path) {
      await req.mailbox.moveMessage(folder.path, uid, trash.path);
      audit(req, 'mail_trash', `Message ${uid} de ${folder.path}`);
      return res.json({ ok: true, corbeille: true });
    }
    if (!trash || req.body?.definitif !== true) return res.status(400).json({ error: 'Suppression définitive non confirmée.' });
    const snapshot = await req.mailbox.messageSnapshot(folder.path, uid);
    await req.mailbox.deleteMessage(folder.path, uid);
    if (snapshot) await gestion.forget([snapshot.cle], req.compteId);
    audit(req, 'mail_delete', `Message ${uid} de ${folder.path}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Suppression impossible.');
  }
});

router.post('/envoyer', isAdmin, requireMailbox, uploadFiles, async (req, res) => {
  const body = req.body || {};
  try {
    const { to, cc, bcc, fields } = await outgoing.prepare(body, req.user);
    const attachments = [
      ...(req.files || []).map(file => ({ filename: file.originalname, content: file.buffer })),
      ...await keptAttachments(req, body),
    ];
    outgoing.checkSize(attachments);
    let result;
    try {
      result = await outgoing.deliver({ account: req.compte, user: req.user, body, to, cc, bcc, fields, attachments });
    } catch (err) {
      if (!err.notSent) throw err;
      audit(req, 'mail_send_fail', `« ${fields.sujet} », ${to.join(', ')}`);
      return res.status(502).json({ error: err.message });
    }
    audit(req, 'mail_send', `« ${fields.sujet} », ${to.length + cc.length + bcc.length} destinataires, mise en page ${fields.gabarit}`);
    await removeDraft(req, body);
    res.json({ ok: true, copie: result.copie });
  } catch (err) {
    fail(res, err, 'Envoi impossible.');
  }
});

async function removeDraft(req, body) {
  try {
    const drafts = await req.mailbox.folderByRole('drafts');
    if (drafts && Number(body.brouillonUid)) await req.mailbox.deleteMessage(drafts.path, Number(body.brouillonUid));
  } catch (err) {
    console.error('❌ Suppression du brouillon envoyé:', err.message);
  }
}

// Envois groupés : un email par personne, en arrière-plan, avec son propre lien de désabonnement.
router.get('/api/envois/groupes', isAdmin, async (req, res) => {
  try {
    res.json(await campaigns.groupes(editions.current().id));
  } catch (err) {
    fail(res, err, 'Chargement des groupes impossible.');
  }
});

const CAMPAIGN_COLUMNS = `id, sujet, segment, total, envoyes, echecs, statut, created_by, created_at, demandeur_id, decide_par, decide_at, refus_motif`;
const campaignLink = id => `${baseUrl()}/admin/mail#envoi=${id}`;
const campaignFieldsOf = row => ({ ...row.contenu, sujet: row.sujet, citation: '' });

function notifyByEmail(emails, sujet, message) {
  emails.forEach(email => {
    sendEmail(email, sujet, message, [], campaigns.renderHtml({ sujet, message, gabarit: 'simple', titre: '', baseUrl: baseUrl() }))
      .catch(err => console.error('❌ Notification d\'envoi groupé:', err.message));
  });
}

async function notifyApprovers(row, group) {
  const { rows } = await db.query(`SELECT email FROM users WHERE role = 'admin' AND id IS DISTINCT FROM $1`, [row.demandeur_id]);
  notifyByEmail(rows.map(item => item.email), `Envoi à approuver : ${row.sujet}`,
    `${row.created_by} demande l'envoi de « ${row.sujet} » à ${group.nom}.\n\nÀ relire et approuver : ${campaignLink(row.id)}`);
}

async function notifyAuthor(row, user, sujet, message) {
  if (!row.demandeur_id || row.demandeur_id === user.id) return;
  const { rows: [author] } = await db.query('SELECT email FROM users WHERE id = $1', [row.demandeur_id]);
  if (author) notifyByEmail([author.email], sujet, message);
}

// Copie unique dans Envoyés. L'envoi est lancé : un échec ici ne doit pas faire croire au contraire.
async function launchCampaign({ id, fields, group, liste, author }) {
  const texte = plainText(fields);
  campaigns.run({ id, fields, texte, liste, baseUrl: baseUrl(), replyTo: { email: mailbox.address(), name: 'Gertrude Festival' }, sender: { email: mailbox.address(), name: 'Gertrude Festival' } })
    .catch(err => console.error('❌ Envoi groupé:', err.message));
  try {
    const domain = mailbox.address().split('@')[1] || 'gertrudefestival.be';
    await mailbox.appendSent(composerMail({
      fields, to: [{ name: `${group.nom} (${liste.length})`, address: mailbox.address() }], cc: [], bcc: [],
      html: campaigns.renderCampaign(fields), attachments: [], headers: { 'Message-ID': `<${crypto.randomUUID()}@${domain}>` }, user: author,
    }));
    return true;
  } catch (err) {
    console.error('❌ Copie de l\'envoi groupé:', err.message);
    return false;
  }
}

async function canDecide(row, user) {
  if (row.statut !== 'a_approuver') return false;
  return (await campaigns.toApprove(user.id)).some(item => item.id === row.id);
}

const campaignById = async id => (await db.query(`SELECT ${CAMPAIGN_COLUMNS}, contenu FROM email_campagnes WHERE id = $1`, [Number(id) || 0])).rows[0];

router.get('/api/envois/a-approuver', isAdmin, async (req, res) => {
  try {
    res.json({ count: (await campaigns.toApprove(req.user.id)).length });
  } catch (err) {
    fail(res, err, 'Chargement des envois impossible.');
  }
});

router.get('/api/envois', isAdmin, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const { parPage: perPage } = await mailPrefs.load(req.user.id);
    const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM email_campagnes');
    const { rows } = await db.query(
      `SELECT ${CAMPAIGN_COLUMNS} FROM email_campagnes ORDER BY id DESC LIMIT $1 OFFSET $2`,
      [perPage, (page - 1) * perPage]
    );
    res.json({ items: rows.map(row => ({ ...row, groupe: (campaigns.groupById(row.segment) || {}).nom || row.segment })), total: count, page, perPage });
  } catch (err) {
    fail(res, err, 'Chargement des envois impossible.');
  }
});

router.get('/api/envois/:id', isAdmin, async (req, res) => {
  try {
    const row = await campaignById(req.params.id);
    if (!row) return res.status(404).json({ error: 'Envoi introuvable.' });
    const group = campaigns.groupById(row.segment);
    const waiting = row.statut === 'a_approuver';
    res.json({
      ...row,
      groupe: group ? group.nom : row.segment,
      segmentActif: Boolean(group),
      html: row.contenu ? campaigns.renderCampaign(campaignFieldsOf(row)) : null,
      peutDecider: await canDecide(row, req.user),
      estAuteur: row.demandeur_id === req.user.id,
      totalActuel: waiting && group ? (await campaigns.recipients(group.id, editions.current().id)).length : row.total,
    });
  } catch (err) {
    fail(res, err, 'Ouverture de l\'envoi impossible.');
  }
});

// L'UPDATE conditionné au statut empêche qu'un double clic ou deux personnes lancent l'envoi deux fois.
router.post('/api/envois/:id/approuver', isAdmin, requirePrincipal, requireMailbox, async (req, res) => {
  try {
    const row = await campaignById(req.params.id);
    if (!row) return res.status(404).json({ error: 'Envoi introuvable.' });
    if (row.statut !== 'a_approuver') return res.status(409).json({ error: 'Cet envoi a déjà été traité.' });
    if (!await canDecide(row, req.user)) return res.status(403).json({ error: 'L\'approbation revient à un autre administrateur.' });
    const group = campaigns.groupById(row.segment);
    if (!group || !row.contenu) return res.status(400).json({ error: 'Cet envoi ne peut plus partir.' });
    const liste = await campaigns.recipients(group.id, editions.current().id);
    if (!liste.length) return res.status(400).json({ error: 'Aucun destinataire dans ce groupe.' });
    const { rowCount } = await db.query(
      `UPDATE email_campagnes SET statut = 'en_cours', total = $2, decide_par = $3, decide_at = NOW() WHERE id = $1 AND statut = 'a_approuver'`,
      [row.id, liste.length, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cet envoi a déjà été traité.' });
    audit(req, 'email_campagne_approuvee', `« ${row.sujet} », ${group.nom}, ${liste.length} destinataires`);
    const copie = await launchCampaign({ id: row.id, fields: campaignFieldsOf(row), group, liste, author: { username: row.created_by } });
    await notifyAuthor(row, req.user, `Envoi approuvé : ${row.sujet}`, `${displayName(req.user)} a approuvé « ${row.sujet} ». L'envoi à ${liste.length} personnes est lancé.\n\n${campaignLink(row.id)}`);
    res.json({ ok: true, total: liste.length, copie });
  } catch (err) {
    fail(res, err, 'Approbation impossible.');
  }
});

router.post('/api/envois/:id/refuser', isAdmin, async (req, res) => {
  try {
    const row = await campaignById(req.params.id);
    if (!row) return res.status(404).json({ error: 'Envoi introuvable.' });
    if (row.statut !== 'a_approuver') return res.status(409).json({ error: 'Cet envoi a déjà été traité.' });
    if (!await canDecide(row, req.user)) return res.status(403).json({ error: 'Le refus revient à un autre administrateur.' });
    const motif = text(req.body?.motif, 500);
    if (!motif) return res.status(400).json({ error: 'Indiquer le motif du refus.' });
    const { rowCount } = await db.query(
      `UPDATE email_campagnes SET statut = 'refuse', refus_motif = $2, decide_par = $3, decide_at = NOW() WHERE id = $1 AND statut = 'a_approuver'`,
      [row.id, motif, displayName(req.user)]
    );
    if (!rowCount) return res.status(409).json({ error: 'Cet envoi a déjà été traité.' });
    audit(req, 'email_campagne_refusee', `« ${row.sujet} »`);
    await notifyAuthor(row, req.user, `Envoi refusé : ${row.sujet}`, `${displayName(req.user)} a refusé « ${row.sujet} ».\n\nMotif : ${motif}\n\n${campaignLink(row.id)}`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Refus impossible.');
  }
});

router.post('/api/envois/:id/retirer', isAdmin, async (req, res) => {
  try {
    const row = await campaignById(req.params.id);
    if (!row) return res.status(404).json({ error: 'Envoi introuvable.' });
    if (row.demandeur_id !== req.user.id) return res.status(403).json({ error: 'Seul l\'auteur peut retirer sa demande.' });
    const { rowCount } = await db.query(`UPDATE email_campagnes SET statut = 'retire' WHERE id = $1 AND statut = 'a_approuver'`, [row.id]);
    if (!rowCount) return res.status(409).json({ error: 'Cet envoi a déjà été traité.' });
    audit(req, 'email_campagne_retiree', `« ${row.sujet} »`);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Retrait impossible.');
  }
});

async function campaignFields(body, user) {
  const fields = { ...await composeFields(body, user), citation: '' };
  if (!fields.sujet) throw Object.assign(new Error('Objet obligatoire.'), { refused: true });
  if (!plainText(fields)) throw Object.assign(new Error('Le message est vide.'), { refused: true });
  return fields;
}

router.post('/envoi-groupe/test', isAdmin, requirePrincipal, requireMailbox, uploadFiles, async (req, res) => {
  try {
    const fields = await campaignFields(req.body || {}, req.user);
    const html = campaigns.renderCampaign(fields, { id: req.session.userId }, baseUrl());
    try {
      await sendEmail(req.session.email, `[Test] ${fields.sujet}`, plainText(fields), [], html, { replyTo: { email: mailbox.address(), name: 'Gertrude Festival' } });
    } catch {
      return res.status(502).json({ error: 'L\'envoi du test a échoué.' });
    }
    res.json({ ok: true, email: req.session.email });
  } catch (err) {
    fail(res, err, 'Envoi du test impossible.');
  }
});

router.post('/envoi-groupe', isAdmin, requirePrincipal, requireMailbox, uploadFiles, async (req, res) => {
  const body = req.body || {};
  try {
    const group = campaigns.groupById(body.groupe);
    if (!group) return res.status(400).json({ error: 'Groupe inconnu.' });
    if ((req.files || []).length || String(body.piecesGardees || '').trim()) {
      return res.status(400).json({ error: 'Un envoi groupé ne prend pas de pièce jointe : ajouter plutôt un lien.' });
    }
    const fields = await campaignFields(body, req.user);
    const liste = await campaigns.recipients(group.id, editions.current().id);
    if (!liste.length) return res.status(400).json({ error: 'Aucun destinataire dans ce groupe.' });

    const contenu = { gabarit: fields.gabarit, corpsHtml: fields.corpsHtml, titre: fields.titre, bouton: fields.bouton, lien: fields.lien, signature: fields.signature };
    const { rows: [campagne] } = await db.query(
      `INSERT INTO email_campagnes (sujet, segment, total, created_by, contenu, demandeur_id, statut)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [fields.sujet, group.id, liste.length, req.session.username, contenu, req.user.id, group.approbation ? 'a_approuver' : 'en_cours']
    );
    let copie = true;
    if (group.approbation) {
      audit(req, 'email_campagne_soumise', `« ${fields.sujet} », ${group.nom}, ${liste.length} destinataires`);
      await notifyApprovers({ id: campagne.id, sujet: fields.sujet, demandeur_id: req.user.id, created_by: displayName(req.user) }, group);
    } else {
      audit(req, 'email_campagne', `« ${fields.sujet} », ${group.nom}, ${liste.length} destinataires`);
      copie = await launchCampaign({ id: campagne.id, fields, group, liste, author: req.user });
    }
    try {
      const drafts = await req.mailbox.folderByRole('drafts');
      if (drafts && Number(body.brouillonUid)) await req.mailbox.deleteMessage(drafts.path, Number(body.brouillonUid));
    } catch (err) {
      console.error('❌ Suites de l\'envoi groupé:', err.message);
    }
    res.json({ ok: true, id: campagne.id, total: liste.length, copie, enAttente: group.approbation });
  } catch (err) {
    fail(res, err, 'Lancement de l\'envoi impossible.');
  }
});

// Brouillon IMAP avec sa source (.gf-brouillon.json) : sert à l'enregistrement automatique et à l'annulation d'un envoi différé.
async function saveDraftFor(account, user, body, files, previousUid) {
  const fields = await composeFields(body, user, { notes: 'garder' });
  const raw = list => String(list || '').split(/[,;\n]+/).map(item => item.trim()).filter(Boolean);
  const source = {
    corps: fields.corpsHtml, citation: fields.citation, gabarit: fields.gabarit, titre: fields.titre, bouton: fields.bouton, lien: fields.lien,
    signature: body.signature === 'non' ? 'non' : 'oui', groupe: campaigns.groupById(body.groupe) ? body.groupe : '', mode: text(body.mode, 20), repondDossier: text(body.repondDossier, 500), repondUid: Number(body.repondUid) || 0, inReplyTo: text(body.inReplyTo, 500), references: text(body.references, 4000),
  };
  const attachments = [...files, { filename: mailbox.DRAFT_SOURCE, content: Buffer.from(JSON.stringify(source)), contentType: 'application/json' }];
  const domain = account.box.address().split('@')[1] || 'gertrudefestival.be';
  return account.box.saveDraft(composerMail({
    account, fields, to: raw(body.a), cc: raw(body.cc), bcc: raw(body.cci), html: renderMail(fields), attachments,
    headers: headersFor(body, `<${crypto.randomUUID()}@${domain}>`), user,
  }), previousUid || null);
}

router.post('/brouillon', isAdmin, requireMailbox, uploadFiles, async (req, res) => {
  const body = req.body || {};
  try {
    const files = [
      ...(req.files || []).map(file => ({ filename: file.originalname, content: file.buffer })),
      ...await keptAttachments(req, body),
    ];
    const saved = await saveDraftFor(req.compte, req.user, body, files, Number(body.brouillonUid));
    res.json({ ok: true, uid: saved.uid, dossier: saved.path, pieces: saved.pieces });
  } catch (err) {
    fail(res, err, 'Enregistrement du brouillon impossible.');
  }
});

router.post('/brouillon/supprimer', isAdmin, requireMailbox, async (req, res) => {
  try {
    const uid = Number(req.body?.uid);
    const drafts = await req.mailbox.folderByRole('drafts');
    if (!drafts || !Number.isInteger(uid) || uid <= 0) return res.status(400).json({ error: 'Brouillon invalide.' });
    await req.mailbox.deleteMessage(drafts.path, uid);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err, 'Suppression du brouillon impossible.');
  }
});

/* Envois différés : relecture par un autre membre de l'équipe et envoi programmé (utils/mailDiffere.js).
   Les actions portent sur la boîte de l'envoi, pas sur celle de la requête. */
async function differeOf(req, res) {
  const row = await differe.get(Number(req.params.id) || 0);
  if (!row) res.status(404).json({ error: 'Envoi introuvable.' });
  return row;
}
const versionOf = req => Number(req.body?.version) || 0;

router.get('/api/differes', isAdmin, async (req, res) => {
  try {
    res.json({ items: await differe.list(req.compteId, req.user.id) });
  } catch (err) {
    fail(res, err, 'Chargement des envois en attente impossible.');
  }
});

router.get('/api/differes/a-faire', isAdmin, async (req, res) => {
  try {
    res.json({ count: await differe.countToDo(req.compteId, req.user.id) });
  } catch (err) {
    fail(res, err, 'Chargement impossible.');
  }
});

router.get('/api/relecteurs', isAdmin, async (req, res) => {
  try {
    res.json(await differe.reviewers(req.user.id));
  } catch (err) {
    fail(res, err, 'Chargement de l\'équipe impossible.');
  }
});

router.get('/api/differes/:id', isAdmin, async (req, res) => {
  try {
    const row = await differeOf(req, res);
    if (!row) return;
    res.json({ ...differe.view(row, req.user.id), contenu: row.contenu, html: await differe.render(row) });
  } catch (err) {
    fail(res, err, 'Ouverture impossible.');
  }
});

router.post('/differes', isAdmin, requireMailbox, uploadFiles, async (req, res) => {
  const body = req.body || {};
  try {
    const prepared = await outgoing.prepare(body, req.user);
    const attachments = [
      ...(req.files || []).map(file => ({ filename: file.originalname, content: file.buffer })),
      ...await keptAttachments(req, body),
    ];
    outgoing.checkSize(attachments);
    const envoyerAt = await differe.parseWhen(body.envoyerLe);
    const row = await differe.create({
      compteId: req.compteId, author: req.user, body, prepared, attachments,
      relecteurId: Number(body.relecteur) || null, note: body.note, envoyerAt,
    });
    audit(req, row.relecteur_id ? 'mail_relecture_demande' : 'mail_programme',
      `« ${row.sujet} »${row.relecteur_nom ? `, relecture par ${row.relecteur_nom}` : ''}${envoyerAt ? `, envoi le ${envoyerAt.toISOString()}` : ''}`);
    await removeDraft(req, body);
    res.json({ ok: true, id: row.id });
  } catch (err) {
    fail(res, err, 'Enregistrement de l\'envoi impossible.');
  }
});

const differeAction = (handler, fallback) => async (req, res) => {
  try {
    const row = await differeOf(req, res);
    if (!row) return;
    const updated = await handler(row, req);
    res.json({ ok: true, ...differe.view(updated, req.user.id) });
  } catch (err) {
    fail(res, err, fallback);
  }
};

router.post('/differes/:id/approuver', isAdmin, differeAction((row, req) => differe.approve(row, req.user, versionOf(req)), 'Approbation impossible.'));
router.post('/differes/:id/modifications', isAdmin, differeAction((row, req) => differe.requestChanges(row, req.user, versionOf(req), req.body?.commentaire), 'Action impossible.'));
router.post('/differes/:id/envoyer', isAdmin, differeAction((row, req) => differe.sendNow(row, req.user, versionOf(req)), 'Envoi impossible.'));
router.post('/differes/:id/date', isAdmin, differeAction(async (row, req) => differe.reschedule(row, req.user, versionOf(req), await differe.parseWhen(req.body?.envoyerLe)), 'Changement de date impossible.'));

// Contenu modifié depuis la fenêtre de rédaction : les pièces jointes enregistrées restent celles de l'envoi.
router.post('/differes/:id/modifier', isAdmin, uploadFiles, differeAction(async (row, req) => {
  const body = req.body || {};
  const prepared = await outgoing.prepare(body, await differe.authorOf(row));
  return differe.update(row, req.user, versionOf(req), body, prepared);
}, 'Enregistrement impossible.'));

router.post('/differes/:id/annuler', isAdmin, async (req, res) => {
  try {
    const row = await differeOf(req, res);
    if (!row) return;
    const { row: cancelled, attachments } = await differe.cancel(row, req.user, versionOf(req));
    let brouillon = true;
    try {
      const account = await accounts.resolve(row.compte_id);
      await saveDraftFor(account, req.user, row.contenu, attachments);
    } catch (err) {
      brouillon = false;
      console.error('❌ Brouillon d\'un envoi annulé:', err.message);
    }
    audit(req, 'mail_differe_annule', `« ${cancelled.sujet} »${brouillon ? ', remis en brouillon' : ''}`);
    res.json({ ok: true, brouillon });
  } catch (err) {
    fail(res, err, 'Annulation impossible.');
  }
});

module.exports = router;
