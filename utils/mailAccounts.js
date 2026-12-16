// Boîtes mail du panel. La boîte principale vient de la configuration (id 0), les autres s'ajoutent
// depuis la messagerie. Toutes sont sur le même serveur : aucun hôte n'est saisi dans le panel.
const db = require('../app');
const mailbox = require('./mailbox');
const totp = require('./totp');

const PRINCIPAL_ID = 0;
const PRINCIPAL_NAME = 'Gertrude Festival';
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const refused = message => Object.assign(new Error(message), { refused: true });

const instances = new Map();
const principal = { id: PRINCIPAL_ID, adresse: mailbox.address(), nom: PRINCIPAL_NAME, principal: true, box: mailbox };

function boxFor(adresse, pass) {
  const shared = mailbox.settings();
  return mailbox.create(() => ({ ...shared, user: adresse, pass }));
}

const openPassword = sealed => {
  const pass = totp.open(sealed);
  if (!pass) throw refused('Mot de passe de cette boîte illisible : le saisir de nouveau.');
  return pass;
};

// Une boîte ajoutée puis devenue principale par la configuration ne doit ni apparaître deux fois,
// ni perdre son suivi : ses données passent sur l'id de la principale.
async function mergeIntoPrincipal() {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query('SELECT id FROM mail_comptes WHERE LOWER(adresse) = LOWER($1) FOR UPDATE', [mailbox.address()]);
    if (row) {
      await client.query(
        `INSERT INTO mail_gestion (compte_id, cle, statut, assigne_id, dossier, uid, sujet, expediteur_nom, expediteur_email, date_message, modifie_par, modifie_at)
         SELECT 0, cle, statut, assigne_id, dossier, uid, sujet, expediteur_nom, expediteur_email, date_message, modifie_par, modifie_at
           FROM mail_gestion WHERE compte_id = $1 ON CONFLICT DO NOTHING`,
        [row.id]
      );
      await client.query('INSERT INTO mail_gestion_tags (compte_id, cle, tag_id) SELECT 0, cle, tag_id FROM mail_gestion_tags WHERE compte_id = $1 ON CONFLICT DO NOTHING', [row.id]);
      await client.query('INSERT INTO mail_dossier_couleurs (compte_id, chemin, couleur) SELECT 0, chemin, couleur FROM mail_dossier_couleurs WHERE compte_id = $1 ON CONFLICT DO NOTHING', [row.id]);
      await client.query('INSERT INTO mail_epingles (compte_id, cle, user_id, created_at) SELECT 0, cle, user_id, created_at FROM mail_epingles WHERE compte_id = $1 ON CONFLICT DO NOTHING', [row.id]);
      await client.query('DELETE FROM mail_gestion WHERE compte_id = $1', [row.id]);
      await client.query('DELETE FROM mail_epingles WHERE compte_id = $1', [row.id]);
      await client.query('DELETE FROM mail_dossier_couleurs WHERE compte_id = $1', [row.id]);
      await client.query('DELETE FROM mail_comptes WHERE id = $1', [row.id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let merged = null;
const ensureMerged = () => {
  if (!merged) merged = mergeIntoPrincipal().catch(err => { merged = null; throw err; });
  return merged;
};

async function list() {
  await ensureMerged();
  const { rows } = await db.query('SELECT id, adresse, nom FROM mail_comptes ORDER BY LOWER(adresse)');
  return [
    { id: PRINCIPAL_ID, adresse: mailbox.address(), nom: PRINCIPAL_NAME, principal: true },
    ...rows.map(row => ({ ...row, principal: false })),
  ];
}

async function resolve(id) {
  if (!id) return principal;
  await ensureMerged();
  const { rows: [row] } = await db.query('SELECT id, adresse, nom, mot_de_passe FROM mail_comptes WHERE id = $1', [id]);
  if (!row) return null;
  const cached = instances.get(id);
  if (cached && cached.sealed === row.mot_de_passe) return { ...row, mot_de_passe: undefined, box: cached.box };
  if (cached) cached.box.close();
  const box = boxFor(row.adresse, openPassword(row.mot_de_passe));
  instances.set(id, { sealed: row.mot_de_passe, box });
  return { ...row, mot_de_passe: undefined, box };
}

// Rien n'est enregistré sans connexion réussie : une faute de frappe se voit tout de suite.
async function checkConnection(adresse, pass) {
  const box = boxFor(adresse, pass);
  try {
    await box.listFolders();
  } catch (err) {
    throw refused(err.authenticationFailed ? 'Connexion refusée : adresse ou mot de passe incorrect.' : 'Connexion au serveur de messagerie impossible.');
  } finally {
    box.close();
  }
}

const cleanName = raw => String(raw == null ? '' : raw).replace(/[\r\n"<>]+/g, ' ').trim().slice(0, 80);

async function add({ adresse, nom, motDePasse }) {
  const email = String(adresse == null ? '' : adresse).trim().toLowerCase();
  const pass = String(motDePasse == null ? '' : motDePasse);
  if (!EMAIL_RE.test(email)) throw refused('Adresse invalide.');
  if (!pass) throw refused('Mot de passe manquant.');
  if (email === String(mailbox.address() || '').toLowerCase()) throw refused('Cette boîte est déjà la boîte principale.');
  const { rowCount } = await db.query('SELECT 1 FROM mail_comptes WHERE LOWER(adresse) = $1', [email]);
  if (rowCount) throw refused('Cette boîte est déjà ajoutée.');
  await checkConnection(email, pass);
  const { rows: [row] } = await db.query(
    'INSERT INTO mail_comptes (adresse, nom, mot_de_passe) VALUES ($1, $2, $3) RETURNING id',
    [email, cleanName(nom) || PRINCIPAL_NAME, totp.seal(pass)]
  );
  return row.id;
}

async function update(id, { nom, motDePasse }) {
  const { rows: [row] } = await db.query('SELECT adresse FROM mail_comptes WHERE id = $1', [id]);
  if (!row) throw refused('Boîte introuvable.');
  const pass = String(motDePasse == null ? '' : motDePasse);
  if (pass) await checkConnection(row.adresse, pass);
  await db.query(
    `UPDATE mail_comptes SET nom = COALESCE(NULLIF($2, ''), nom), mot_de_passe = COALESCE($3, mot_de_passe) WHERE id = $1`,
    [id, cleanName(nom), pass ? totp.seal(pass) : null]
  );
}

// Les emails restent sur le serveur : seuls l'accès du panel, le suivi et les couleurs disparaissent.
async function remove(id) {
  const { rows: [row] } = await db.query('DELETE FROM mail_comptes WHERE id = $1 RETURNING adresse', [id]);
  if (!row) throw refused('Boîte introuvable.');
  await db.query('DELETE FROM mail_gestion WHERE compte_id = $1', [id]);
  await db.query('DELETE FROM mail_epingles WHERE compte_id = $1', [id]);
  await db.query('DELETE FROM mail_dossier_couleurs WHERE compte_id = $1', [id]);
  const cached = instances.get(id);
  if (cached) cached.box.close();
  instances.delete(id);
  return row.adresse;
}

// Une boîte injoignable ne doit pas priver les autres de leur compteur.
async function withUnread() {
  const accounts = await list();
  return Promise.all(accounts.map(async account => {
    try {
      const { box } = await resolve(account.id);
      return { ...account, nonLus: await box.unreadCount(), joignable: true };
    } catch {
      return { ...account, nonLus: 0, joignable: false };
    }
  }));
}

module.exports = { PRINCIPAL_ID, list, resolve, add, update, remove, withUnread };
