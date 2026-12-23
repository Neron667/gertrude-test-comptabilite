// Démarrage de la copie de TEST du site (jamais en production).
// 1. Crée les toutes premières tables, absentes des migrations du dépôt, sur une base vide.
// 2. Lance le site normalement (app.js applique ensuite toutes ses migrations).
// 3. Crée ou met à jour le compte administrateur de test défini dans les variables
//    DEMO_ADMIN_USER, DEMO_ADMIN_PASSWORD et DEMO_ADMIN_EMAIL.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const bcrypt = require('bcrypt');

const root = path.join(__dirname, '..');

// Le module Stripe refuse de se charger sans clé : une fausse clé suffit, aucun paiement n'est possible.
if (!process.env.STRIPE_SECRET_KEY) process.env.STRIPE_SECRET_KEY = 'sk_test_demo_sans_paiement';
const connection = () => (process.env.DB_URL
  ? { connectionString: process.env.DB_URL, ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false } }
  : { user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME, password: process.env.DB_PASSWORD, port: process.env.DB_PORT });

async function withClient(task) {
  const client = new Client(connection());
  await client.connect();
  try { return await task(client); } finally { await client.end(); }
}

async function prepareBase() {
  await withClient(async client => {
    await client.query(fs.readFileSync(path.join(__dirname, 'base.sql'), 'utf8'));
    for (const f of ['004_add_photo_gallery_to_billets.sql', '005_artistes_nom_nullable.sql', '006_users_newsletter.sql', '007_promo_codes.sql', '008_billets_emis_guest.sql']) {
      await client.query(fs.readFileSync(path.join(root, 'migrations', f), 'utf8'));
    }
  });
  console.log('🧪 Démo : tables de départ prêtes');
}

// Les migrations du site tournent après le démarrage : on attend la dernière avant de créer le compte.
async function ensureAdmin() {
  const username = (process.env.DEMO_ADMIN_USER || '').trim();
  const password = process.env.DEMO_ADMIN_PASSWORD || '';
  if (!username || password.length < 8) {
    console.warn('🧪 Démo : définir DEMO_ADMIN_USER et DEMO_ADMIN_PASSWORD (8 caractères minimum) pour créer le compte de test.');
    return;
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = await withClient(c => c.query(
      `SELECT to_regclass('compta_echeances') IS NOT NULL AND to_regclass('settings') IS NOT NULL
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'compta_budget_lignes' AND column_name = 'par_personne')
              AND EXISTS (SELECT 1 FROM compta_postes WHERE code = 'D-RETR') AND to_regclass('compta_biens') IS NOT NULL AND to_regclass('compta_prets') IS NOT NULL
              AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'compta_budget_versions' AND column_name = 'verrouillee')
              AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compta_frequentation_canal_check' AND pg_get_constraintdef(oid) LIKE '%absents%') AS compta,
              EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email_verified') AS verified`
    )).then(r => r.rows[0]).catch(() => ({}));
    if (ready.compta && ready.verified) break;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  const hash = await bcrypt.hash(password, 12);
  const email = (process.env.DEMO_ADMIN_EMAIL || `${username}@demo.invalid`).trim();
  await withClient(c => c.query(
    `INSERT INTO users (username, password, email, full_name, role, email_verified)
     VALUES ($1, $2, $3, $1, 'admin', true)
     ON CONFLICT (username) DO UPDATE SET password = EXCLUDED.password, email = EXCLUDED.email, role = 'admin', email_verified = true`,
    [username, hash, email]
  ));
  console.log(`🧪 Démo : compte administrateur « ${username} » prêt. Connexion sur /auth/login puis /admin/comptabilite`);
}

// Comptes réels du festival (bilan 2025-2026, éditions 2025 et 2026) : une seule fois, sauf DEMO_IMPORT=false.
async function importDonnees() {
  if (process.env.DEMO_IMPORT === 'false') return;
  const { importGertrude, correctifs } = require('./import-gertrude');
  const imported = await withClient(client => importGertrude(client));
  await withClient(client => correctifs(client));
  // v2 : comptes 2026-2027 reconstruits depuis l'extrait ING (remplace la partie 2026 de la v1)
  const { Pool } = require('pg');
  const pool = new Pool(connection());
  try {
    const { importGertrudeV2 } = require('./import-gertrude-v2');
    if (await importGertrudeV2(pool, require(path.join(root, 'utils/comptaGestion')))) {
      console.log('🧪 Démo : comptes 2026-2027 reconstruits depuis l\'extrait ING (solde 1 124,32 €)');
    }
    // Corrections du 22/12/2026 (une fois)
    const { importGertrudeV3, importGertrudeV4, importGertrudeV5, importGertrudeV6, importGertrudeV7, importGertrudeV8, importGertrudeV9, importGertrudeV10, importGertrudeV11, importGertrudeV12 } = require('./import-gertrude-v3');
    const journal = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV3(pool, require(path.join(root, 'utils/comptaGestion')));
    if (journal) {
      console.log('🧪 Démo : corrections du 22/12/2026 appliquées');
      for (const ligne of journal) console.log(`   · ${ligne}`);
    }
    const journal4 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV4(pool);
    if (journal4 && journal4.length) {
      console.log('🧪 Démo : billets payés et personnes présentes');
      for (const ligne of journal4) console.log(`   · ${ligne}`);
    }
    const journal5 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV5(pool, require(path.join(root, 'utils/comptaGestion')));
    if (journal5 && journal5.length) {
      console.log('🧪 Démo : corrections du 23/12/2026');
      for (const ligne of journal5) console.log(`   · ${ligne}`);
    }
    const journal6 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV6(pool);
    if (journal6 && journal6.length) {
      console.log('🧪 Démo : entrées en liquide et sponsors');
      for (const ligne of journal6) console.log(`   · ${ligne}`);
    }
    const journal7 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV7(pool);
    if (journal7 && journal7.length) {
      console.log('🧪 Démo : rapprochement bancaire');
      for (const ligne of journal7) console.log(`   · ${ligne}`);
    }
    const journal8 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV8(pool);
    if (journal8 && journal8.length) {
      console.log('🧪 Démo : cotisations');
      for (const ligne of journal8) console.log(`   · ${ligne}`);
    }
    const journal10 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV10(pool);
    if (journal10 && journal10.length) {
      console.log('🧪 Démo : doublons de cotisation et petites dépenses');
      for (const ligne of journal10) console.log(`   · ${ligne}`);
    }
    const journal11 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV11(pool);
    if (journal11 && journal11.length) {
      console.log('🧪 Démo : stocks et matériel au patrimoine');
      for (const ligne of journal11) console.log(`   · ${ligne}`);
    }
    const journal12 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV12(pool);
    if (journal12 && journal12.length) {
      console.log('🧪 Démo : matériel prêté');
      for (const ligne of journal12) console.log(`   · ${ligne}`);
    }
    const journal9 = process.env.DEMO_CORRECTIONS === 'false' ? null : await importGertrudeV9(pool, require(path.join(root, 'utils/comptaGestion')));
    if (journal9 && journal9.length) {
      console.log('🧪 Démo : sponsoring, compte de Bernard et trésorerie');
      for (const ligne of journal9) console.log(`   · ${ligne}`);
    }
    // Hypothèses du budget 2027 : posées si aucune simulation au format lié au journal n'existe encore
    const ed2027 = (await pool.query('SELECT id FROM editions WHERE annee = 2027 ORDER BY id LIMIT 1')).rows[0];
    if (ed2027) {
      const cle = `simulateur_${ed2027.id}`;
      const actuel = (await pool.query('SELECT valeur FROM compta_parametres WHERE cle = $1', [cle])).rows[0];
      let format2 = false;
      try { format2 = !!actuel && JSON.parse(actuel.valeur).v === 2; } catch { format2 = false; }
      if (!format2) {
        if (actuel) {
          await pool.query(`INSERT INTO compta_parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur`, [`${cle}_ancien`, actuel.valeur]);
        }
        await pool.query(`INSERT INTO compta_parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur`,
          [cle, JSON.stringify(require('./simulation-2027'))]);
        console.log('🧪 Démo : hypothèses du budget 2027 enregistrées (simulateur lié au journal)');
      }
    }
  } finally {
    await pool.end();
  }
  await require(path.join(root, 'utils/editions')).refresh();
  if (imported) {
    console.log('🧪 Démo : comptes du festival importés (bilan 2025-2026, éditions 2025 et 2026)');
  }
}

(async () => {
  await prepareBase();
  require(path.join(root, 'app.js'));
  ensureAdmin()
    .then(importDonnees)
    .catch(err => console.error('🧪 Démo : préparation incomplète —', err.message));
})().catch(err => {
  console.error('🧪 Démo : démarrage impossible —', err);
  process.exit(1);
});
