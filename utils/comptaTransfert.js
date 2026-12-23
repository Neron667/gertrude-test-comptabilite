// Sauvegarde complète de la comptabilité et import dans un autre site (copie de test → vrai site).
// La sauvegarde est un ZIP : donnees.json (toutes les tables compta_*, ligne par ligne, identifiants
// compris) et les justificatifs. À l'import, les éditions sont retrouvées par leur année, les membres
// reliés aux comptes du site par leur adresse e-mail, et la comptabilité du site est remplacée en une
// seule transaction, après une copie de sécurité de ce qu'elle contenait.
const fs = require('fs');
const path = require('path');
const C = require('./compta');
const G = require('./comptaGestion');
const { createZip, readZip } = require('./zip');

const FORMAT = 'gertrude-comptabilite';
const VERSION = 1;
// Ordre d'insertion : une table vient après celles qu'elle référence
const TABLES = [
  'compta_exercices', 'compta_comptes', 'compta_postes', 'compta_parametres', 'compta_membres', 'compta_soldes_ouverture',
  'compta_budgets', 'compta_budgets_edition', 'compta_budget_versions', 'compta_budget_lignes', 'compta_edition_hors_journal',
  'compta_subsides', 'compta_caisses', 'compta_caisse_paiements', 'compta_ecritures', 'compta_historique',
  'compta_banque_imports', 'compta_banque_lignes', 'compta_rapprochements', 'compta_frequentation', 'compta_echeances',
  'compta_biens', 'compta_prets',
];
const AVEC_EDITION = ['compta_budgets_edition', 'compta_budget_versions', 'compta_edition_hors_journal', 'compta_subsides', 'compta_caisses', 'compta_ecritures', 'compta_frequentation'];
const FICHIER_SUR = /^[a-f0-9]{32}\.(pdf|jpg|jpeg|png|webp)$/;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

async function tablesPresentes(db) {
  const { rows } = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ANY($1)`, [TABLES]);
  const set = new Set(rows.map(r => r.table_name));
  return TABLES.filter(t => set.has(t));
}

// Dernière date connue de la comptabilité : les pièces réglées et les extraits importés jusque-là sont au journal
async function dateArret(db) {
  const { rows } = await db.query(
    `SELECT GREATEST((SELECT MAX(date_operation) FROM compta_banque_lignes), (SELECT MAX(date_reglement) FROM compta_ecritures WHERE NOT annulee))::text AS d`);
  return rows[0].d || C.today();
}

async function exporter(db, { fileDir, auteur }) {
  const tables = {};
  for (const t of await tablesPresentes(db)) {
    tables[t] = (await db.query(`SELECT COALESCE(json_agg(row_to_json(x)), '[]'::json) AS rows FROM ${t} x`)).rows[0].rows;
  }
  const editions = (await db.query('SELECT id, annee, nom FROM editions ORDER BY annee')).rows;
  const userIds = [...new Set((tables.compta_membres || []).map(m => m.user_id).filter(Boolean))];
  const utilisateurs = userIds.length ? (await db.query('SELECT id, LOWER(email) AS email FROM users WHERE id = ANY($1)', [userIds])).rows : [];
  // État des sponsors du site d'origine : à comparer avec le module Sponsors du site d'arrivée
  const sponsors = (await db.query(
    `SELECT f.nom, ed.annee, se.statut, se.montant::float AS montant FROM sponsor_editions se
       JOIN sponsor_fiches f ON f.id = se.fiche_id JOIN editions ed ON ed.id = se.edition_id ORDER BY ed.annee, f.nom`).catch(() => ({ rows: [] }))).rows;
  const entries = [];
  const fichiers = [...new Set((tables.compta_ecritures || []).map(e => e.justificatif_fichier).filter(Boolean))];
  const manquants = [];
  for (const f of fichiers) {
    const file = path.join(fileDir, path.basename(f));
    if (FICHIER_SUR.test(path.basename(f)) && fs.existsSync(file)) entries.push({ name: `justificatifs/${path.basename(f)}`, data: fs.readFileSync(file) });
    else manquants.push(f);
  }
  const donnees = { format: FORMAT, version: VERSION, cree_le: new Date().toISOString(), auteur, arret: await dateArret(db), editions, utilisateurs, sponsors, fichiers_manquants: manquants, tables };
  const compte = Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length]));
  entries.unshift({ name: 'donnees.json', data: JSON.stringify(donnees) });
  entries.unshift({ name: 'LISEZ-MOI.txt', data: [
    'Sauvegarde complète de la comptabilité (module Comptabilité du panel).',
    `Créée le ${C.frDate(C.today())} par ${auteur}. Données connues jusqu'au ${C.frDate(donnees.arret)}.`,
    'Pour la recharger : Comptabilité > Paramètres > Sauvegarde et transfert > Importer (compte administrateur).',
    '',
    ...Object.entries(compte).map(([t, n]) => `${t} : ${n}`),
    `justificatifs : ${entries.length - 1}${manquants.length ? ` (${manquants.length} introuvable(s) sur le serveur d'origine)` : ''}`,
  ].join('\r\n') });
  return { zip: createZip(entries), compte, justificatifs: fichiers.length - manquants.length, manquants: manquants.length, arret: donnees.arret };
}

// Lecture et contrôles, sans rien écrire : ce que l'import ferait
async function analyser(db, buf) {
  let files;
  try { files = readZip(buf); } catch (err) { throw new Error(`Sauvegarde illisible : ${err.message}`); }
  const json = files.get('donnees.json');
  if (!json) throw new Error('Ce fichier n\'est pas une sauvegarde de la comptabilité (donnees.json absent).');
  let data;
  try { data = JSON.parse(json.toString('utf8')); } catch { throw new Error('Sauvegarde abîmée : donnees.json illisible.'); }
  if (data.format !== FORMAT || !data.tables) throw new Error('Ce fichier n\'est pas une sauvegarde de la comptabilité.');
  if (data.version > VERSION) throw new Error('Sauvegarde faite avec une version plus récente du module : mettre le site à jour d\'abord.');
  const presentes = await tablesPresentes(db);
  const absentes = Object.keys(data.tables).filter(t => (data.tables[t] || []).length && !presentes.includes(t));
  if (absentes.length) throw new Error(`Le module de ce site est incomplet (tables absentes : ${absentes.join(', ')}). Déployer toutes les migrations d'abord.`);
  // Éditions : par année
  const ici = (await db.query('SELECT id, annee, nom FROM editions')).rows;
  const editions = new Map();
  for (const e of data.editions || []) {
    const cible = ici.find(x => x.annee === e.annee);
    if (cible) editions.set(e.id, cible.id);
  }
  const utilisees = new Set();
  for (const t of AVEC_EDITION) for (const r of data.tables[t] || []) if (r.edition_id) utilisees.add(r.edition_id);
  for (const p of data.tables.compta_parametres || []) {
    const m = /^simulateur_(\d+)$/.exec(p.cle);
    if (m) utilisees.add(Number(m[1]));
  }
  const manquantes = [...utilisees].filter(id => !editions.has(id)).map(id => (data.editions.find(e => e.id === id) || { annee: `#${id}` }).annee);
  if (manquantes.length) throw new Error(`Créer d'abord dans le panel les éditions ${manquantes.sort().join(', ')} : la comptabilité y fait référence.`);
  // Membres reliés à un compte du site : par l'adresse e-mail
  const emails = new Map((data.utilisateurs || []).map(u => [u.id, u.email]));
  const usersIci = emails.size ? (await db.query('SELECT id, LOWER(email) AS email FROM users WHERE LOWER(email) = ANY($1)', [[...emails.values()]])).rows : [];
  const utilisateurs = new Map([...emails].map(([id, email]) => [id, (usersIci.find(u => u.email === email) || {}).id || null]));
  const existant = (await db.query(
    `SELECT (SELECT COUNT(*) FROM compta_ecritures)::int AS ecritures, (SELECT COUNT(*) FROM compta_membres)::int AS membres,
            (SELECT COUNT(*) FROM compta_banque_lignes)::int AS banque`)).rows[0];
  const fichiers = [...files.keys()].filter(n => n.startsWith('justificatifs/'));
  return { files, data, editions, utilisateurs, existant, vide: !existant.ecritures && !existant.membres && !existant.banque, fichiers: fichiers.length,
    compte: Object.fromEntries(Object.entries(data.tables).map(([t, r]) => [t, r.length])) };
}

function transformer(t, rows, { editions, utilisateurs }) {
  const ed = id => (id ? editions.get(id) || null : id);
  return rows.map(r0 => {
    const r = { ...r0 };
    if (AVEC_EDITION.includes(t) && 'edition_id' in r) r.edition_id = ed(r.edition_id);
    if (t === 'compta_ecritures') r.cree_par_id = null;
    if (t === 'compta_membres') r.user_id = r.user_id ? utilisateurs.get(r.user_id) || null : null;
    if (t === 'compta_historique') {
      for (const k of ['avant', 'apres']) if (r[k] && r[k].edition_id) r[k] = { ...r[k], edition_id: ed(r[k].edition_id) };
    }
    if (t === 'compta_parametres') {
      const m = /^simulateur_(\d+)$/.exec(r.cle);
      if (m) r.cle = `simulateur_${ed(Number(m[1]))}`;
      if (/^ag_\d+$/.test(r.cle)) {
        try { const ag = JSON.parse(r.valeur); if (ag && ag.editionId) { ag.editionId = ed(ag.editionId); r.valeur = JSON.stringify(ag); } } catch { /* valeur gardée telle quelle */ }
      }
    }
    return r;
  }).filter(r => !(t === 'compta_parametres' && r.cle === 'reprise_ignores'));
}

async function importer(db, buf, { fileDir, auteur, remplacer = false, dossierSecurite }) {
  const a = await analyser(db, buf);
  if (!a.vide && !remplacer) {
    throw new Error(`La comptabilité de ce site contient déjà des données (${a.existant.ecritures} écritures, ${a.existant.membres} membres, ${a.existant.banque} mouvements bancaires). Cocher « Remplacer » pour les remplacer par la sauvegarde.`);
  }
  // Copie de sécurité de la comptabilité actuelle, gardée sur le serveur
  let securite = null;
  if (dossierSecurite) {
    fs.mkdirSync(dossierSecurite, { recursive: true });
    const avant = await exporter(db, { fileDir, auteur: `${auteur} (copie avant import)` });
    securite = path.join(dossierSecurite, `avant-import-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`);
    fs.writeFileSync(securite, avant.zip);
  }
  const presentes = await tablesPresentes(db);
  const client = await db.connect();
  const inseres = {};
  try {
    await client.query('BEGIN');
    await client.query(`TRUNCATE ${presentes.join(', ')} RESTART IDENTITY CASCADE`);
    for (const t of presentes) {
      const rows = transformer(t, a.data.tables[t] || [], a);
      inseres[t] = rows.length;
      if (!rows.length) continue;
      const colonnesTable = (await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [t])).rows.map(r => r.column_name);
      const cles = new Set();
      for (const r of rows) for (const k of Object.keys(r)) cles.add(k);
      const cols = colonnesTable.filter(c => cles.has(c)).map(c => `"${c}"`).join(', ');
      // Par paquets : une très grosse table ne tient pas dans un seul paramètre
      for (let i = 0; i < rows.length; i += 2000) {
        await client.query(`INSERT INTO ${t} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${t}, $1::json)`, [JSON.stringify(rows.slice(i, i + 2000))]);
      }
      if (colonnesTable.includes('id')) {
        await client.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST(COALESCE(MAX(id), 0), 1), COALESCE(MAX(id), 0) > 0) FROM ${t}`);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error(`Import annulé, rien n'a changé : ${err.message}`);
  } finally {
    client.release();
  }
  // Justificatifs
  fs.mkdirSync(fileDir, { recursive: true });
  let ecrits = 0;
  for (const [nom, data] of a.files) {
    if (!nom.startsWith('justificatifs/')) continue;
    const base = path.basename(nom);
    if (!FICHIER_SUR.test(base)) continue;
    const cible = path.join(fileDir, base);
    if (!fs.existsSync(cible)) { fs.writeFileSync(cible, data); ecrits++; }
  }
  // Pièces des autres modules déjà présentes dans le journal importé : à ne pas reprendre une seconde fois
  const ignores = await marquerDejaRepris(db, a.data);
  // Contrôle : soldes et résultats recalculés sur ce site
  const exercices = await C.listExercices(db);
  const courant = C.containing(exercices, C.today()) || exercices[0];
  const comptes = courant ? (await C.soldesComptes(db, courant, C.today())).filter(c => c.solde || c.actif).map(c => ({ nom: c.nom, type: c.type, solde: c.solde })) : [];
  const editionsResultats = [];
  for (const [ancien, nouveau] of a.editions) {
    if (!(a.data.tables.compta_ecritures || []).some(e => e.edition_id === ancien)) continue;
    const r = await C.rapportEdition(db, nouveau, null);
    const e = (a.data.editions || []).find(x => x.id === ancien);
    editionsResultats.push({ annee: e.annee, recettes: r.recettes.total, depenses: r.depenses.total, resultat: r.resultat.total });
  }
  return {
    inseres, justificatifs: ecrits, justificatifsDansSauvegarde: a.fichiers, manquantsOrigine: (a.data.fichiers_manquants || []).length,
    securite: securite && path.basename(securite), arret: a.data.arret, comptes, editions: editionsResultats,
    sponsors: await comparerSponsors(db, a.data.sponsors || []), ignores,
  };
}

// Sponsors : statut du site d'origine (vérifié avec la trésorerie) face au module Sponsors de ce site
async function comparerSponsors(db, origine) {
  const ici = (await db.query(
    `SELECT f.nom, ed.annee, se.statut, se.montant::float AS montant FROM sponsor_editions se
       JOIN sponsor_fiches f ON f.id = se.fiche_id JOIN editions ed ON ed.id = se.edition_id`).catch(() => ({ rows: [] }))).rows;
  const out = [];
  for (const s of origine) {
    const x = ici.find(i => i.annee === s.annee && norm(i.nom) === norm(s.nom));
    if (!x) out.push({ ...s, ici: null, ecart: 'absent de ce site' });
    else if (x.statut !== s.statut || Math.round((x.montant || 0) * 100) !== Math.round((s.montant || 0) * 100)) {
      out.push({ ...s, ici: x.statut, montantIci: x.montant, ecart: x.statut !== s.statut ? 'statut différent' : 'montant différent' });
    }
  }
  return out;
}

// Les notes de frais remboursées, sponsors payés et demandes reçues jusqu'à la date de la sauvegarde sont
// déjà au journal (reconstitué depuis les extraits) ; un sponsor refusé sur le site d'origine aussi.
// On les écarte de « Reprendre les autres modules » pour ne pas créer de doublons.
async function marquerDejaRepris(db, data) {
  const arret = data.arret || C.today();
  const refuses = (data.sponsors || []).filter(s => s.statut === 'refuse');
  const editions = new Map((await db.query('SELECT id, annee FROM editions')).rows.map(e => [e.id, e.annee]));
  const r = await G.aReprendre(db, { sansIgnores: true });
  const ign = {
    note_de_frais: r.notes.filter(n => n.date_reglement && n.date_reglement <= arret).map(n => n.id),
    sponsor: r.sponsors.filter(s => (s.statut === 'paye' && s.date_piece <= arret)
      || refuses.some(x => x.annee === editions.get(s.edition_id) && norm(x.nom) === norm(s.nom))).map(s => s.id),
    demande_paiement: r.demandes.filter(d => d.statut === 'recu' && d.date_reglement && d.date_reglement <= arret).map(d => d.id),
  };
  await G.setParametre(db, 'reprise_ignores', JSON.stringify(ign));
  return {
    notes: r.notes.filter(n => ign.note_de_frais.includes(n.id)).map(n => `${n.objet} (${C.euro(n.montant)})`),
    sponsors: r.sponsors.filter(s => ign.sponsor.includes(s.id)).map(s => `${s.nom} ${editions.get(s.edition_id) || ''} (${s.statut})`),
    demandes: r.demandes.filter(d => ign.demande_paiement.includes(d.id)).map(d => `${d.objet} (${C.euro(d.montant)})`),
    restants: {
      notes: r.notes.filter(n => !ign.note_de_frais.includes(n.id)).length,
      sponsors: r.sponsors.filter(s => !ign.sponsor.includes(s.id)).length,
      demandes: r.demandes.filter(d => !ign.demande_paiement.includes(d.id)).length,
    },
  };
}

module.exports = { exporter, analyser, importer, comparerSponsors, TABLES };
