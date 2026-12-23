// Comptabilité, deuxième vague : écritures créées par le programme (banque, caisses, autres modules),
// membres et cotisations, caisses, fréquentation, subsides, versions de budget, seuil de rentabilité,
// échéances et alertes.
const fs = require('fs');
const path = require('path');
const C = require('./compta');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');

async function parametre(db, cle, defaut) {
  const { rows } = await db.query('SELECT valeur FROM compta_parametres WHERE cle = $1', [cle]).catch(() => ({ rows: [] }));
  return rows.length ? rows[0].valeur : defaut;
}
async function setParametre(db, cle, valeur) {
  await db.query('INSERT INTO compta_parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur', [cle, String(valeur)]);
}

const posteIds = async db => Object.fromEntries((await db.query('SELECT id, code FROM compta_postes')).rows.map(r => [r.code, r.id]));

// Écriture créée par le programme, dans une transaction ouverte : mêmes règles que la saisie
// (exercice ouvert, numéro continu) et une ligne d'historique.
async function insererEcriture(client, f, { auteur, exercices }) {
  const exercice = C.checkDateWritable(exercices, f.date_piece, 'Date de la pièce');
  if (f.date_reglement) C.checkDateWritable(exercices, f.date_reglement, 'Date de règlement');
  const numero = await C.nextNumero(client, exercice.id);
  const { rows } = await client.query(
    `INSERT INTO compta_ecritures (exercice_id, numero, sens, poste_id, compte_id, compte_dest_id, montant, libelle, tiers, date_piece, date_reglement,
                                   date_echeance, reference, etiquette, edition_id, note, justificatif_fichier, justificatif_nom, source, source_id,
                                   membre_id, periode_cotisation, cree_par_nom)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING *`,
    [exercice.id, numero, f.sens, f.poste_id || null, f.compte_id || null, f.compte_dest_id || null, Number(f.montant).toFixed(2), f.libelle,
      f.tiers || null, f.date_piece, f.date_reglement || null, f.date_echeance || null, f.reference || null, f.etiquette || null,
      f.edition_id || null, f.note || null, f.justificatif_fichier || null, f.justificatif_nom || null, f.source || 'manuel', f.source_id || null,
      f.membre_id || null, f.periode_cotisation || null, auteur]
  );
  await client.query(`INSERT INTO compta_historique (ecriture_id, action, auteur_nom, apres) VALUES ($1, 'creation', $2, $3)`,
    [rows[0].id, auteur, JSON.stringify(C.snapshot(rows[0]))]);
  return { ...rows[0], piece: C.pieceLabel(exercice.code, numero) };
}

async function transaction(db, fn) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ── Reprise des autres modules du site ──
// Notes de frais remboursées → dépense réglée ; sponsors en accord ou payés → recette de sponsoring
// (à encaisser tant que l'argent n'est pas reçu ; c'est le rapprochement bancaire qui la règle) ;
// demandes de paiement → recette, réglée si le module la dit reçue. Chaque pièce n'est reprise qu'une
// fois (source + identifiant). Un sponsor déjà saisi à la main au journal (même édition, même nom) ne
// l'est pas une seconde fois. Une édition tenue hors journal (montants par poste) n'est jamais reprise :
// ses sponsors et ses frais y sont déjà comptés.
const CATEGORIES_NOTES = {
  'Hébergement et logiciels': 'D-LOGI', Matériel: 'D-LOC', Artistes: 'D-ART', Communication: 'D-COM', Logistique: 'D-LOG',
  Sécurité: 'D-SECU', Restauration: 'D-BAR', Administratif: 'D-ADM', Autre: 'D-AUTR',
};

// Les pièces écartées à l'import d'une sauvegarde (déjà au journal) ne sont plus proposées : clé reprise_ignores.
async function aReprendre(db, { sansIgnores = false } = {}) {
  const q = async (sql) => (await db.query(sql).catch(err => {
    if (err.code === '42P01') return { rows: [] };
    throw err;
  })).rows;
  const [notes, sponsors, demandes, manuels] = await Promise.all([
    q(`SELECT d.id, d.edition_id, d.objet, d.fournisseur, d.categorie, d.demandeur_nom, COALESCE(d.montant_rembourse, d.montant)::float AS montant,
              to_char(d.date_depense, 'YYYY-MM-DD') AS date_piece, to_char(d.rembourse_le, 'YYYY-MM-DD') AS date_reglement, d.moyen, d.reference,
              d.justificatif_fichier, d.justificatif_nom
         FROM depenses d
        WHERE d.statut = 'rembourse' AND d.rembourse_le IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM compta_edition_hors_journal h WHERE h.edition_id = d.edition_id)
          AND NOT EXISTS (SELECT 1 FROM compta_ecritures e WHERE e.source = 'note_de_frais' AND e.source_id = d.id AND NOT e.annulee)`),
    q(`SELECT se.id, se.edition_id, f.nom, se.statut, se.montant::float AS montant, to_char(COALESCE(se.updated_at, se.created_at), 'YYYY-MM-DD') AS date_piece
         FROM sponsor_editions se JOIN sponsor_fiches f ON f.id = se.fiche_id
        WHERE se.statut IN ('accord', 'paye') AND se.montant > 0
          AND NOT EXISTS (SELECT 1 FROM compta_edition_hors_journal h WHERE h.edition_id = se.edition_id)
          AND NOT EXISTS (SELECT 1 FROM compta_ecritures e WHERE e.source = 'sponsor' AND e.source_id = se.id AND NOT e.annulee)`),
    q(`SELECT p.id, p.edition_id, p.objet, p.destinataire_nom, p.montant::float AS montant, p.statut,
              to_char(p.created_at, 'YYYY-MM-DD') AS date_piece, to_char(p.recu_le, 'YYYY-MM-DD') AS date_reglement, to_char(p.echeance, 'YYYY-MM-DD') AS echeance
         FROM demandes_paiement p
        WHERE p.statut IN ('a_payer', 'declare_paye', 'recu')
          AND NOT EXISTS (SELECT 1 FROM compta_edition_hors_journal h WHERE h.edition_id = p.edition_id)
          AND NOT EXISTS (SELECT 1 FROM compta_ecritures e WHERE e.source = 'demande_paiement' AND e.source_id = p.id AND NOT e.annulee)`),
    q(`SELECT e.edition_id, e.tiers FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
        WHERE p.code = 'R-SPON' AND NOT e.annulee AND e.tiers IS NOT NULL`),
  ]);
  const n = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const dejaSaisi = s => manuels.some(m => m.edition_id === s.edition_id && n(m.tiers) && (n(m.tiers).includes(n(s.nom)) || n(s.nom).includes(n(m.tiers))));
  let ign = { note_de_frais: [], sponsor: [], demande_paiement: [] };
  if (!sansIgnores) {
    try { ign = { ...ign, ...JSON.parse(await parametre(db, 'reprise_ignores', '{}')) }; } catch { /* paramètre illisible : rien d'écarté */ }
  }
  return {
    notes: notes.filter(d => !ign.note_de_frais.includes(d.id)),
    sponsors: sponsors.filter(s => !dejaSaisi(s) && !ign.sponsor.includes(s.id)),
    demandes: demandes.filter(d => !ign.demande_paiement.includes(d.id)),
  };
}

async function reprendreModules(db, { auteur }) {
  const exercices = await C.listExercices(db);
  const postes = await posteIds(db);
  const comptes = (await db.query(`SELECT id, type FROM compta_comptes WHERE actif ORDER BY ordre`)).rows;
  const banque = (comptes.find(c => c.type === 'banque') || {}).id || null;
  const caisse = (comptes.find(c => c.type === 'caisse') || {}).id || null;
  const { notes, sponsors, demandes } = await aReprendre(db);
  const faits = { notes: 0, sponsors: 0, demandes: 0, ignores: [] };
  const today = C.today();

  for (const d of notes) {
    try {
      await transaction(db, async client => {
        let fichier = null;
        if (d.justificatif_fichier) {
          // La pièce justificative suit l'écriture : copiée dans le dossier de la comptabilité.
          const src = path.join(DATA_DIR, 'depenses', path.basename(d.justificatif_fichier));
          if (fs.existsSync(src)) {
            fs.mkdirSync(path.join(DATA_DIR, 'compta'), { recursive: true });
            fichier = `note-${d.id}-${path.basename(d.justificatif_fichier)}`;
            fs.copyFileSync(src, path.join(DATA_DIR, 'compta', fichier));
          }
        }
        const datePiece = C.containing(exercices, d.date_piece) && C.containing(exercices, d.date_piece).statut === 'ouvert' ? d.date_piece : d.date_reglement;
        await insererEcriture(client, {
          sens: 'depense', poste_id: postes[CATEGORIES_NOTES[d.categorie] || 'D-AUTR'], compte_id: d.moyen === 'especes' ? caisse : banque,
          montant: d.montant, libelle: d.objet, tiers: d.fournisseur, date_piece: datePiece, date_reglement: d.date_reglement,
          reference: d.reference, edition_id: d.edition_id, note: `Note de frais D-${String(d.id).padStart(4, '0')} de ${d.demandeur_nom}, remboursée.`,
          justificatif_fichier: fichier, justificatif_nom: fichier ? d.justificatif_nom : null, source: 'note_de_frais', source_id: d.id,
        }, { auteur, exercices });
      });
      faits.notes++;
    } catch (err) { faits.ignores.push(`Note de frais D-${String(d.id).padStart(4, '0')} : ${err.message}`); }
  }
  for (const s of sponsors) {
    try {
      const date = C.containing(exercices, s.date_piece) && C.containing(exercices, s.date_piece).statut === 'ouvert' ? s.date_piece : today;
      await transaction(db, client => insererEcriture(client, {
        sens: 'recette', poste_id: postes['R-SPON'], montant: s.montant, libelle: 'Sponsoring', tiers: s.nom, date_piece: date,
        edition_id: s.edition_id, source: 'sponsor', source_id: s.id,
        note: s.statut === 'paye' ? 'Repris du suivi des sponsors (payé) : à rapprocher du virement reçu.' : 'Repris du suivi des sponsors (accord).',
      }, { auteur, exercices }));
      faits.sponsors++;
    } catch (err) { faits.ignores.push(`Sponsor ${s.nom} : ${err.message}`); }
  }
  for (const p of demandes) {
    try {
      const recu = p.statut === 'recu' && p.date_reglement;
      const date = C.containing(exercices, p.date_piece) && C.containing(exercices, p.date_piece).statut === 'ouvert' ? p.date_piece : today;
      await transaction(db, client => insererEcriture(client, {
        sens: 'recette', poste_id: postes['R-AUTR'], compte_id: recu ? banque : null, montant: p.montant, libelle: p.objet,
        tiers: p.destinataire_nom, date_piece: date, date_reglement: recu ? p.date_reglement : null, date_echeance: p.echeance,
        edition_id: p.edition_id, source: 'demande_paiement', source_id: p.id, note: `Demande de paiement P-${String(p.id).padStart(4, '0')}.`,
      }, { auteur, exercices }));
      faits.demandes++;
    } catch (err) { faits.ignores.push(`Demande P-${String(p.id).padStart(4, '0')} : ${err.message}`); }
  }
  return faits;
}

// ── Membres et cotisations ──

async function creerMembre(db, { nom, email, effectif = true }) {
  return transaction(db, async client => {
    const exist = (await client.query('SELECT id FROM compta_membres WHERE LOWER(TRIM(nom)) = LOWER(TRIM($1))', [nom])).rows[0];
    if (exist) return exist.id;
    const compte = (await client.query(
      `INSERT INTO compta_comptes (nom, type, ordre) VALUES ($1, 'membre', 50)
       ON CONFLICT ((LOWER(TRIM(nom)))) DO UPDATE SET nom = compta_comptes.nom RETURNING id`,
      [`Compte de ${nom}`]
    )).rows[0].id;
    const { rows } = await client.query(
      'INSERT INTO compta_membres (nom, email, compte_id, effectif) VALUES ($1, $2, $3, $4) RETURNING id',
      [nom, email || null, compte, effectif]
    );
    return rows[0].id;
  });
}

// Comptes des membres : avancé (dépenses payées de sa poche, prêts), rendu (remboursements), solde.
// Solde négatif : l'ASBL doit cette somme au membre.
async function membres(db, periode) {
  const { rows } = await db.query(
    `SELECT m.id, m.nom, m.email, m.effectif, m.actif, m.compte_id, m.note,
            COALESCE((SELECT SUM(CASE WHEN e.sens = 'depense' AND e.compte_id = m.compte_id THEN e.montant
                                      WHEN e.sens = 'virement' AND e.compte_id = m.compte_id THEN e.montant ELSE 0 END)
                        FROM compta_ecritures e WHERE NOT e.annulee AND e.date_reglement IS NOT NULL), 0)::float AS avance,
            COALESCE((SELECT SUM(e.montant) FROM compta_ecritures e
                       WHERE NOT e.annulee AND e.date_reglement IS NOT NULL AND e.sens = 'virement' AND e.compte_id = m.compte_id), 0)::float AS prets,
            COALESCE((SELECT SUM(CASE WHEN e.sens = 'recette' AND e.compte_id = m.compte_id THEN e.montant
                                      WHEN e.sens = 'virement' AND e.compte_dest_id = m.compte_id THEN e.montant ELSE 0 END)
                        FROM compta_ecritures e WHERE NOT e.annulee AND e.date_reglement IS NOT NULL), 0)::float AS rendu,
            COALESCE((SELECT o.montant FROM compta_soldes_ouverture o JOIN compta_exercices x ON x.id = o.exercice_id
                       WHERE o.compte_id = m.compte_id ORDER BY x.debut LIMIT 1), 0)::float AS ouverture,
            (SELECT json_agg(json_build_object('id', e.id, 'montant', e.montant, 'date', to_char(e.date_reglement, 'YYYY-MM-DD'), 'periode', e.periode_cotisation) ORDER BY e.date_reglement)
               FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
              WHERE e.membre_id = m.id AND p.code = 'R-COTI' AND NOT e.annulee AND e.date_reglement IS NOT NULL) AS cotisations
       FROM compta_membres m ORDER BY m.actif DESC, LOWER(m.nom)`
  );
  return rows.map(m => {
    const cotisations = m.cotisations || [];
    const payee = cotisations.find(c => c.periode === periode);
    return {
      ...m,
      avance: C.round(m.avance), rendu: C.round(m.rendu),
      // Le détail : dépenses payées pour l'ASBL, argent prêté à l'ASBL (virement de son compte), argent reçu
      depenses: C.round(m.avance - m.prets), prets: C.round(m.prets),
      // Ce que l'ASBL doit au membre : avancé moins rendu (comptes « membre » seulement)
      du: C.round(m.avance - m.rendu - m.ouverture),
      cotisations,
      cotisationPayee: payee || null,
    };
  });
}

// ── Caisses ──

async function caisses(db, editionId) {
  const { rows } = await db.query(
    `SELECT k.*, to_char(k.date_caisse, 'YYYY-MM-DD') AS date_iso, to_char(k.date_depot, 'YYYY-MM-DD') AS depot_iso,
            c.nom AS compte_nom, f.nom AS fond_compte_nom, d.nom AS depot_compte_nom, p.libelle AS poste_ventes,
            COALESCE((SELECT json_agg(json_build_object('id', x.id, 'libelle', x.libelle, 'tiers', x.tiers, 'poste_id', x.poste_id, 'montant', x.montant) ORDER BY x.id)
                        FROM compta_caisse_paiements x WHERE x.caisse_id = k.id), '[]') AS paiements
       FROM compta_caisses k
       JOIN compta_comptes c ON c.id = k.compte_id
       LEFT JOIN compta_comptes f ON f.id = k.fond_compte_id
       LEFT JOIN compta_comptes d ON d.id = k.depot_compte_id
       LEFT JOIN compta_postes p ON p.id = k.poste_ventes_id
      WHERE ($1::int IS NULL OR k.edition_id = $1) ORDER BY k.date_caisse, k.id`,
    [editionId || null]
  );
  return rows.map(k => {
    const paye = C.round(k.paiements.reduce((t, p) => t + Number(p.montant), 0));
    const ventes = k.comptage_final === null ? null : C.round(Number(k.comptage_final) - Number(k.fond_initial) + paye);
    return {
      ...k, paye, ventes,
      ecart: ventes !== null && k.recette_attendue !== null ? C.round(ventes - Number(k.recette_attendue)) : null,
    };
  });
}

// Clôture : fond (virement compte d'origine → caisse), paiements en liquide (dépenses), ventes
// (recette = comptage − fond + paiements), dépôt (virement caisse → banque) du comptage final.
async function cloturerCaisse(db, caisseId, { auteur }) {
  const exercices = await C.listExercices(db);
  return transaction(db, async client => {
    const k = (await client.query(`SELECT *, to_char(date_caisse, 'YYYY-MM-DD') AS date_iso, to_char(date_depot, 'YYYY-MM-DD') AS depot_iso FROM compta_caisses WHERE id = $1 FOR UPDATE`, [caisseId])).rows[0];
    if (!k) throw new Error('Caisse introuvable.');
    if (k.statut === 'cloturee') throw new Error('Cette caisse est déjà clôturée.');
    if (k.comptage_final === null) throw new Error('Saisir le comptage final avant de clôturer.');
    if (!k.poste_ventes_id) throw new Error('Choisir le poste des ventes (entrées, bar…).');
    const paiements = (await client.query('SELECT * FROM compta_caisse_paiements WHERE caisse_id = $1 ORDER BY id', [k.id])).rows;
    const paye = paiements.reduce((t, p) => t + Number(p.montant), 0);
    const ventes = C.round(Number(k.comptage_final) - Number(k.fond_initial) + paye);
    if (ventes < 0) throw new Error(`Le comptage donne des ventes négatives (${C.euro(ventes)}) : vérifier le fond et les paiements.`);
    const base = { edition_id: k.edition_id, date_piece: k.date_iso, date_reglement: k.date_iso, note: `Caisse « ${k.nom} ».` };
    const opts = { auteur, exercices };
    if (Number(k.fond_initial) > 0 && k.fond_compte_id && k.fond_compte_id !== k.compte_id) {
      await insererEcriture(client, { ...base, sens: 'virement', compte_id: k.fond_compte_id, compte_dest_id: k.compte_id, montant: k.fond_initial,
        libelle: `Fond de caisse : ${k.nom}`, source: 'caisse_fond', source_id: k.id }, opts);
    }
    for (const p of paiements) {
      await insererEcriture(client, { ...base, sens: 'depense', poste_id: p.poste_id, compte_id: k.compte_id, montant: p.montant, libelle: p.libelle,
        tiers: p.tiers, source: 'caisse_paiement', source_id: p.id }, opts);
    }
    if (ventes > 0) {
      await insererEcriture(client, { ...base, sens: 'recette', poste_id: k.poste_ventes_id, compte_id: k.compte_id, montant: ventes,
        libelle: `Ventes en espèces : ${k.nom}`, source: 'caisse_ventes', source_id: k.id,
        note: `Caisse « ${k.nom} » : comptage ${C.euro(k.comptage_final)} − fond ${C.euro(k.fond_initial)} + paiements ${C.euro(paye)}.` }, opts);
    }
    if (k.depot_compte_id && k.depot_iso && Number(k.comptage_final) > 0) {
      await insererEcriture(client, { ...base, date_piece: k.depot_iso, date_reglement: k.depot_iso, sens: 'virement', compte_id: k.compte_id,
        compte_dest_id: k.depot_compte_id, montant: k.comptage_final, libelle: `Dépôt de la caisse « ${k.nom} »`, source: 'caisse_depot', source_id: k.id }, opts);
    }
    await client.query(`UPDATE compta_caisses SET statut = 'cloturee', cloture_par_nom = $2, cloture_at = now() WHERE id = $1`, [k.id, auteur]);
    return { ventes };
  });
}

// ── Fréquentation et ratios ──

const CANAUX = {
  en_ligne: 'Billets en ligne', terminal: 'Entrées payées par carte (terminal)', especes: 'Entrées payées en espèces',
  virement: 'Entrées payées par virement', invitations: 'Invitations', autre: 'Autres',
  absents: 'Billets payés mais non utilisés (absents)',
};

async function frequentation(db, editionId) {
  const [saisie, site] = await Promise.all([
    db.query('SELECT canal, nombre FROM compta_frequentation WHERE edition_id = $1', [editionId]),
    db.query(
      `SELECT COUNT(*) FILTER (WHERE be.stripe_session_id IS NOT NULL AND be.stripe_session_id NOT LIKE 'free\\_%' AND be.rembourse_at IS NULL)::int AS payants,
              COUNT(*) FILTER (WHERE (be.stripe_session_id IS NULL OR be.stripe_session_id LIKE 'free\\_%') AND be.rembourse_at IS NULL)::int AS offerts,
              COUNT(*) FILTER (WHERE be.stripe_session_id IS NOT NULL AND be.stripe_session_id NOT LIKE 'free\\_%' AND be.rembourse_at IS NULL AND NOT COALESCE(be.utilise, false))::int AS absents
         FROM billets_emis be JOIN billets b ON b.id = be.billet_id WHERE b.edition_id = $1`, [editionId]
    ).catch(() => ({ rows: [{ payants: 0, offerts: 0, absents: 0 }] })),
  ]);
  const saisis = Object.fromEntries(saisie.rows.map(r => [r.canal, r.nombre]));
  // Billets du site : payés, offerts, et payés mais jamais scannés à l'entrée (absents)
  const auto = { en_ligne: site.rows[0].payants, invitations: site.rows[0].offerts, absents: site.rows[0].absents || 0 };
  const lignes = Object.entries(CANAUX).map(([canal, label]) => {
    const manuel = saisis[canal];
    const valeur = manuel !== undefined ? manuel : auto[canal] || 0;
    return { canal, label, nombre: valeur, auto: manuel === undefined && auto[canal] !== undefined, siteNombre: auto[canal] };
  });
  // Payants : tous les billets payés (la billetterie) ; présents : ceux qui sont venus, invités compris
  // (le bar, la nourriture, les coûts par personne). « total » = les présents.
  const n = canal => (lignes.find(l => l.canal === canal) || { nombre: 0 }).nombre;
  const payants = lignes.filter(l => !['invitations', 'absents'].includes(l.canal)).reduce((t, l) => t + l.nombre, 0);
  const absents = Math.min(n('absents'), payants);
  const presents = payants - absents + n('invitations');
  return { lignes, total: presents, presents, payants, absents, invitations: n('invitations') };
}

// ── Subsides ──

const SUBSIDE_STATUTS = {
  a_preparer: { label: 'À préparer', badge: 'badge-neutral' }, demande: { label: 'Demandé', badge: 'badge-pending' },
  accorde: { label: 'Accordé', badge: 'badge-success' }, refuse: { label: 'Refusé', badge: 'badge-danger' },
  recu: { label: 'Reçu', badge: 'badge-success' }, justifie: { label: 'Justifié', badge: 'badge-neutral' },
};

// Reçu : recettes au poste Subsides portant l'étiquette du subside. Dépenses justificatives : toutes les
// dépenses portant la même étiquette.
async function subsides(db) {
  const { rows } = await db.query(
    `SELECT s.*, ed.nom AS edition_nom, to_char(s.date_demande, 'YYYY-MM-DD') AS demande_iso, to_char(s.date_decision, 'YYYY-MM-DD') AS decision_iso,
            to_char(s.echeance_justification, 'YYYY-MM-DD') AS echeance_iso,
            COALESCE((SELECT SUM(e.montant) FROM compta_ecritures e JOIN compta_postes p ON p.id = e.poste_id
                       WHERE NOT e.annulee AND p.code = 'R-SUBS' AND e.date_reglement IS NOT NULL AND s.etiquette IS NOT NULL AND e.etiquette = s.etiquette), 0)::float AS recu,
            COALESCE((SELECT SUM(e.montant) FROM compta_ecritures e
                       WHERE NOT e.annulee AND e.sens = 'depense' AND s.etiquette IS NOT NULL AND e.etiquette = s.etiquette), 0)::float AS justifie,
            (SELECT COUNT(*) FROM compta_ecritures e WHERE NOT e.annulee AND e.sens = 'depense' AND s.etiquette IS NOT NULL AND e.etiquette = s.etiquette
               AND e.justificatif_fichier IS NULL)::int AS sans_piece
       FROM compta_subsides s LEFT JOIN editions ed ON ed.id = s.edition_id
      ORDER BY COALESCE(s.date_demande, s.created_at::date) DESC, s.id DESC`
  );
  return rows.map(s => ({
    ...s,
    ...SUBSIDE_STATUTS[s.statut],
    statutLabel: SUBSIDE_STATUTS[s.statut].label,
    resteARecevoir: s.statut === 'accorde' || s.statut === 'recu' ? C.round(Math.max(0, Number(s.montant_accorde || 0) - s.recu)) : 0,
  }));
}

// ── Versions de budget, scénarios et seuil de rentabilité ──

async function versions(db, editionId) {
  const { rows } = await db.query(
    `SELECT v.id, v.nom, v.reference, v.participants, v.note, v.auto_variables, v.simulation, v.verrouillee, v.verrouillee_par_nom,
            to_char(v.verrouillee_at AT TIME ZONE 'Europe/Brussels', 'DD/MM/YYYY à HH24:MI') AS verrouillee_le,
            COALESCE(SUM(l.montant) FILTER (WHERE p.sens = 'recette'), 0)::float AS recettes,
            COALESCE(SUM(l.montant) FILTER (WHERE p.sens = 'depense'), 0)::float AS depenses
       FROM compta_budget_versions v
       LEFT JOIN compta_budget_lignes l ON l.version_id = v.id
       LEFT JOIN compta_postes p ON p.id = l.poste_id
      WHERE v.edition_id = $1 GROUP BY v.id ORDER BY v.reference DESC, v.id`,
    [editionId]
  );
  return rows.map(v => ({ ...v, recettes: C.round(v.recettes), depenses: C.round(v.depenses), resultat: C.round(v.recettes - v.depenses) }));
}

async function referenceId(db, editionId, { creer = false } = {}) {
  const found = (await db.query('SELECT id FROM compta_budget_versions WHERE edition_id = $1 AND reference', [editionId])).rows[0];
  if (found || !creer) return found ? found.id : null;
  return (await db.query(`INSERT INTO compta_budget_versions (edition_id, nom, reference) VALUES ($1, 'Budget', true) RETURNING id`, [editionId])).rows[0].id;
}

// Montant réalisé par participant, poste par poste, à l'édition précédente (celle de l'année antérieure
// la plus proche) : comptes complets de l'édition ÷ participants comptés (fréquentation).
async function tauxParPersonne(db, editionId) {
  const ed = (await db.query('SELECT id, annee FROM editions WHERE id = $1', [editionId])).rows[0];
  if (!ed) return { precedent: null, taux: {} };
  const prev = (await db.query('SELECT id, nom, annee FROM editions WHERE annee < $1 ORDER BY annee DESC, id DESC LIMIT 1', [ed.annee])).rows[0];
  if (!prev) return { precedent: null, taux: {} };
  const freq = await frequentation(db, prev.id);
  if (!freq.total) return { precedent: { ...prev, participants: 0 }, taux: {} };
  const r = await C.rapportEdition(db, prev.id, null);
  const taux = {};
  for (const l of r.lignes) if (l.variable) taux[l.id] = Math.round((l.total / freq.total) * 100) / 100;
  return { precedent: { ...prev, participants: freq.total }, taux };
}

// Postes variables des versions « calculées » : participants prévus × montant par participant (imposé
// sur la ligne, sinon celui de l'édition précédente). Sans participants ou sans base, rien ne change.
async function appliquerVariables(db, editionId, versionId = null) {
  const { rows: vs } = await db.query(
    `SELECT id, participants FROM compta_budget_versions WHERE edition_id = $1 AND auto_variables AND NOT verrouillee AND participants > 0 ${versionId ? 'AND id = $2' : ''}`,
    versionId ? [editionId, versionId] : [editionId]
  );
  if (!vs.length) return 0;
  const { taux } = await tauxParPersonne(db, editionId);
  const variables = (await db.query('SELECT id FROM compta_postes WHERE variable')).rows.map(r => r.id);
  let n = 0;
  for (const v of vs) {
    const imposes = Object.fromEntries((await db.query(
      'SELECT poste_id, par_personne::float AS pp FROM compta_budget_lignes WHERE version_id = $1 AND par_personne IS NOT NULL', [v.id])).rows.map(r => [r.poste_id, r.pp]));
    for (const posteId of variables) {
      const t = imposes[posteId] !== undefined ? imposes[posteId] : taux[posteId];
      if (t === undefined) continue;
      await db.query(
        `INSERT INTO compta_budget_lignes (version_id, poste_id, montant) VALUES ($1, $2, $3)
         ON CONFLICT (version_id, poste_id) DO UPDATE SET montant = EXCLUDED.montant`,
        [v.id, posteId, (Math.round(t * v.participants * 100) / 100).toFixed(2)]
      );
      n++;
    }
  }
  return n;
}

async function lignesVersion(db, versionId) {
  const { rows } = await db.query('SELECT poste_id, montant::float AS montant FROM compta_budget_lignes WHERE version_id = $1', [versionId]);
  return Object.fromEntries(rows.map(r => [r.poste_id, r.montant]));
}

// Scénario : copie d'une version, les postes variables recalculés au prorata des participants.
async function creerScenario(db, { sourceId, nom, participants }) {
  return transaction(db, async client => {
    const src = (await client.query('SELECT * FROM compta_budget_versions WHERE id = $1', [sourceId])).rows[0];
    if (!src) throw new Error('Version introuvable.');
    if (!src.participants) throw new Error('Indiquer d\'abord le nombre de participants de la version de départ.');
    const ratio = participants / src.participants;
    const v = (await client.query(
      'INSERT INTO compta_budget_versions (edition_id, nom, reference, participants, note, auto_variables) VALUES ($1, $2, false, $3, $4, $5) RETURNING id',
      [src.edition_id, nom, participants, `Scénario calculé depuis « ${src.nom} » (${src.participants} → ${participants} participants).`, src.auto_variables]
    )).rows[0].id;
    await client.query(
      `INSERT INTO compta_budget_lignes (version_id, poste_id, montant, par_personne)
       SELECT $1, l.poste_id, ROUND(CASE WHEN p.variable THEN l.montant * $3 ELSE l.montant END, 2), l.par_personne
         FROM compta_budget_lignes l JOIN compta_postes p ON p.id = l.poste_id WHERE l.version_id = $2`,
      [v, sourceId, ratio]
    );
    return v;
  });
}

// Seuil : participants nécessaires pour couvrir les dépenses fixes, avec les recettes fixes (sponsors,
// subsides…) et la marge par participant (billet + bar − achats bar, postes « variables »).
function seuil({ lignes, postes, participants }) {
  if (!participants) return null;
  let fixesR = 0, fixesD = 0, varR = 0, varD = 0;
  for (const p of postes) {
    const m = Number(lignes[p.id] || 0);
    if (!m) continue;
    if (p.sens === 'recette') { if (p.variable) varR += m; else fixesR += m; } else if (p.variable) varD += m; else fixesD += m;
  }
  const margeParPersonne = (varR - varD) / participants;
  const aCouvrir = fixesD - fixesR;
  return {
    fixesR: C.round(fixesR), fixesD: C.round(fixesD), varR: C.round(varR), varD: C.round(varD),
    recetteParPersonne: C.round(varR / participants), coutParPersonne: C.round(varD / participants), margeParPersonne: C.round(margeParPersonne),
    aCouvrir: C.round(aCouvrir),
    participantsSeuil: margeParPersonne > 0 ? Math.ceil(Math.max(0, aCouvrir) / margeParPersonne) : null,
  };
}

// ── Échéances ──
// Échéances légales générées pour chaque exercice (à vérifier avec un comptable) : assemblée générale
// ordinaire (statuts : fin septembre), dépôt des comptes au greffe après approbation, confirmation
// annuelle du registre UBO.
function echeancesLegales(exercice) {
  const anneeAG = Number(exercice.fin.slice(0, 4)) + (exercice.fin.slice(5, 7) > '09' ? 1 : 0);
  const ag = `${anneeAG}-09-30`;
  return [
    { cle: `ag-${exercice.code}`, titre: `Assemblée générale ordinaire : approbation des comptes ${exercice.code}`, date: ag,
      description: 'Statuts : l\'assemblée générale ordinaire se tient fin septembre. Envoyer la convocation et les comptes aux membres au moins 15 jours avant.' },
    { cle: `convocation-${exercice.code}`, titre: `Convocation de l'AG et envoi des comptes ${exercice.code}`, date: C.shiftDate(ag, -15),
      description: 'Convocation par email avec l\'ordre du jour, quinze jours au moins avant l\'assemblée.' },
    { cle: `depot-${exercice.code}`, titre: `Dépôt des comptes annuels ${exercice.code} au greffe`, date: C.shiftDate(ag, 30),
      description: 'Petite ASBL : dépôt des comptes approuvés au greffe du tribunal de l\'entreprise, dans les 30 jours de l\'approbation. À vérifier avec un comptable.' },
    { cle: `ubo-${exercice.code}`, titre: 'Confirmation annuelle du registre UBO', date: C.shiftDate(ag, 30),
      description: 'Confirmer chaque année les données des administrateurs dans le registre UBO (SPF Finances), et les mettre à jour dans le mois de tout changement.' },
  ];
}

async function genererEcheances(db) {
  const exercices = await C.listExercices(db);
  for (const x of exercices) {
    for (const e of echeancesLegales(x)) {
      await db.query(
        `INSERT INTO compta_echeances (titre, description, date_limite, categorie, exercice_id, cle_auto)
         VALUES ($1, $2, $3, 'legal', $4, $5) ON CONFLICT (cle_auto) DO NOTHING`,
        [e.titre, e.description, e.date, x.id, e.cle]
      );
    }
  }
  // Déclaration à l'impôt des personnes morales : une par année civile dont la date limite indicative
  // (30 novembre de l'année suivante, fixée chaque année par le SPF Finances) n'est pas encore passée
  const an = Number(C.today().slice(0, 4));
  const derniere = exercices.reduce((m, x) => Math.max(m, Number(x.fin.slice(0, 4))), an);
  for (let y = an - 1; y <= derniere; y++) {
    if (`${y + 1}-11-30` < C.today()) continue;
    await db.query(
      `INSERT INTO compta_echeances (titre, description, date_limite, categorie, cle_auto)
       VALUES ($1, $2, $3, 'legal', $4) ON CONFLICT (cle_auto) DO NOTHING`,
      [`Déclaration à l'impôt des personnes morales : revenus ${y}`,
        `Biztax, période imposable du 01/01/${y} au 31/12/${y}. Date indicative : le SPF Finances fixe la date limite chaque année (30/11/2026 pour les revenus 2025). Chiffres et points à vérifier : /admin/comptabilite/ipm?annee=${y}`,
        `${y + 1}-11-30`, `ipm-${y}`]
    );
  }
  // Une échéance de justification de subside apparaît d'elle-même
  await db.query(
    `INSERT INTO compta_echeances (titre, description, date_limite, categorie, cle_auto)
     SELECT 'Justification du subside : ' || s.organisme, s.objet, s.echeance_justification, 'subside', 'subside-' || s.id
       FROM compta_subsides s WHERE s.echeance_justification IS NOT NULL AND s.statut NOT IN ('refuse', 'justifie')
     ON CONFLICT (cle_auto) DO UPDATE SET date_limite = EXCLUDED.date_limite`
  );
}

async function echeances(db, { aVenir = false } = {}) {
  await genererEcheances(db);
  const { rows } = await db.query(
    `SELECT *, to_char(date_limite, 'YYYY-MM-DD') AS date_iso, to_char(fait_le, 'YYYY-MM-DD') AS fait_iso
       FROM compta_echeances ${aVenir ? 'WHERE fait_le IS NULL' : ''} ORDER BY (fait_le IS NOT NULL), date_limite`
  );
  const today = C.today();
  return rows.map(e => ({ ...e, depassee: !e.fait_le && e.date_iso < today, proche: !e.fait_le && e.date_iso >= today && e.date_iso <= C.shiftDate(today, 30) }));
}

// ── Alertes ──
// Ce qui demande une action maintenant. Chaque alerte : niveau (danger, attention), titre, détail, lien.
async function alertes(db) {
  const today = C.today();
  const out = [];
  const add = (niveau, titre, detail, url) => out.push({ niveau, titre, detail, url, danger: niveau === 'danger' });
  const q = async (sql, params) => (await db.query(sql, params).catch(err => (err.code === '42P01' ? { rows: [] } : Promise.reject(err)))).rows;

  // Trésorerie des comptes bancaires sous le seuil
  const seuilTreso = Number(await parametre(db, 'seuil_tresorerie', '200'));
  const exercices = await C.listExercices(db);
  const courant = C.containing(exercices, today);
  if (courant) {
    const soldes = await C.soldesComptes(db, courant, today);
    for (const c of soldes.filter(s => s.type === 'banque' && s.actif)) {
      if (c.solde < seuilTreso) add(c.solde < 0 ? 'danger' : 'attention', `Trésorerie basse : ${c.nom}`, `Solde comptable ${C.euro(c.solde)}, sous le seuil de ${C.euro(seuilTreso)}.`, '/admin/comptabilite');
    }
  }
  // Pièces non réglées après l'échéance
  for (const e of await q(`SELECT e.id, e.sens, e.libelle, e.tiers, e.montant::float AS montant, to_char(e.date_echeance, 'DD/MM/YYYY') AS ech
                             FROM compta_ecritures e WHERE NOT e.annulee AND e.date_reglement IS NULL AND e.date_echeance < $1 ORDER BY e.date_echeance LIMIT 20`, [today])) {
    add('danger', `${e.sens === 'recette' ? 'À encaisser' : 'À payer'} en retard : ${e.libelle}`, `${e.tiers ? `${e.tiers}, ` : ''}${C.euro(e.montant)}, échéance ${e.ech}.`, `/admin/comptabilite/ecritures/${e.id}`);
  }
  // Sponsors en accord depuis longtemps
  const jours = Number(await parametre(db, 'alerte_sponsor_jours', '30'));
  for (const s of await q(`SELECT f.nom, se.montant::float AS montant, ed.nom AS edition FROM sponsor_editions se JOIN sponsor_fiches f ON f.id = se.fiche_id
                            JOIN editions ed ON ed.id = se.edition_id
                           WHERE se.statut = 'accord' AND COALESCE(se.updated_at, se.created_at) < now() - ($1 || ' days')::interval`, [String(jours)])) {
    add('attention', `Sponsor à relancer : ${s.nom}`, `${s.edition}, ${s.montant === null ? 'montant non renseigné' : C.euro(s.montant)}, en accord depuis plus de ${jours} jours.`, '/admin/sponsors');
  }
  // Budget de référence des éditions suivies (courante et à venir) : postes proches du seuil ou dépassés
  const S = require('./comptaSuivi');
  for (const ed of await S.editionsSuivies(db).catch(() => [])) {
    const suivi = await S.suiviBudget(db, ed.id);
    if (!suivi) continue;
    for (const p of suivi.depasses) {
      add('attention', `Budget dépassé : ${p.libelle}`, `${ed.nom} : ${C.euro(p.realise)} pour un budget de ${C.euro(p.budget)}${p.pct ? ` (${String(p.pct).replace('.', ',')} %)` : ''}.`, `/admin/comptabilite/budget?edition=${ed.id}#suivi`);
    }
    for (const p of suivi.proches) {
      add('attention', `Budget presque atteint : ${p.libelle}`, `${ed.nom} : ${C.euro(p.realise)} sur ${C.euro(p.budget)} (${String(p.pct).replace('.', ',')} %), reste ${C.euro(p.reste)}.`, `/admin/comptabilite/budget?edition=${ed.id}#suivi`);
    }
  }
  // Matériel prêté et pas rendu à temps
  for (const p of (await S.prets(db)).filter(x => x.enRetard)) {
    add('attention', `Matériel à récupérer : ${p.objet}`, `Prêté à ${p.emprunteur} le ${C.frDate(p.date_pret)}${p.retour_prevu ? `, retour prévu le ${C.frDate(p.retour_prevu)}` : ` (il y a ${p.jours} jours)`}.`, '/admin/comptabilite/patrimoine#prets');
  }
  // Banque à rapprocher
  for (const b of await q(`SELECT c.nom, COUNT(*)::int AS n FROM compta_banque_lignes l JOIN compta_comptes c ON c.id = l.compte_id
                           WHERE l.statut = 'a_traiter' GROUP BY c.nom`)) {
    add('attention', `Mouvements bancaires à rapprocher : ${b.nom}`, `${b.n} mouvement${b.n > 1 ? 's' : ''} à associer au journal.`, '/admin/comptabilite/banque');
  }
  // Journal et extraits bancaires en désaccord sur la période importée
  const Bq = require('./comptaBanque');
  for (const c of await q(`SELECT DISTINCT c.id, c.nom FROM compta_comptes c JOIN compta_banque_lignes l ON l.compte_id = c.id`)) {
    const k = await Bq.controleSolde(db, c.id).catch(() => null);
    if (k && Math.abs(k.ecart) > 0.004) {
      add('danger', `Trésorerie : écart avec les extraits de ${c.nom}`, `Du ${C.frDate(k.debut)} au ${C.frDate(k.fin)}, la banque a bougé de ${C.euro(k.banque)} et le journal de ${C.euro(k.journal)} (écart ${C.euro(k.ecart)}).`, '/admin/comptabilite/banque');
    }
  }
  // Écritures réglées sur une banque pendant la période de l'extrait, sans mouvement associé
  for (const b of await q(`SELECT c.nom, COUNT(*)::int AS n FROM compta_ecritures e
                             JOIN compta_comptes c ON c.id IN (e.compte_id, e.compte_dest_id)
                             JOIN (SELECT compte_id, MIN(date_operation) AS debut, MAX(date_operation) AS fin FROM compta_banque_lignes GROUP BY compte_id) p ON p.compte_id = c.id
                            WHERE NOT e.annulee AND e.date_reglement BETWEEN p.debut AND p.fin
                              AND NOT EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id)
                            GROUP BY c.nom`)) {
    add('danger', `Absentes de l'extrait : ${b.nom}`, `${b.n} écriture${b.n > 1 ? 's' : ''} réglée${b.n > 1 ? 's' : ''} sur ce compte sans mouvement bancaire : le solde comptable s'écarte de la banque.`, '/admin/comptabilite/banque');
  }
  // Dépenses payées sans justificatif
  // Même compte que les contrôles de la vue d'ensemble : l'exercice en cours, toutes origines
  const sj = courant ? (await q(`SELECT COUNT(*)::int AS n FROM compta_ecritures e WHERE NOT e.annulee AND e.sens = 'depense' AND e.date_reglement IS NOT NULL
                                    AND e.justificatif_fichier IS NULL AND (e.date_piece BETWEEN $1 AND $2 OR e.date_reglement BETWEEN $1 AND $2)`, [courant.debut, courant.fin]))[0] : null;
  if (sj && sj.n) add('attention', 'Justificatifs manquants', `${sj.n} dépense${sj.n > 1 ? 's' : ''} payée${sj.n > 1 ? 's' : ''} sans pièce justificative.`, '/admin/comptabilite/justificatifs');
  // Dettes envers des membres
  for (const m of (await membres(db, null)).filter(x => x.du > 0.005)) {
    add('attention', `À rembourser : ${m.nom}`, `L'ASBL lui doit ${C.euro(m.du)}.`, '/admin/comptabilite/membres');
  }
  // Échéances proches ou dépassées
  for (const e of (await echeances(db, { aVenir: true })).filter(x => x.depassee || x.proche)) {
    add(e.depassee ? 'danger' : 'attention', `${e.depassee ? 'Échéance dépassée' : 'Échéance proche'} : ${e.titre}`, `Pour le ${C.frDate(e.date_iso)}.`, '/admin/comptabilite/echeances');
  }
  return out.sort((a, b) => (a.niveau === b.niveau ? 0 : a.niveau === 'danger' ? -1 : 1));
}

// ── Simulateur de budget ──
// Le simulateur est lié au journal : la colonne de l'édition précédente, les dettes et la trésorerie sont
// recalculées à chaque ouverture. Seules les hypothèses de l'édition simulée sont enregistrées.
const SIM_VARIABLES = { bill: 'R-BILL', bar: 'R-BAR', resto: 'R-REST', reprises: 'R-INVD', achats: 'D-BAR', achatsResto: 'D-REST' };

async function simulateurBase(db, editionId) {
  const ed = (await db.query('SELECT id, nom, annee FROM editions WHERE id = $1', [editionId])).rows[0];
  if (!ed) throw new Error('Édition introuvable.');
  const prev = (await db.query('SELECT id, nom, annee FROM editions WHERE annee < $1 ORDER BY annee DESC, id DESC LIMIT 1', [ed.annee])).rows[0] || null;
  const r = prev ? await C.rapportEdition(db, prev.id, null) : { lignes: (await db.query('SELECT id, code, libelle, sens, actif FROM compta_postes ORDER BY sens DESC, ordre')).rows.map(l => ({ ...l, total: 0 })) };
  const freq = prev ? await frequentation(db, prev.id) : { payants: 0, presents: 0, absents: 0, invitations: 0 };
  const total = code => C.round((r.lignes.find(l => l.code === code) || { total: 0 }).total);
  const ref = { payants: freq.payants || 0, presents: freq.presents || 0, absents: freq.absents || 0, invitations: freq.invitations || 0 };
  for (const [k, code] of Object.entries(SIM_VARIABLES)) ref[k] = total(code);
  const codesVariables = Object.values(SIM_VARIABLES);
  const postes = r.lignes
    .filter(l => !codesVariables.includes(l.code) && !['R-COTI', 'D-RETR'].includes(l.code) && (l.actif || l.total))
    .map(l => ({ code: l.code, nom: l.libelle, sens: l.sens, ref: C.round(l.total) }));
  // Sponsoring net : l'argent rendu à un sponsor (cashback) vient en déduction du sponsoring reçu
  const retro = total('D-RETR');
  const spon = postes.find(l => l.code === 'R-SPON');
  if (spon && retro) Object.assign(spon, { nom: `${spon.nom} (net : ${C.euro(spon.ref)} reçus − ${C.euro(retro)} de cashback rendu)`, ref: C.round(spon.ref - retro), recu: spon.ref, retro });

  // Dettes du jour : avances des membres, pièces à payer (un sinistre est budgété en dépense, pas en dette)
  const today = C.today();
  const sinistre = (await db.query("SELECT id FROM compta_postes WHERE code = 'D-SINI'")).rows[0];
  const nonRegles = (await C.nonRegles(db, today)).filter(e => e.sens === 'depense');
  const postesDettes = nonRegles.length
    ? Object.fromEntries((await db.query('SELECT id, poste_id FROM compta_ecritures WHERE id = ANY($1)', [nonRegles.map(e => e.id)])).rows.map(x => [x.id, x.poste_id]))
    : {};
  const dettes = [
    ...(await membres(db, null)).filter(m => m.du > 0.005).map(m => ({ key: `m${m.id}`, nom: `Avances de ${m.nom}`, v: C.round(m.du), defautOn: true })),
    ...nonRegles.map(e => ({ key: `e${e.id}`, nom: e.tiers && !e.libelle.includes(e.tiers) ? `${e.libelle} (${e.tiers})` : e.libelle, v: C.round(e.montant),
      defautOn: !(sinistre && postesDettes[e.id] === sinistre.id) })),
  ];

  let tresorerie = 0;
  let detail = [];
  const exercice = C.containing(await C.listExercices(db), today);
  if (exercice) {
    detail = (await C.soldesComptes(db, exercice, today)).filter(c => c.actif && ['banque', 'caisse'].includes(c.type))
      .map(c => ({ nom: c.nom, solde: c.solde }));
    tresorerie = C.round(detail.reduce((t, c) => t + c.solde, 0));
  }
  // Cotisations : hors des comptes d'une édition ; montant actuel, membres actifs, reçu pour la période en cours
  const montantCoti = Number(await parametre(db, 'cotisation_montant', '12')) || 0;
  const periodeCoti = exercice ? exercice.code : null;
  const membresActifs = (await db.query('SELECT COUNT(*)::int AS n FROM compta_membres WHERE actif')).rows[0].n;
  const recuCoti = periodeCoti ? C.round((await db.query(
    `SELECT COALESCE(SUM(montant), 0)::float AS t FROM compta_ecritures WHERE NOT annulee AND periode_cotisation = $1 AND sens = 'recette'`, [periodeCoti])).rows[0].t) : 0;
  const cotisations = { montant: montantCoti, membres: membresActifs, periode: periodeCoti, recu: recuCoti };
  const n = ref.payants;
  const p = ref.presents;
  const defaut = {
    v: 2,
    hyp: {
      payants: n || 200, invites: ref.invitations, reserve: 0, reprises27: 0, membres: membresActifs, cotisation: montantCoti,
      presence: n ? Math.round((n - ref.absents) / n * 1000) / 10 : 100,
      prix: n ? C.round(ref.bill / n) : 0,
      bar: p ? C.round(ref.bar / p) : 0,
      coutBar: ref.bar ? Math.round((ref.achats - ref.reprises) / ref.bar * 1000) / 10 : 0,
      resto: p ? C.round(ref.resto / p) : 0,
      coutResto: ref.resto ? Math.round(ref.achatsResto / ref.resto * 1000) / 10 : 0,
    },
    postes: Object.fromEntries(postes.map(l => [l.code, l.ref])),
    extras: { recettes: [], depenses: [] },
    dettes: {},
    dettesExtra: [],
  };
  return {
    edition: ed, precedent: prev, arret: today, ref, postes, dettes, tresorerie, tresorerieDetail: detail, cotisations, defaut,
  };
}

// Hypothèses enregistrées (format 2), ou null ; un ancien format est ignoré
async function simulateur(db, editionId) {
  const raw = await parametre(db, `simulateur_${editionId}`, null);
  if (!raw) return null;
  try {
    const etat = JSON.parse(raw);
    return etat && etat.v === 2 ? etat : null;
  } catch { return null; }
}

// Contrôle de forme avant enregistrement : nombres finis, textes courts, listes bornées
function simulateurValide(etat) {
  const num = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e8 ? Math.round(v * 100) / 100 : 0);
  const txt = v => String(v ?? '').slice(0, 160);
  const liste = (l, f) => (Array.isArray(l) ? l.slice(0, 100).map(f) : []);
  const cles = (o, f) => Object.fromEntries(Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {})
    .filter(([k]) => /^[A-Za-z0-9-]{1,30}$/.test(k)).slice(0, 300).map(([k, v]) => [k, f(v)]));
  if (!etat || typeof etat !== 'object' || Array.isArray(etat)) throw new Error('Simulation invalide.');
  const h = etat.hyp || {};
  const extras = etat.extras || {};
  return {
    v: 2,
    hyp: {
      payants: Math.max(0, Math.round(num(h.payants))), invites: Math.max(0, Math.round(num(h.invites))),
      presence: h.presence === undefined ? 100 : Math.min(100, Math.max(0, num(h.presence))),
      prix: num(h.prix), bar: num(h.bar), coutBar: num(h.coutBar), resto: num(h.resto), coutResto: num(h.coutResto),
      reprises27: num(h.reprises27), reserve: num(h.reserve),
      membres: h.membres === undefined ? undefined : Math.max(0, Math.round(num(h.membres))),
      cotisation: h.cotisation === undefined ? undefined : Math.max(0, num(h.cotisation)),
    },
    postes: cles(etat.postes, num),
    extras: {
      recettes: liste(extras.recettes, l => ({ nom: txt(l.nom), v: num(l.v) })),
      depenses: liste(extras.depenses, l => ({ nom: txt(l.nom), v: num(l.v) })),
    },
    dettes: cles(etat.dettes, v => !!v),
    dettesExtra: liste(etat.dettesExtra, d => ({ nom: txt(d.nom), v: num(d.v), on: !!d.on })),
  };
}

// Calcul du simulateur côté serveur (même modèle que public/javascripts/compta-simulateur.js) :
// montant budgété par poste, détail des lignes libres et résumé (résultat, dette à rattraper).
function calculSimulation(base, etat) {
  const d = base.defaut;
  const h = { ...d.hyp, ...(etat.hyp || {}) };
  const postes = { ...d.postes, ...(etat.postes || {}) };
  const extras = { recettes: (etat.extras && etat.extras.recettes) || [], depenses: (etat.extras && etat.extras.depenses) || [] };
  const r2 = n => C.round(n);
  const payants = Math.max(0, h.payants || 0);
  const personnes = payants * (h.presence ?? 100) / 100 + (h.invites || 0);
  const rBar = personnes * h.bar, rResto = personnes * h.resto;
  const lignes = {
    'R-BILL': r2(payants * h.prix), 'R-BAR': r2(rBar), 'R-REST': r2(rResto), 'R-INVD': r2(h.reprises27 || 0),
    'R-COTI': r2((h.membres ?? 0) * (h.cotisation ?? 0)),
    'D-BAR': r2(rBar * h.coutBar / 100), 'D-REST': r2(rResto * h.coutResto / 100),
  };
  for (const p of base.postes) lignes[p.code] = r2((lignes[p.code] || 0) + (postes[p.code] ?? p.ref));
  // Lignes libres du simulateur : dans « Autres recettes » et « Autres dépenses »
  const libres = [];
  for (const [sens, code] of [['recettes', 'R-AUTR'], ['depenses', 'D-AUTR']]) {
    for (const l of extras[sens]) {
      if (!l.v) continue;
      lignes[code] = r2((lignes[code] || 0) + l.v);
      libres.push({ sens: sens === 'recettes' ? 'recette' : 'depense', code, nom: l.nom, montant: r2(l.v) });
    }
  }
  const sum = prefix => r2(Object.entries(lignes).filter(([c]) => c.startsWith(prefix)).reduce((t, [, v]) => t + v, 0));
  const recettes = sum('R-'), depenses = sum('D-');
  const detteOn = x => (Object.prototype.hasOwnProperty.call(etat.dettes || {}, x.key) ? etat.dettes[x.key] : x.defautOn);
  const dettes = [
    ...base.dettes.filter(detteOn).map(x => ({ nom: x.nom, montant: r2(x.v) })),
    ...(etat.dettesExtra || []).filter(x => x.on && x.v).map(x => ({ nom: x.nom, montant: r2(x.v) })),
  ];
  const totalDettes = r2(dettes.reduce((t, x) => t + x.montant, 0));
  const objectif = r2(Math.max(0, totalDettes - Math.max(0, base.tresorerie - (h.reserve || 0))));
  const resultat = r2(recettes - depenses);
  return {
    lignes, libres,
    resume: {
      payants, presence: h.presence ?? 100, invites: h.invites || 0, personnes: Math.round(personnes),
      prix: h.prix, bar: h.bar, coutBar: h.coutBar, resto: h.resto, coutResto: h.coutResto,
      membres: h.membres ?? 0, cotisation: h.cotisation ?? 0, reserve: h.reserve || 0,
      recettes, depenses, resultat, dettes, totalDettes, tresorerie: base.tresorerie, objectif, reste: r2(resultat - objectif),
    },
  };
}

// Export du simulateur dans une nouvelle version du budget de l'édition, éventuellement de référence
// et verrouillée. Les hypothèses et le résumé sont gardés avec la version.
async function exporterSimulation(db, { editionId, etat, nom, reference, verrouiller, auteur }) {
  const base = await simulateurBase(db, editionId);
  const calc = calculSimulation(base, etat);
  const ids = await posteIds(db);
  return transaction(db, async client => {
    if (reference) await client.query('UPDATE compta_budget_versions SET reference = false WHERE edition_id = $1', [editionId]);
    const r = calc.resume;
    const note = `Exporté du simulateur le ${C.frDate(C.today())} : ${r.payants} billets payés à ${C.euro(r.prix)}, ${String(r.presence).replace('.', ',')} % de présence (${r.personnes} personnes), bar ${C.euro(r.bar)} par présent.`;
    const v = (await client.query(
      `INSERT INTO compta_budget_versions (edition_id, nom, reference, participants, note, auto_variables, simulation, verrouillee, verrouillee_par_nom, verrouillee_at)
       VALUES ($1, $2, $3, $4, $5, false, $6, $7, $8, ${verrouiller ? 'now()' : 'NULL'}) RETURNING id`,
      [editionId, nom, !!reference, r.payants, note, JSON.stringify({ etat, resume: r, libres: calc.libres, exporte_le: new Date().toISOString(), exporte_par: auteur }),
        !!verrouiller, verrouiller ? auteur : null]
    )).rows[0].id;
    for (const [code, montant] of Object.entries(calc.lignes)) {
      if (!ids[code] || !montant) continue;
      await client.query('INSERT INTO compta_budget_lignes (version_id, poste_id, montant) VALUES ($1, $2, $3)', [v, ids[code], Math.max(0, montant).toFixed(2)]);
    }
    return { id: v, ...calc };
  });
}

module.exports = {
  parametre, setParametre, posteIds, insererEcriture, transaction, aReprendre, reprendreModules, CATEGORIES_NOTES,
  creerMembre, membres, caisses, cloturerCaisse, CANAUX, frequentation, SUBSIDE_STATUTS, subsides,
  versions, referenceId, lignesVersion, creerScenario, tauxParPersonne, appliquerVariables, seuil, echeancesLegales, genererEcheances, echeances, alertes,
  simulateurBase, simulateur, simulateurValide, SIM_VARIABLES, calculSimulation, exporterSimulation,
};
