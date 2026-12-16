/* Vérification de santé des systèmes — Security Center.
   Sept checks réels (DB, schéma, Stripe, webhook, Brevo, stockage, PDF),
   exécutés au démarrage puis toutes les 12 h, ou à la demande depuis le panel.
   Les appels externes (Stripe, Brevo) sont en lecture seule et légers ;
   l'intervalle long évite de consommer de la bande passante pour rien.
   Dernier résultat persisté dans DATA_DIR/system_health.json. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const errorLog = require('./errorLog');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const STATE_FILE = path.join(DATA_DIR, 'system_health.json');
const INTERVALLE_MS = 12 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;

let lastRun = null;
let history = []; // 90 derniers runs : { ts, allOk, ko: [ids], ms } — façon status page
let running = null; // promesse du run en cours (verrou anti-concurrence)

// ── Définition des checks ────────────────────────────
const CHECKS = [
  {
    id: 'db',
    label: 'Base de données PostgreSQL',
    async run() {
      const db = require('../app');
      await db.query('SELECT 1');
      return 'Connexion et requête OK';
    }
  },
  {
    id: 'schema',
    label: 'Schéma DB (migrations)',
    async run() {
      const db = require('../app');
      // Colonnes introduites par les dernières migrations : si elles manquent,
      // une migration n'a pas tourné au démarrage
      const { rows } = await db.query(`
        SELECT
          (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'billets'      AND column_name = 'stock')        AS c1,
          (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'billets_emis' AND column_name = 'email_envoye') AS c2
      `);
      if (rows[0].c1 === '0' || rows[0].c1 === 0) throw new Error('colonne billets.stock absente (migration 018)');
      if (rows[0].c2 === '0' || rows[0].c2 === 0) throw new Error('colonne billets_emis.email_envoye absente (migration 019)');
      return 'Migrations appliquées';
    }
  },
  {
    id: 'stripe',
    label: 'API Stripe (paiements)',
    async run() {
      if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY non configurée');
      const stripe = require('../config/stripe');
      await stripe.balance.retrieve(); // lecture seule, très léger
      const mode = process.env.STRIPE_SECRET_KEY.startsWith('sk_live') ? 'live' : 'test';
      return `Clé valide (mode ${mode})`;
    }
  },
  {
    id: 'webhook',
    label: 'Webhook Stripe (config)',
    async run() {
      if (!process.env.STRIPE_WEBHOOK_SECRET) throw new Error('STRIPE_WEBHOOK_SECRET non configurée — les paiements ne généreraient aucun billet');
      return 'Secret de signature configuré';
    }
  },
  {
    id: 'email',
    label: 'Email Brevo',
    async run() {
      if (!process.env.BREVO_API_KEY) throw new Error('BREVO_API_KEY non configurée — aucun email ne partirait');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS - 500);
      try {
        const res = await fetch('https://api.brevo.com/v3/account', {
          headers: { 'api-key': process.env.BREVO_API_KEY },
          signal: ctrl.signal
        });
        if (!res.ok) throw new Error(`API Brevo : HTTP ${res.status} (clé invalide ou compte bloqué)`);
        const acc = await res.json();
        const credits = acc.plan && acc.plan.find(p => typeof p.credits === 'number');
        return credits ? `Compte OK — ${credits.credits} crédits restants` : 'Compte OK';
      } finally {
        clearTimeout(t);
      }
    }
  },
  {
    id: 'storage',
    label: 'Stockage (volume persistant)',
    async run() {
      const ticketDir = path.join(DATA_DIR, 'tickets');
      if (!fs.existsSync(ticketDir)) throw new Error(`dossier ${ticketDir} introuvable`);
      // Écriture + relecture + suppression d'un fichier témoin
      const probe = path.join(DATA_DIR, `.health_${crypto.randomBytes(4).toString('hex')}`);
      fs.writeFileSync(probe, 'ok');
      const lu = fs.readFileSync(probe, 'utf8');
      fs.unlinkSync(probe);
      if (lu !== 'ok') throw new Error('relecture incohérente');
      return 'Écriture / lecture OK';
    }
  },
  {
    id: 'pdf',
    label: 'Génération PDF (billets)',
    async run() {
      const PDFDocument = require('pdfkit');
      await new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A6' });
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => {
          Buffer.concat(chunks).length > 200 ? resolve() : reject(new Error('PDF vide'));
        });
        doc.on('error', reject);
        doc.text('health check');
        doc.end();
      });
      return 'Moteur PDFKit opérationnel';
    }
  }
];

// ── Exécution ────────────────────────────────────────
function avecTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`délai dépassé (${ms / 1000} s)`)), ms))
  ]);
}

async function run(trigger = 'manuel') {
  if (running) return running; // un run à la fois
  running = (async () => {
    const startedAt = Date.now();
    const results = [];
    for (const check of CHECKS) {
      const t0 = Date.now();
      try {
        const detail = await avecTimeout(check.run(), TIMEOUT_MS);
        results.push({ id: check.id, label: check.label, ok: true, detail, ms: Date.now() - t0 });
      } catch (err) {
        results.push({ id: check.id, label: check.label, ok: false, detail: err.message, ms: Date.now() - t0 });
      }
    }
    lastRun = {
      ts: startedAt,
      durationMs: Date.now() - startedAt,
      trigger,
      allOk: results.every(r => r.ok),
      results
    };
    history.push({
      ts: startedAt,
      allOk: lastRun.allOk,
      ko: results.filter(r => !r.ok).map(r => r.id),
      ms: lastRun.durationMs
    });
    if (history.length > 90) history = history.slice(-90);

    // Les échecs des runs planifiés remontent dans le flux d'erreurs (un run
    // manuel sert à diagnostiquer : pas de doublon dans le journal)
    if (trigger !== 'manuel') {
      for (const r of results.filter(x => !x.ok)) {
        errorLog.record('internal', `Vérification « ${r.label} » en échec — ${r.detail}`, '/admin/security');
      }
    }

    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify({ lastRun, history }));
    } catch (_) { /* volume indisponible : le check storage le signale déjà */ }

    return lastRun;
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
}

function getState() {
  return {
    lastRun,
    history,
    running: running !== null,
    intervalHours: INTERVALLE_MS / 3600000
  };
}

function start() {
  // Recharge le dernier état (survit au redéploiement)
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (saved.lastRun) {
      lastRun = saved.lastRun;
      history = Array.isArray(saved.history) ? saved.history : [];
    } else if (saved.results) {
      lastRun = saved; // ancien format (lastRun seul)
    }
  } catch (_) { /* premier démarrage */ }

  // Premier run peu après le boot (laisse la DB et les migrations se poser),
  // puis toutes les 12 h — unref() pour ne pas retenir le process
  setTimeout(() => run('demarrage').catch(() => {}), 15 * 1000).unref();
  setInterval(() => run('auto').catch(() => {}), INTERVALLE_MS).unref();
}

module.exports = { run, getState, start };
