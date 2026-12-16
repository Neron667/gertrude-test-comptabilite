// Suivi des messages : statut, attribution, étiquettes et couleurs de dossiers.
// Le serveur IMAP ne sait pas porter ces informations : elles vivent en base, reliées au Message-ID,
// qui survit aux déplacements contrairement à l'UID.
const db = require('../app');

const STATUTS = [
  { id: 'a_traiter', nom: 'À traiter', badge: 'danger' },
  { id: 'en_cours', nom: 'En cours', badge: 'pending' },
  { id: 'en_attente', nom: 'En attente', badge: 'neutral' },
  { id: 'traite', nom: 'Traité', badge: 'success' },
];
const COULEURS = ['rouge', 'orange', 'jaune', 'vert', 'turquoise', 'bleu', 'violet', 'rose'];
const refused = message => Object.assign(new Error(message), { refused: true });
const isStatut = value => STATUTS.some(statut => statut.id === value);

const GESTION_SELECT = `
  SELECT g.cle, g.statut, g.modifie_par, g.modifie_at, g.assigne_id,
         COALESCE(NULLIF(u.full_name, ''), u.username) AS assigne_nom,
         COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('id', t.id, 'nom', t.nom, 'couleur', t.couleur) ORDER BY t.nom)
                     FROM mail_gestion_tags gt JOIN mail_tags t ON t.id = gt.tag_id WHERE gt.compte_id = g.compte_id AND gt.cle = g.cle), '[]') AS tags`;

function toGestion(row) {
  return {
    cle: row.cle,
    statut: row.statut,
    assigne: row.assigne_id ? { id: row.assigne_id, nom: row.assigne_nom } : null,
    tags: row.tags,
    modifiePar: row.modifie_par,
    modifieAt: row.modifie_at,
  };
}

// Une conversation porte un seul suivi : celui de l'un de ses messages, le plus récemment modifié.
async function attach(items, compte) {
  const keys = items.flatMap(item => item.cles || [item.cle]);
  if (!keys.length) return items;
  const { rows } = await db.query(`${GESTION_SELECT} FROM mail_gestion g LEFT JOIN users u ON u.id = g.assigne_id WHERE g.compte_id = $2 AND g.cle = ANY($1)`, [keys, compte]);
  const byKey = new Map(rows.map(row => [row.cle, toGestion(row)]));
  items.forEach(item => {
    const found = (item.cles || [item.cle]).map(key => byKey.get(key)).filter(Boolean)
      .sort((a, b) => new Date(b.modifieAt) - new Date(a.modifieAt))[0];
    item.gestion = found ? { ...found, nouvelleReponse: found.statut === 'traite' && Boolean(item.dernierRecu) && new Date(item.dernierRecu) > new Date(found.modifieAt) } : null;
  });
  return items;
}

async function equipe() {
  const { rows } = await db.query(`SELECT id, COALESCE(NULLIF(full_name, ''), username) AS nom FROM users WHERE role = 'admin' ORDER BY nom`);
  return rows;
}

// Un message sans statut, ni personne, ni étiquette sort du suivi : sa ligne n'a plus de raison d'être.
async function update(snapshot, fields, author, compte) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [before] } = await client.query('SELECT statut, assigne_id FROM mail_gestion WHERE compte_id = $2 AND cle = $1 FOR UPDATE', [snapshot.cle, compte]);
    const assigne = fields.assigne !== undefined ? fields.assigne : (before ? before.assigne_id : null);
    let statut = fields.statut !== undefined ? fields.statut : (before ? before.statut : null);
    // Attribuer un message sans statut le met en file : sinon il ne serait visible que dans son dossier.
    if (fields.assigne && !statut) statut = 'a_traiter';
    await client.query(
      `INSERT INTO mail_gestion (cle, statut, assigne_id, dossier, uid, sujet, expediteur_nom, expediteur_email, date_message, modifie_par, compte_id, modifie_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
       ON CONFLICT (compte_id, cle) DO UPDATE SET statut = $2, assigne_id = $3, dossier = $4, uid = $5, modifie_par = $10, modifie_at = NOW()`,
      [snapshot.cle, statut, assigne, snapshot.dossier, snapshot.uid, snapshot.sujet, snapshot.de.name, snapshot.de.address, snapshot.date, author, compte]
    );
    if (fields.tags !== undefined) {
      await client.query('DELETE FROM mail_gestion_tags WHERE compte_id = $2 AND cle = $1', [snapshot.cle, compte]);
      if (fields.tags.length) {
        await client.query('INSERT INTO mail_gestion_tags (cle, tag_id, compte_id) SELECT $1, UNNEST($2::int[]), $3 ON CONFLICT DO NOTHING', [snapshot.cle, fields.tags, compte]);
      }
    }
    await client.query(
      `DELETE FROM mail_gestion g WHERE g.compte_id = $2 AND g.cle = $1 AND g.statut IS NULL AND g.assigne_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM mail_gestion_tags gt WHERE gt.compte_id = g.compte_id AND gt.cle = g.cle)`,
      [snapshot.cle, compte]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const [item] = await attach([{ cle: snapshot.cle }], compte);
  return item.gestion;
}

async function validate({ statut, assigne, tags }) {
  const fields = {};
  if (statut !== undefined) {
    if (statut !== null && !isStatut(statut)) throw refused('Statut invalide.');
    fields.statut = statut;
  }
  if (assigne !== undefined) {
    if (assigne !== null) {
      const { rowCount } = await db.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'admin'`, [Number(assigne) || 0]);
      if (!rowCount) throw refused('Cette personne n\'a pas accès à la messagerie.');
    }
    fields.assigne = assigne === null ? null : Number(assigne);
  }
  if (tags !== undefined) {
    const ids = [...new Set((Array.isArray(tags) ? tags : []).map(Number).filter(Number.isInteger))];
    const { rows } = await db.query('SELECT id FROM mail_tags WHERE id = ANY($1)', [ids]);
    if (rows.length !== ids.length) throw refused('Étiquette introuvable.');
    fields.tags = ids;
  }
  return fields;
}

// Les vues « à traiter » et « à moi » montrent le travail restant : un message traité n'y figure plus.
function filterSql(vue, userId) {
  if (vue.statut && isStatut(vue.statut)) return { where: 'g.statut = $1', params: [vue.statut] };
  if (vue.tag) return { where: 'EXISTS (SELECT 1 FROM mail_gestion_tags gt WHERE gt.compte_id = g.compte_id AND gt.cle = g.cle AND gt.tag_id = $1)', params: [Number(vue.tag) || 0] };
  if (vue.assigne === 'moi') return { where: `g.assigne_id = $1 AND g.statut IS DISTINCT FROM 'traite'`, params: [userId] };
  return null;
}

async function list(vue, userId, { page = 1, perPage = 50, compte = 0 } = {}) {
  const filter = filterSql(vue, userId);
  if (!filter) throw refused('Vue inconnue.');
  const scope = `g.compte_id = $${filter.params.length + 1}`;
  const { rows: [{ count }] } = await db.query(`SELECT COUNT(*)::int AS count FROM mail_gestion g WHERE ${filter.where} AND ${scope}`, [...filter.params, compte]);
  const { rows } = await db.query(
    `${GESTION_SELECT}, g.dossier, g.uid, g.sujet, g.expediteur_nom, g.expediteur_email, g.date_message
       FROM mail_gestion g LEFT JOIN users u ON u.id = g.assigne_id
      WHERE ${filter.where} AND ${scope} ORDER BY g.date_message DESC
      LIMIT $${filter.params.length + 2} OFFSET $${filter.params.length + 3}`,
    [...filter.params, compte, perPage, (page - 1) * perPage]
  );
  return {
    total: count, page, perPage,
    items: rows.map(row => ({
      cle: row.cle,
      uid: row.uid,
      dossier: row.dossier,
      sujet: row.sujet,
      de: { name: row.expediteur_nom, address: row.expediteur_email },
      date: new Date(row.date_message).toISOString(),
      lu: true,
      gestion: toGestion(row),
    })),
  };
}

async function compteurs(userId, compte) {
  const { rows: [counts] } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE statut = 'a_traiter')::int AS a_traiter,
            COUNT(*) FILTER (WHERE statut = 'en_cours')::int AS en_cours,
            COUNT(*) FILTER (WHERE statut = 'en_attente')::int AS en_attente,
            COUNT(*) FILTER (WHERE statut = 'traite')::int AS traite,
            COUNT(*) FILTER (WHERE assigne_id = $1 AND statut IS DISTINCT FROM 'traite')::int AS moi
       FROM mail_gestion WHERE compte_id = $2`,
    [userId, compte]
  );
  return counts;
}

async function listTags(compte) {
  const { rows } = await db.query(
    `SELECT t.id, t.nom, t.couleur, COUNT(gt.cle)::int AS messages
       FROM mail_tags t LEFT JOIN mail_gestion_tags gt ON gt.tag_id = t.id AND gt.compte_id = $1
      GROUP BY t.id ORDER BY LOWER(t.nom)`,
    [compte]
  );
  return rows;
}

function tagFields(raw) {
  const nom = String(raw.nom == null ? '' : raw.nom).trim();
  if (!nom) throw refused('Nom de l\'étiquette manquant.');
  if (nom.length > 40) throw refused('Nom trop long : 40 caractères maximum.');
  if (!COULEURS.includes(raw.couleur)) throw refused('Couleur invalide.');
  return { nom, couleur: raw.couleur };
}

const duplicateTag = err => {
  if (err.code === '23505') throw refused('Une étiquette porte déjà ce nom.');
  throw err;
};

async function createTag(raw) {
  const { nom, couleur } = tagFields(raw);
  const { rows } = await db.query('INSERT INTO mail_tags (nom, couleur) VALUES ($1, $2) RETURNING id', [nom, couleur]).catch(duplicateTag);
  return rows[0].id;
}

async function updateTag(id, raw) {
  const { nom, couleur } = tagFields(raw);
  const { rowCount } = await db.query('UPDATE mail_tags SET nom = $1, couleur = $2 WHERE id = $3', [nom, couleur, id]).catch(duplicateTag);
  if (!rowCount) throw refused('Étiquette introuvable.');
}

async function deleteTag(id) {
  await db.query('DELETE FROM mail_tags WHERE id = $1', [id]);
  await db.query(
    `DELETE FROM mail_gestion g WHERE g.statut IS NULL AND g.assigne_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM mail_gestion_tags gt WHERE gt.compte_id = g.compte_id AND gt.cle = g.cle)`
  );
}

async function hint(cle, compte) {
  const { rows } = await db.query('SELECT dossier, uid, sujet, expediteur_email FROM mail_gestion WHERE compte_id = $2 AND cle = $1', [cle, compte]);
  return rows[0] || null;
}

const updateHint = (cle, dossier, uid, compte) => db.query('UPDATE mail_gestion SET dossier = $2, uid = $3 WHERE compte_id = $4 AND cle = $1', [cle, dossier, uid, compte]);
const forget = (keys, compte) => (keys.length
  ? Promise.all([
    db.query('DELETE FROM mail_gestion WHERE compte_id = $2 AND cle = ANY($1)', [keys, compte]),
    db.query('DELETE FROM mail_epingles WHERE compte_id = $2 AND cle = ANY($1)', [keys, compte]),
  ])
  : Promise.resolve());

// Épingles personnelles : une conversation est épinglée pour une personne dès que l'un de ses messages l'est.
async function pinned(userId, compte) {
  const { rows } = await db.query('SELECT cle FROM mail_epingles WHERE compte_id = $1 AND user_id = $2', [compte, userId]);
  return new Set(rows.map(row => row.cle));
}
const pin = (cle, userId, compte) => db.query(
  'INSERT INTO mail_epingles (compte_id, cle, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
  [compte, cle, userId]
);
const unpin = (keys, userId, compte) => db.query('DELETE FROM mail_epingles WHERE compte_id = $2 AND user_id = $3 AND cle = ANY($1)', [keys, compte, userId]);

async function folderColors(compte) {
  const { rows } = await db.query('SELECT chemin, couleur FROM mail_dossier_couleurs WHERE compte_id = $1', [compte]);
  return new Map(rows.map(row => [row.chemin, row.couleur]));
}

async function setFolderColor(chemin, couleur, compte) {
  if (couleur === null) return db.query('DELETE FROM mail_dossier_couleurs WHERE compte_id = $2 AND chemin = $1', [chemin, compte]);
  if (!COULEURS.includes(couleur)) throw refused('Couleur invalide.');
  return db.query(
    'INSERT INTO mail_dossier_couleurs (chemin, couleur, compte_id) VALUES ($1, $2, $3) ON CONFLICT (compte_id, chemin) DO UPDATE SET couleur = $2',
    [chemin, couleur, compte]
  );
}

// Un dossier renommé emporte ses sous-dossiers : leurs couleurs suivent, comme dans la boîte.
const moveFolderColors = (from, to, delimiter, compte) => db.query(
  `UPDATE mail_dossier_couleurs SET chemin = $2 || SUBSTRING(chemin FROM CHAR_LENGTH($1) + 1)
    WHERE compte_id = $4 AND (chemin = $1 OR STARTS_WITH(chemin, $1 || $3))`,
  [from, to, delimiter, compte]
);
const dropFolderColors = (path, delimiter, compte) => db.query(
  'DELETE FROM mail_dossier_couleurs WHERE compte_id = $3 AND (chemin = $1 OR STARTS_WITH(chemin, $1 || $2))',
  [path, delimiter, compte]
);

module.exports = {
  STATUTS, COULEURS, attach, equipe, update, validate, list, compteurs, listTags, createTag, updateTag, deleteTag,
  hint, updateHint, forget, pinned, pin, unpin, folderColors, setFolderColor, moveFolderColors, dropFolderColors,
};
