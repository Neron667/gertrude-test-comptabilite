// Comptabilité, deuxième vague : banque et rapprochement, reprise des autres modules, membres et
// cotisations, subsides, caisses, fréquentation, versions de budget, échéances et dossier de clôture.
// Monté sur /admin/comptabilite à côté de routes/adminCompta.js. Réservé à l'administration et à la trésorerie.
const express = require('express');
const multer = require('multer');
const router = express.Router();
const db = require('../app');
const isFinance = require('../middlewares/isFinance');
const isAdmin = require('../middlewares/isAdmin');
const recentAuth = require('../middlewares/recentAuth');
const path = require('path');
const T = require('../utils/comptaTransfert');
const auditLog = require('../utils/auditLog');
const errorLog = require('../utils/errorLog');
const editions = require('../utils/editions');
const C = require('../utils/compta');
const G = require('../utils/comptaGestion');
const B = require('../utils/comptaBanque');
const { buildCloturePdf, buildAnneeCivilePdf } = require('../utils/comptaPdf');
const S = require('../utils/comptaSuivi');
const { addSheet } = require('../utils/editionWorkbook');
const ExcelJS = require('exceljs');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const audit = (req, action, details) => auditLog.record(action, req.session.userId, req.session.username, details);
const auteur = req => req.user.displayName || req.user.username;
const fail = (res, err, label) => {
  if (err.code) {
    console.error(`❌ ${label}:`, err.message);
    errorLog.record('db', `${label} — ${err.message}`, null);
  }
  res.status(err.code ? 500 : 400).json({ error: err.code ? 'Enregistrement impossible.' : err.message });
};
const int = v => parseInt(v, 10) || null;
const montant = (raw, opts) => {
  const v = C.parseAmount(raw, opts);
  if (v === null) throw new Error('Montant invalide.');
  return v;
};

async function shell(req) {
  const exercices = await C.listExercices(db);
  const exercice = C.selectedExercice(req, exercices);
  return {
    hideNav: true,
    noIndex: true,
    exercices: exercices.map(e => ({ ...e, selected: exercice && e.id === exercice.id, cloture: e.statut === 'cloture' })),
    exercice: exercice && { ...exercice, cloture: exercice.statut === 'cloture', periode: `du ${C.frDate(exercice.debut)} au ${C.frDate(exercice.fin)}` },
    exercicesBruts: exercices,
    exerciceBrut: exercice,
  };
}
const loadComptes = async () => (await db.query('SELECT id, nom, type, iban, actif FROM compta_comptes ORDER BY ordre, nom')).rows;
const loadPostes = async () => (await db.query('SELECT id, code, libelle, sens, rubrique, actif, variable FROM compta_postes ORDER BY sens DESC, ordre, libelle')).rows;
const editionOptions = selectedId => editions.list().map(e => ({ id: e.id, nom: e.nom, selected: selectedId === undefined ? e.courante : e.id === selectedId }));

// ── Reprise des autres modules ──

router.post('/reprendre', isFinance, async (req, res) => {
  try {
    const faits = await G.reprendreModules(db, { auteur: auteur(req) });
    audit(req, 'compta_reprise', `Reprise des modules : ${faits.notes} notes de frais, ${faits.sponsors} sponsors, ${faits.demandes} demandes`);
    res.json({ ok: true, ...faits });
  } catch (err) { fail(res, err, 'Reprise des modules'); }
});

// ── Banque ──

router.get('/banque', isFinance, async (req, res, next) => {
  try {
    const base = await shell(req);
    const comptes = (await loadComptes()).filter(c => ['banque', 'en_ligne', 'terminal'].includes(c.type) && c.actif);
    const compte = comptes.find(c => c.id === int(req.query.compte)) || comptes.find(c => c.type === 'banque') || comptes[0];
    if (!compte) return res.render('compta-banque.hbs', { ...base, pageTitle: 'Banque', tab: 'banque', vide: true });
    const filtre = ['a_traiter', 'rapproche', 'ignore', 'tout'].includes(req.query.statut) ? req.query.statut : 'a_traiter';
    const [lignesRes, etat, soldeBanque, imports, postes, tousComptes, membresList, horsExtrait, propositions, controle] = await Promise.all([
      db.query(
        `SELECT l.*, to_char(l.date_operation, 'YYYY-MM-DD') AS date_iso,
                (SELECT json_agg(json_build_object('id', e.id, 'libelle', e.libelle, 'montant', e.montant, 'sens', e.sens, 'piece', x.code || '/' || lpad(e.numero::text, 4, '0')))
                   FROM compta_rapprochements r JOIN compta_ecritures e ON e.id = r.ecriture_id JOIN compta_exercices x ON x.id = e.exercice_id
                  WHERE r.ligne_id = l.id) AS ecritures
           FROM compta_banque_lignes l WHERE l.compte_id = $1 ${filtre === 'tout' ? '' : 'AND l.statut = $2'}
          ORDER BY l.date_operation DESC, l.id DESC LIMIT 400`,
        filtre === 'tout' ? [compte.id] : [compte.id, filtre]
      ),
      B.etat(db, compte.id),
      G.parametre(db, `solde_banque_${compte.id}`, null),
      db.query(`SELECT fichier_nom, nb_lignes, nb_nouvelles, importe_par_nom, to_char(created_at AT TIME ZONE '${C.TZ}', 'DD/MM/YYYY HH24:MI') AS quand
                  FROM compta_banque_imports WHERE compte_id = $1 ORDER BY id DESC LIMIT 5`, [compte.id]),
      loadPostes(),
      loadComptes(),
      G.membres(db, null),
      B.horsExtrait(db, compte.id),
      B.propositionsHorsExtrait(db, compte.id),
      B.controleSolde(db, compte.id),
    ]);
    const lignes = [];
    for (const l of lignesRes.rows) {
      const sugg = l.statut === 'a_traiter' ? await B.suggestions(db, { ...l, date_operation: l.date_iso }) : [];
      lignes.push({
        ...l,
        dateFmt: C.frDate(l.date_iso),
        montantFmt: C.euro(l.montant),
        entrant: Number(l.montant) > 0,
        aTraiter: l.statut === 'a_traiter',
        rapproche: l.statut === 'rapproche',
        ignoree: l.statut === 'ignore',
        suggestions: sugg.map(e => ({ ...e, montantFmt: C.euro(e.montant), dateFmt: C.frDate(e.date_reglement || e.date_piece), sure: e.score >= 60 })),
        json: { id: l.id, montant: Number(l.montant), date: l.date_iso, tiers: l.contrepartie_nom || '', communication: l.communication || '' },
      });
    }
    // Solde comptable du compte à la date du solde bancaire indiqué (ou aujourd'hui)
    let comparaison = null;
    const sb = soldeBanque ? JSON.parse(soldeBanque) : null;
    const dateRef = sb ? sb.date : C.today();
    const ex = C.containing(base.exercicesBruts, dateRef);
    if (ex) {
      const soldes = await C.soldesComptes(db, ex, dateRef);
      const sc = soldes.find(s => s.id === compte.id);
      comparaison = {
        dateFmt: C.frDate(dateRef),
        comptableFmt: C.euro(sc ? sc.solde : 0),
        banqueFmt: sb ? C.euro(sb.montant) : null,
        ecart: sb ? C.round(Number(sb.montant) - (sc ? sc.solde : 0)) : null,
      };
      if (comparaison.ecart !== null) comparaison.ecartFmt = C.euro(comparaison.ecart);
    }
    res.render('compta-banque.hbs', {
      ...base,
      pageTitle: 'Banque',
      tab: 'banque',
      comptes: comptes.map(c => ({ ...c, selected: c.id === compte.id })),
      compte,
      filtre,
      filtres: [['a_traiter', 'À traiter'], ['rapproche', 'Rapprochés'], ['ignore', 'Ignorés'], ['tout', 'Tous']].map(([k, label]) => ({ k, label, on: k === filtre })),
      lignes,
      etat,
      comparaison,
      horsExtrait: horsExtrait.filter(e => !e.apres).map(e => ({ ...e, dateFmt: C.frDate(e.date_iso), effetFmt: C.euro(e.effet) })),
      horsExtraitTotalFmt: C.euro(horsExtrait.filter(e => !e.apres).reduce((t, e) => t + e.effet, 0)),
      controle: controle && {
        ...controle, debutFmt: C.frDate(controle.debut), finFmt: C.frDate(controle.fin), banqueFmt: C.euro(controle.banque), journalFmt: C.euro(controle.journal),
        ecartFmt: C.euro(controle.ecart), absentesFmt: C.euro(controle.absentes.total), aTraiterFmt: C.euro(controle.aTraiter.total), ignoresFmt: C.euro(controle.ignores.total),
      },
      propositions: propositions.map(p => ({
        ligneId: p.ligne.id, ignoree: p.ligne.statut === 'ignore', dateFmt: C.frDate(p.ligne.date_iso), montantFmt: C.euro(p.ligne.montant),
        mouvement: p.ligne.contrepartie_nom || p.ligne.communication || p.ligne.libelle,
        ids: p.ecritures.map(e => e.id).join(','), nb: p.ecritures.length, pieces: p.ecritures.map(e => e.piece).join(', '),
      })),
      apresExtrait: horsExtrait.filter(e => e.apres).map(e => ({ ...e, dateFmt: C.frDate(e.date_iso), effetFmt: C.euro(e.effet) })),
      apresExtraitTotalFmt: C.euro(horsExtrait.filter(e => e.apres).reduce((t, e) => t + e.effet, 0)),
      finExtraitFmt: etat.derniere ? C.frDate(etat.derniere) : '',
      soldeBanque: sb,
      imports: imports.rows,
      postesOptions: postes.filter(p => p.actif),
      comptesOptions: tousComptes.filter(c => c.actif && c.id !== compte.id),
      editionsOptions: editionOptions(),
      membresOptions: membresList.filter(m => m.actif),
      today: C.today(),
    });
  } catch (err) { next(err); }
});

router.post('/banque/import', isFinance, (req, res, next) => upload.single('fichier')(req, res, err => (err ? res.status(400).json({ error: 'Fichier trop lourd ou illisible.' }) : next())), async (req, res) => {
  try {
    const compteId = int(req.body.compte_id);
    const comptes = await loadComptes();
    if (!comptes.some(c => c.id === compteId)) throw new Error('Compte invalide.');
    if (!req.file) throw new Error('Choisir le fichier CSV exporté depuis la banque.');
    const texte = req.file.buffer.toString('utf8');
    const r = await B.importer(db, { compteId, fichierNom: req.file.originalname, texte, auteur: auteur(req) });
    const exercices = await C.listExercices(db);
    const auto = await B.rapprochementAuto(db, { compteId, auteur: auteur(req), exercices });
    audit(req, 'compta_banque_import', `${req.file.originalname} : ${r.nouvelles} nouveaux mouvements, ${auto} rapprochés automatiquement`);
    res.json({ ok: true, ...r, auto });
  } catch (err) { fail(res, err, 'Import bancaire'); }
});

router.post('/banque/auto', isFinance, async (req, res) => {
  try {
    const faits = await B.rapprochementAuto(db, { compteId: int(req.body.compte_id), auteur: auteur(req), exercices: await C.listExercices(db) });
    res.json({ ok: true, faits });
  } catch (err) { fail(res, err, 'Rapprochement automatique'); }
});

router.post('/banque/lignes/:id(\\d+)/rapprocher', isFinance, async (req, res) => {
  try {
    await B.rapprocher(db, { ligneId: int(req.params.id), ecritureIds: req.body.ecritures, auteur: auteur(req), exercices: await C.listExercices(db) });
    audit(req, 'compta_rapprochement', `Ligne bancaire #${req.params.id} ↔ écritures ${[].concat(req.body.ecritures).join(', ')}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Rapprochement'); }
});

// Écritures pour un rapprochement à la main (une ou plusieurs) : non rapprochées, recherche libre.
router.get('/banque/lignes/:id(\\d+)/candidats', isFinance, async (req, res) => {
  try {
    const ligne = (await db.query(`SELECT *, to_char(date_operation, 'YYYY-MM-DD') AS date_iso FROM compta_banque_lignes WHERE id = $1`, [req.params.id])).rows[0];
    if (!ligne) return res.status(404).json({ error: 'Ligne introuvable.' });
    const q = C.text(req.query.q, 100);
    const { rows } = await db.query(
      `SELECT e.id, e.sens, e.montant::float AS montant, e.libelle, e.tiers, x.code || '/' || lpad(e.numero::text, 4, '0') AS piece, e.compte_id, e.compte_dest_id,
              to_char(COALESCE(e.date_reglement, e.date_piece), 'DD/MM/YYYY') AS date, c.nom AS compte, d.nom AS compte_dest
         FROM compta_ecritures e JOIN compta_exercices x ON x.id = e.exercice_id
         LEFT JOIN compta_comptes c ON c.id = e.compte_id LEFT JOIN compta_comptes d ON d.id = e.compte_dest_id
        WHERE NOT e.annulee AND NOT EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id)
          AND e.montant <= $1::numeric + 0.001
          AND COALESCE(e.date_reglement, e.date_piece) BETWEEN ($2::date - 180) AND ($2::date + 60)
          AND ($3::text = '' OR e.libelle ILIKE '%' || $3 || '%' OR e.tiers ILIKE '%' || $3 || '%' OR (x.code || '/' || lpad(e.numero::text, 4, '0')) ILIKE '%' || $3 || '%')
        ORDER BY ABS(e.montant - $1::numeric), COALESCE(e.date_reglement, e.date_piece) DESC LIMIT 60`,
      [Math.abs(Number(ligne.montant)).toFixed(2), ligne.date_iso, q]
    );
    const signe = e => (e.sens === 'recette' ? 1 : e.sens === 'depense' ? -1 : e.compte_dest_id === ligne.compte_id ? 1 : e.compte_id === ligne.compte_id ? -1 : 0);
    res.json({ ok: true, ecritures: rows.map(e => ({ ...e, montantFmt: C.euro(e.montant), signe: signe(e) })).filter(e => e.signe !== 0) });
  } catch (err) { fail(res, err, 'Candidats au rapprochement'); }
});

router.post('/banque/lignes/:id(\\d+)/ignorer', isFinance, async (req, res) => {
  try {
    const note = C.text(req.body.note, 500);
    if (!note) throw new Error('Indiquer pourquoi ce mouvement n\'a pas d\'écriture.');
    await db.query(`UPDATE compta_banque_lignes SET statut = 'ignore', note = $2, traite_par_nom = $3 WHERE id = $1 AND statut = 'a_traiter'`, [req.params.id, note, auteur(req)]);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Ignorer une ligne'); }
});

router.post('/banque/lignes/:id(\\d+)/defaire', isFinance, async (req, res) => {
  try {
    await B.defaire(db, int(req.params.id), auteur(req));
    audit(req, 'compta_rapprochement_defait', `Ligne bancaire #${req.params.id}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Défaire un rapprochement'); }
});

// Écriture créée depuis une ligne : recette, dépense, cotisation ou virement interne, puis rapprochée.
router.post('/banque/lignes/:id(\\d+)/creer', isFinance, async (req, res) => {
  try {
    const exercices = await C.listExercices(db);
    const ligne = (await db.query(`SELECT *, to_char(date_operation, 'YYYY-MM-DD') AS date_iso FROM compta_banque_lignes WHERE id = $1`, [req.params.id])).rows[0];
    if (!ligne || ligne.statut !== 'a_traiter') throw new Error('Ligne introuvable ou déjà traitée.');
    const entrant = Number(ligne.montant) > 0;
    const type = req.body.type;
    const postes = await loadPostes();
    const comptes = await loadComptes();
    const base = {
      montant: Math.abs(Number(ligne.montant)), date_piece: ligne.date_iso, date_reglement: ligne.date_iso, compte_id: ligne.compte_id,
      libelle: C.text(req.body.libelle, 300) || ligne.communication || ligne.contrepartie_nom || 'Mouvement bancaire',
      tiers: C.text(req.body.tiers, 200) || ligne.contrepartie_nom, reference: ligne.communication ? ligne.communication.slice(0, 200) : null,
      edition_id: int(req.body.edition_id), etiquette: C.text(req.body.etiquette, 120) || null, source: 'banque',
    };
    let f;
    if (type === 'virement') {
      const autre = comptes.find(c => c.id === int(req.body.compte_autre_id));
      if (!autre || autre.id === ligne.compte_id) throw new Error('Choisir l\'autre compte du virement.');
      f = { ...base, sens: 'virement', edition_id: null, compte_id: entrant ? autre.id : ligne.compte_id, compte_dest_id: entrant ? ligne.compte_id : autre.id };
    } else if (type === 'cotisation') {
      if (!entrant) throw new Error('Une cotisation est une recette.');
      const membre = (await G.membres(db, null)).find(m => m.id === int(req.body.membre_id));
      if (!membre) throw new Error('Choisir le membre.');
      const coti = postes.find(p => p.code === 'R-COTI');
      f = { ...base, sens: 'recette', poste_id: coti.id, edition_id: null, libelle: `Cotisation ${C.text(req.body.periode, 20) || ''}`.trim(),
        tiers: membre.nom, membre_id: membre.id, periode_cotisation: C.text(req.body.periode, 20) || null };
    } else {
      const poste = postes.find(p => p.id === int(req.body.poste_id) && p.actif);
      if (!poste) throw new Error('Choisir le poste.');
      if ((poste.sens === 'recette') !== entrant) throw new Error(`Ce mouvement est ${entrant ? 'une entrée' : 'une sortie'} : choisir un poste de ${entrant ? 'recette' : 'dépense'}.`);
      f = { ...base, sens: poste.sens, poste_id: poste.id };
    }
    await G.transaction(db, async client => {
      const e = await G.insererEcriture(client, f, { auteur: auteur(req), exercices });
      await client.query('INSERT INTO compta_rapprochements (ligne_id, ecriture_id) VALUES ($1, $2)', [ligne.id, e.id]);
      await client.query(`UPDATE compta_banque_lignes SET statut = 'rapproche', traite_par_nom = $2 WHERE id = $1`, [ligne.id, auteur(req)]);
    });
    audit(req, 'compta_ecriture_banque', `Écriture créée depuis la ligne bancaire #${ligne.id}, ${C.euro(ligne.montant)}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Écriture depuis la banque'); }
});

router.post('/banque/solde', isFinance, async (req, res) => {
  try {
    const compteId = int(req.body.compte_id);
    const date = C.text(req.body.date, 10);
    if (!C.isRealDate(date)) throw new Error('Date invalide.');
    const valeur = montant(req.body.montant, { allowZero: true, allowNegative: true });
    await G.setParametre(db, `solde_banque_${compteId}`, JSON.stringify({ date, montant: valeur }));
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Solde bancaire'); }
});

// ── Membres et cotisations ──

router.get('/membres', isFinance, async (req, res, next) => {
  try {
    const base = await shell(req);
    const periodes = [...new Set([base.exerciceBrut && base.exerciceBrut.code, ...(await db.query(`SELECT DISTINCT periode_cotisation AS p FROM compta_ecritures WHERE periode_cotisation IS NOT NULL ORDER BY 1 DESC`)).rows.map(r => r.p)].filter(Boolean))];
    const periode = periodes.includes(req.query.periode) ? req.query.periode : periodes[0] || null;
    const [list, montantCoti, comptes] = await Promise.all([G.membres(db, periode), G.parametre(db, 'cotisation_montant', '12'), loadComptes()]);
    const actifs = list.filter(m => m.actif);
    // Hausse envisagée : la cotisation posée dans la simulation de la prochaine édition
    const eds = editions.list();
    const courante = eds.find(e => e.courante);
    const prochaine = courante && eds.filter(e => e.annee > courante.annee).sort((a, b) => a.annee - b.annee)[0];
    const sim = prochaine ? await G.simulateur(db, prochaine.id) : null;
    const envisagee = sim && sim.hyp && typeof sim.hyp.cotisation === 'number' && sim.hyp.cotisation !== Number(montantCoti)
      ? { montantFmt: C.euro(sim.hyp.cotisation), edition: prochaine.nom, editionId: prochaine.id } : null;
    res.render('compta-membres.hbs', {
      cotisationEnvisagee: envisagee,
      ...base,
      pageTitle: 'Membres',
      tab: 'membres',
      periodes: periodes.map(p => ({ p, selected: p === periode })),
      periode,
      montantCoti,
      membres: list.map(m => ({
        ...m, duFmt: C.euro(Math.abs(m.du)), doit: m.du > 0.005, creance: m.du < -0.005, avanceFmt: C.euro(m.avance), renduFmt: C.euro(m.rendu),
        depensesFmt: C.euro(m.depenses), pretsFmt: m.prets ? C.euro(m.prets) : null,
        cotiFmt: m.cotisationPayee ? `${C.euro(m.cotisationPayee.montant)} le ${C.frDate(m.cotisationPayee.date)}` : null,
        historique: (m.cotisations || []).map(c => `${c.periode || '?'} : ${C.euro(c.montant)}`).join(' · '),
      })),
      nbPayees: actifs.filter(m => m.cotisationPayee).length,
      nbActifs: actifs.length,
      totalDuFmt: C.euro(list.reduce((t, m) => t + Math.max(0, m.du), 0)),
      comptesBanque: comptes.filter(c => c.actif && ['banque', 'caisse'].includes(c.type)),
      today: C.today(),
    });
  } catch (err) { next(err); }
});

router.post('/membres', isFinance, async (req, res) => {
  try {
    const nom = C.text(req.body.nom, 160);
    if (!nom) throw new Error('Nom obligatoire.');
    await G.creerMembre(db, { nom, email: C.text(req.body.email, 255) || null, effectif: req.body.effectif !== false && req.body.effectif !== 'false' });
    audit(req, 'compta_membre', `Membre ajouté : ${nom}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Ajout membre'); }
});

router.post('/membres/:id(\\d+)', isFinance, async (req, res) => {
  try {
    const nom = C.text(req.body.nom, 160);
    if (!nom) throw new Error('Nom obligatoire.');
    await db.query('UPDATE compta_membres SET nom = $2, email = $3, effectif = $4, actif = $5, note = $6 WHERE id = $1',
      [req.params.id, nom, C.text(req.body.email, 255) || null, !!req.body.effectif, !!req.body.actif, C.text(req.body.note, 1000) || null]);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Modification membre'); }
});

// Cotisation reçue (hors banque, ou avant l'import de l'extrait) ou remboursement d'un membre.
router.post('/membres/:id(\\d+)/operation', isFinance, async (req, res) => {
  try {
    const exercices = await C.listExercices(db);
    const membre = (await G.membres(db, null)).find(m => m.id === int(req.params.id));
    if (!membre) throw new Error('Membre introuvable.');
    const comptes = await loadComptes();
    const compte = comptes.find(c => c.id === int(req.body.compte_id) && ['banque', 'caisse'].includes(c.type));
    if (!compte) throw new Error('Choisir le compte.');
    const date = C.text(req.body.date, 10);
    if (!C.isRealDate(date) || date > C.today()) throw new Error('Date invalide.');
    const m = montant(req.body.montant);
    let f;
    if (req.body.type === 'cotisation') {
      const postes = await G.posteIds(db);
      const periode = C.text(req.body.periode, 20) || null;
      // Une cotisation par membre et par période : une seconde serait comptée deux fois (et en banque)
      const deja = periode && (membre.cotisations || []).find(c => c.periode === periode);
      if (deja) throw new Error(`${membre.nom} a déjà payé sa cotisation ${periode} (${C.euro(deja.montant)} le ${C.frDate(deja.date)}). Pour la rattacher à une autre période, corriger la période sur la fiche de cette cotisation.`);
      f = { sens: 'recette', poste_id: postes['R-COTI'], compte_id: compte.id, montant: m, date_piece: date, date_reglement: date,
        libelle: `Cotisation${periode ? ` ${periode}` : ''}`, tiers: membre.nom, membre_id: membre.id, periode_cotisation: periode, source: 'manuel' };
    } else if (req.body.type === 'remboursement') {
      if (!membre.compte_id) throw new Error('Ce membre n\'a pas de compte courant.');
      f = { sens: 'virement', compte_id: compte.id, compte_dest_id: membre.compte_id, montant: m, date_piece: date, date_reglement: date,
        libelle: `Remboursement à ${membre.nom}`, tiers: membre.nom, membre_id: membre.id, source: 'manuel' };
    } else throw new Error('Opération inconnue.');
    const e = await G.transaction(db, client => G.insererEcriture(client, f, { auteur: auteur(req), exercices }));
    audit(req, 'compta_membre_operation', `${req.body.type} ${membre.nom} ${C.euro(m)} (${e.piece})`);
    res.json({ ok: true, piece: e.piece });
  } catch (err) { fail(res, err, 'Opération membre'); }
});

// ── Subsides ──

function parseSubside(body) {
  const f = {
    organisme: C.text(body.organisme, 160), objet: C.text(body.objet, 1000), edition_id: int(body.edition_id),
    statut: body.statut, montant_demande: body.montant_demande ? montant(body.montant_demande, { allowZero: true }) : null,
    date_demande: C.text(body.date_demande, 10) || null, montant_accorde: body.montant_accorde ? montant(body.montant_accorde, { allowZero: true }) : null,
    date_decision: C.text(body.date_decision, 10) || null, echeance_justification: C.text(body.echeance_justification, 10) || null,
    etiquette: C.text(body.etiquette, 120) || null, note: C.text(body.note, 2000) || null,
  };
  if (!f.organisme) throw new Error('Organisme obligatoire.');
  if (!f.objet) throw new Error('Objet obligatoire.');
  if (!G.SUBSIDE_STATUTS[f.statut]) throw new Error('Statut invalide.');
  for (const k of ['date_demande', 'date_decision', 'echeance_justification']) if (f[k] && !C.isRealDate(f[k])) throw new Error('Date invalide.');
  if (f.edition_id && !editions.list().some(e => e.id === f.edition_id)) throw new Error('Édition invalide.');
  return f;
}

router.get('/subsides', isFinance, async (req, res, next) => {
  try {
    const base = await shell(req);
    const list = await G.subsides(db);
    res.render('compta-subsides.hbs', {
      ...base,
      pageTitle: 'Subsides',
      tab: 'subsides',
      subsides: list.map(s => ({
        ...s, json: s, demandeFmt: s.montant_demande === null ? '—' : C.euro(s.montant_demande), accordeFmt: s.montant_accorde === null ? '—' : C.euro(s.montant_accorde),
        recuFmt: C.euro(s.recu), justifieFmt: C.euro(s.justifie), resteFmt: s.resteARecevoir ? C.euro(s.resteARecevoir) : '',
        echeanceFmt: C.frDate(s.echeance_iso), echeanceProche: s.echeance_iso && s.echeance_iso <= C.shiftDate(C.today(), 30) && !['justifie', 'refuse'].includes(s.statut),
      })),
      totalAccordeFmt: C.euro(list.filter(s => ['accorde', 'recu', 'justifie'].includes(s.statut)).reduce((t, s) => t + Number(s.montant_accorde || 0), 0)),
      totalRecuFmt: C.euro(list.reduce((t, s) => t + s.recu, 0)),
      totalResteFmt: C.euro(list.reduce((t, s) => t + s.resteARecevoir, 0)),
      statuts: Object.entries(G.SUBSIDE_STATUTS).map(([k, v]) => ({ k, label: v.label })),
      editionsOptions: editionOptions(),
    });
  } catch (err) { next(err); }
});

router.post('/subsides', isFinance, async (req, res) => {
  try {
    const f = parseSubside(req.body || {});
    const id = int(req.body.id);
    const cols = Object.keys(f);
    if (id) {
      await db.query(`UPDATE compta_subsides SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...cols.map(c => f[c])]);
    } else {
      await db.query(`INSERT INTO compta_subsides (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map(c => f[c]));
    }
    audit(req, 'compta_subside', `${id ? 'Modifié' : 'Ajouté'} : ${f.organisme} — ${f.objet}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Subside'); }
});

// Dossier de justification : toutes les pièces portant l'étiquette du subside.
router.get('/subsides/:id(\\d+)/justification', isFinance, async (req, res) => {
  try {
    const s = (await db.query('SELECT * FROM compta_subsides WHERE id = $1', [req.params.id])).rows[0];
    if (!s || !s.etiquette) return res.status(404).send('Subside introuvable ou sans étiquette.');
    const { rows } = await db.query(
      `SELECT x.code || '/' || lpad(e.numero::text, 4, '0') AS piece, to_char(e.date_piece, 'DD/MM/YYYY') AS date, e.sens, e.libelle, e.tiers,
              p.libelle AS poste, e.montant::float AS montant, to_char(e.date_reglement, 'DD/MM/YYYY') AS regle, e.justificatif_nom
         FROM compta_ecritures e JOIN compta_exercices x ON x.id = e.exercice_id LEFT JOIN compta_postes p ON p.id = e.poste_id
        WHERE NOT e.annulee AND e.etiquette = $1 ORDER BY e.date_piece, e.id`,
      [s.etiquette]
    );
    const wb = new ExcelJS.Workbook();
    addSheet(wb, 'Justification', [
      { header: 'Pièce', key: 'piece' }, { header: 'Date', key: 'date' }, { header: 'Type', key: 'type' }, { header: 'Libellé', key: 'libelle', width: 40 },
      { header: 'Fournisseur ou payeur', key: 'tiers' }, { header: 'Poste', key: 'poste' }, { header: 'Montant', key: 'montant', format: 'euro' },
      { header: 'Payée le', key: 'regle' }, { header: 'Justificatif', key: 'justificatif', width: 30 },
    ], rows.map(r => ({ ...r, type: r.sens === 'recette' ? 'Recette' : 'Dépense', montant: r.sens === 'depense' ? -r.montant : r.montant, justificatif: r.justificatif_nom || 'MANQUANT' })));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="justification_${s.etiquette.replace(/[^\w-]+/g, '_')}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    errorLog.record('internal', `Justification subside — ${err.message}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible.');
  }
});

// ── Caisses du festival ──

router.get('/caisses', isFinance, async (req, res, next) => {
  try {
    const base = await shell(req);
    const list = editions.list();
    const edition = list.find(e => e.id === int(req.query.edition)) || list.find(e => e.id === req.session.comptaEditionId) || list.find(e => e.courante) || list[0];
    const [caisses, comptes, postes] = await Promise.all([G.caisses(db, edition && edition.id), loadComptes(), loadPostes()]);
    res.render('compta-caisses.hbs', {
      ...base,
      pageTitle: 'Caisses',
      tab: 'edition',
      editionView: true,
      pickerAction: '/admin/comptabilite/caisses',
      edition,
      editionsPicker: list.map(e => ({ id: e.id, nom: e.nom, selected: edition && e.id === edition.id })),
      caisses: caisses.map(k => ({
        ...k, json: k, cloturee: k.statut === 'cloturee', dateFmt: C.frDate(k.date_iso), fondFmt: C.euro(k.fond_initial), payeFmt: C.euro(k.paye),
        comptageFmt: k.comptage_final === null ? '—' : C.euro(k.comptage_final), ventesFmt: k.ventes === null ? '—' : C.euro(k.ventes),
        ecartFmt: k.ecart === null ? null : `${k.ecart > 0 ? '+' : ''}${C.euro(k.ecart)}`, ecartNeg: k.ecart !== null && k.ecart < 0,
        paiements: k.paiements.map(p => ({ ...p, montantFmt: C.euro(p.montant), poste: (postes.find(x => x.id === p.poste_id) || {}).libelle })),
      })),
      comptesCaisse: comptes.filter(c => c.actif && c.type === 'caisse'),
      comptesFond: comptes.filter(c => c.actif && c.type !== 'caisse'),
      postesRecettes: postes.filter(p => p.actif && p.sens === 'recette'),
      postesDepenses: postes.filter(p => p.actif && p.sens === 'depense'),
      today: C.today(),
    });
  } catch (err) { next(err); }
});

router.post('/caisses', isFinance, async (req, res) => {
  try {
    const b = req.body || {};
    const f = {
      edition_id: int(b.edition_id), nom: C.text(b.nom, 120), compte_id: int(b.compte_id), date_caisse: C.text(b.date_caisse, 10),
      fond_initial: b.fond_initial ? montant(b.fond_initial, { allowZero: true }) : '0.00', fond_compte_id: int(b.fond_compte_id),
      comptage_final: String(b.comptage_final || '').trim() ? montant(b.comptage_final, { allowZero: true }) : null,
      poste_ventes_id: int(b.poste_ventes_id), recette_attendue: String(b.recette_attendue || '').trim() ? montant(b.recette_attendue, { allowZero: true }) : null,
      depot_compte_id: int(b.depot_compte_id), date_depot: C.text(b.date_depot, 10) || null, note: C.text(b.note, 2000) || null,
    };
    if (!f.nom) throw new Error('Nom de la caisse obligatoire (ex. Caisse du bar).');
    if (!f.compte_id) throw new Error('Choisir le compte de caisse.');
    if (!C.isRealDate(f.date_caisse)) throw new Error('Date invalide.');
    if (f.date_depot && !C.isRealDate(f.date_depot)) throw new Error('Date de dépôt invalide.');
    const id = int(b.id);
    const cols = Object.keys(f);
    if (id) {
      const { rowCount } = await db.query(`UPDATE compta_caisses SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 AND statut = 'ouverte'`, [id, ...cols.map(c => f[c])]);
      if (!rowCount) throw new Error('Une caisse clôturée ne se modifie plus.');
    } else {
      await db.query(`INSERT INTO compta_caisses (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map(c => f[c]));
    }
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Caisse'); }
});

router.post('/caisses/:id(\\d+)/paiements', isFinance, async (req, res) => {
  try {
    const k = (await db.query('SELECT statut FROM compta_caisses WHERE id = $1', [req.params.id])).rows[0];
    if (!k || k.statut !== 'ouverte') throw new Error('Caisse introuvable ou clôturée.');
    if (req.body.supprimer) {
      await db.query('DELETE FROM compta_caisse_paiements WHERE id = $1 AND caisse_id = $2', [int(req.body.supprimer), req.params.id]);
      return res.json({ ok: true });
    }
    const libelle = C.text(req.body.libelle, 300);
    if (!libelle) throw new Error('Libellé obligatoire.');
    const poste = (await loadPostes()).find(p => p.id === int(req.body.poste_id) && p.sens === 'depense');
    if (!poste) throw new Error('Choisir un poste de dépense.');
    await db.query('INSERT INTO compta_caisse_paiements (caisse_id, libelle, tiers, poste_id, montant) VALUES ($1, $2, $3, $4, $5)',
      [req.params.id, libelle, C.text(req.body.tiers, 200) || null, poste.id, montant(req.body.montant)]);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Paiement de caisse'); }
});

router.post('/caisses/:id(\\d+)/cloturer', isFinance, async (req, res) => {
  try {
    const r = await G.cloturerCaisse(db, int(req.params.id), { auteur: auteur(req) });
    audit(req, 'compta_caisse', `Caisse #${req.params.id} clôturée, ventes ${C.euro(r.ventes)}`);
    res.json({ ok: true, ...r });
  } catch (err) { fail(res, err, 'Clôture de caisse'); }
});

// ── Fréquentation ──

router.post('/edition/frequentation', isFinance, async (req, res) => {
  try {
    const edition = editions.list().find(e => e.id === int(req.body.edition_id));
    if (!edition) throw new Error('Édition introuvable.');
    const nombres = req.body.nombres && typeof req.body.nombres === 'object' ? req.body.nombres : {};
    await G.transaction(db, async client => {
      for (const canal of Object.keys(G.CANAUX)) {
        const raw = String(nombres[canal] ?? '').trim();
        if (raw === '') {
          await client.query('DELETE FROM compta_frequentation WHERE edition_id = $1 AND canal = $2', [edition.id, canal]);
          continue;
        }
        const n = parseInt(raw, 10);
        if (!Number.isInteger(n) || n < 0 || String(n) !== raw.replace(/^0+(?=\d)/, '')) throw new Error(`Nombre invalide : ${G.CANAUX[canal]}.`);
        await client.query(`INSERT INTO compta_frequentation (edition_id, canal, nombre) VALUES ($1, $2, $3)
                            ON CONFLICT (edition_id, canal) DO UPDATE SET nombre = EXCLUDED.nombre`, [edition.id, canal, n]);
      }
    });
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Fréquentation'); }
});

// ── Versions de budget ──

router.post('/edition/versions', isFinance, async (req, res) => {
  try {
    const edition = editions.list().find(e => e.id === int(req.body.edition_id));
    if (!edition) throw new Error('Édition introuvable.');
    const nom = C.text(req.body.nom, 120);
    if (!nom) throw new Error('Nom de la version obligatoire.');
    const participants = req.body.participants ? parseInt(req.body.participants, 10) : null;
    if (participants !== null && (!Number.isInteger(participants) || participants < 0)) throw new Error('Nombre de participants invalide.');
    let id;
    if (req.body.mode === 'scenario') {
      if (!participants) throw new Error('Indiquer le nombre de participants du scénario.');
      id = await G.creerScenario(db, { sourceId: int(req.body.source_id), nom, participants });
    } else {
      id = await G.transaction(db, async client => {
        // Une copie garde le mode de calcul de sa source ; une version vide calcule ses postes variables
        const src = int(req.body.source_id) && req.body.mode !== 'vide'
          ? (await client.query('SELECT id, auto_variables, participants FROM compta_budget_versions WHERE id = $1 AND edition_id = $2', [int(req.body.source_id), edition.id])).rows[0]
          : null;
        const v = (await client.query('INSERT INTO compta_budget_versions (edition_id, nom, participants, auto_variables) VALUES ($1, $2, $3, $4) RETURNING id',
          [edition.id, nom, participants !== null ? participants : src ? src.participants : null, src ? src.auto_variables : true])).rows[0].id;
        if (src) {
          await client.query('INSERT INTO compta_budget_lignes (version_id, poste_id, montant, par_personne) SELECT $1, poste_id, montant, par_personne FROM compta_budget_lignes WHERE version_id = $2', [v, src.id]);
        }
        return v;
      });
    }
    await G.appliquerVariables(db, edition.id, id);
    audit(req, 'compta_budget_version', `${edition.nom} : version « ${nom} »`);
    res.json({ ok: true, id });
  } catch (err) { fail(res, err, 'Version de budget'); }
});

router.post('/edition/versions/:id(\\d+)', isFinance, async (req, res) => {
  try {
    const v = (await db.query('SELECT * FROM compta_budget_versions WHERE id = $1', [req.params.id])).rows[0];
    if (!v) throw new Error('Version introuvable.');
    const nomAuteur = auteur(req);
    if (req.body.action === 'verrouiller' || req.body.action === 'deverrouiller') {
      const on = req.body.action === 'verrouiller';
      await db.query(`UPDATE compta_budget_versions SET verrouillee = $2, verrouillee_par_nom = $3, verrouillee_at = ${on ? 'now()' : 'NULL'}${on ? ', auto_variables = false' : ''} WHERE id = $1`,
        [v.id, on, on ? nomAuteur : null]);
    } else if (req.body.action === 'reference') {
      await G.transaction(db, async client => {
        await client.query('UPDATE compta_budget_versions SET reference = false WHERE edition_id = $1', [v.edition_id]);
        await client.query('UPDATE compta_budget_versions SET reference = true WHERE id = $1', [v.id]);
      });
    } else if (req.body.action === 'supprimer') {
      if (v.reference) throw new Error('La version de référence ne se supprime pas : en choisir une autre d\'abord.');
      if (v.verrouillee) throw new Error('Une version verrouillée ne se supprime pas : la déverrouiller d\'abord.');
      await db.query('DELETE FROM compta_budget_versions WHERE id = $1', [v.id]);
    } else if (req.body.action === undefined && req.body.nom !== undefined) {
      const nom = C.text(req.body.nom, 120) || v.nom;
      const participants = String(req.body.participants ?? '').trim() ? parseInt(req.body.participants, 10) : null;
      if (v.verrouillee && participants !== v.participants) throw new Error('Version verrouillée : seul le nom peut changer.');
      if (participants !== null && (!Number.isInteger(participants) || participants < 0)) throw new Error('Nombre de participants invalide.');
      await db.query('UPDATE compta_budget_versions SET nom = $2, participants = $3 WHERE id = $1', [v.id, nom, participants]);
      await G.appliquerVariables(db, v.edition_id, v.id);
    } else {
      throw new Error('Action inconnue.');
    }
    audit(req, 'compta_budget_version', `Version #${v.id} : ${req.body.action || 'modifiée'}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Version de budget'); }
});

// ── Échéances ──

router.get('/echeances', isFinance, async (req, res, next) => {
  try {
    const base = await shell(req);
    const list = await G.echeances(db);
    res.render('compta-echeances.hbs', {
      ...base,
      pageTitle: 'Échéances',
      tab: 'echeances',
      echeances: list.map(e => ({ ...e, dateFmt: C.frDate(e.date_iso), faitFmt: C.frDate(e.fait_iso), fait: !!e.fait_le, manuelle: !e.cle_auto,
        categorieLabel: { legal: 'Légal', subside: 'Subside', assurance: 'Assurance', autre: 'Autre' }[e.categorie] })),
      today: C.today(),
    });
  } catch (err) { next(err); }
});

router.post('/echeances', isFinance, async (req, res) => {
  try {
    const titre = C.text(req.body.titre, 200);
    const date = C.text(req.body.date_limite, 10);
    if (!titre) throw new Error('Titre obligatoire.');
    if (!C.isRealDate(date)) throw new Error('Date invalide.');
    const categorie = ['legal', 'subside', 'assurance', 'autre'].includes(req.body.categorie) ? req.body.categorie : 'autre';
    await db.query('INSERT INTO compta_echeances (titre, description, date_limite, categorie) VALUES ($1, $2, $3, $4)', [titre, C.text(req.body.description, 2000) || null, date, categorie]);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Échéance'); }
});

router.post('/echeances/:id(\\d+)', isFinance, async (req, res) => {
  try {
    if (req.body.action === 'fait') await db.query('UPDATE compta_echeances SET fait_le = $2, fait_par_nom = $3 WHERE id = $1', [req.params.id, C.today(), auteur(req)]);
    else if (req.body.action === 'rouvrir') await db.query('UPDATE compta_echeances SET fait_le = NULL, fait_par_nom = NULL WHERE id = $1', [req.params.id]);
    else if (req.body.action === 'supprimer') await db.query('DELETE FROM compta_echeances WHERE id = $1 AND cle_auto IS NULL', [req.params.id]);
    else throw new Error('Action inconnue.');
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Échéance'); }
});

// ── Paramètres complémentaires ──

router.post('/parametres/gestion', isFinance, async (req, res) => {
  try {
    await G.setParametre(db, 'seuil_tresorerie', montant(req.body.seuil_tresorerie, { allowZero: true }));
    await G.setParametre(db, 'cotisation_montant', montant(req.body.cotisation_montant, { allowZero: true }));
    const jours = parseInt(req.body.alerte_sponsor_jours, 10);
    if (!Number.isInteger(jours) || jours < 1 || jours > 365) throw new Error('Délai de relance des sponsors invalide.');
    await G.setParametre(db, 'alerte_sponsor_jours', jours);
    if (req.body.alerte_budget_pct !== undefined) {
      const pc = parseInt(req.body.alerte_budget_pct, 10);
      if (!Number.isInteger(pc) || pc < 1 || pc > 100) throw new Error('Seuil d\'alerte du budget : entre 1 et 100 %.');
      await G.setParametre(db, 'alerte_budget_pct', pc);
    }
    const variables = [].concat(req.body.variables || []).map(Number);
    await db.query('UPDATE compta_postes SET variable = (id = ANY($1))', [variables]);
    res.json({ ok: true, flash: 'saved' });
  } catch (err) { fail(res, err, 'Paramètres de gestion'); }
});

// ── Dossier de clôture pour l'assemblée générale ──

router.get('/cloture.pdf', isFinance, async (req, res) => {
  try {
    const base = await shell(req);
    if (!base.exerciceBrut) return res.redirect('/admin/comptabilite');
    const doc = await buildCloturePdf(db, base.exerciceBrut);
    audit(req, 'export', `Dossier de clôture « ${base.exerciceBrut.libelle} »`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_cloture_${base.exerciceBrut.code}.pdf"`);
    doc.pipe(res);
    doc.end();
  } catch (err) {
    console.error('❌ Dossier de clôture:', err);
    errorLog.record('internal', `Dossier de clôture — ${err.message}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Patrimoine : stocks, matériel et autres biens ──

// Un exercice clôturé garde son état du patrimoine : un bien qui y figurait ne se modifie plus, il se
// sort du patrimoine (date de sortie après la clôture). Les dates ne tombent pas dans un exercice clôturé.
const dateBienLibre = (exercices, iso, label) => {
  const ex = C.containing(exercices, iso);
  if (ex && ex.statut === 'cloture') throw new Error(`${label} : l'exercice ${ex.libelle} est clôturé.`);
};
const figeParCloture = (exercices, bien) => exercices.find(e => e.statut === 'cloture'
  && bien.date_entree <= e.fin && (!bien.date_sortie || bien.date_sortie > e.fin));

function parseBien(body) {
  const nom = C.text(body.nom, 160);
  if (!nom) throw new Error('Nom du bien manquant.');
  const categorie = C.CATEGORIES_BIEN[body.categorie] ? body.categorie : null;
  if (!categorie) throw new Error('Catégorie invalide.');
  const quantite = body.quantite === '' || body.quantite == null ? 1 : C.parseAmount(body.quantite);
  if (!quantite || quantite <= 0) throw new Error('Quantité invalide.');
  const valeur = C.parseAmount(body.valeur_unitaire, { allowZero: true });
  if (valeur === null) throw new Error('Valeur unitaire invalide.');
  const dateEntree = body.date_entree || C.today();
  if (!C.isRealDate(dateEntree)) throw new Error('Date d\'entrée invalide.');
  return { nom, categorie, quantite, valeur_unitaire: valeur, lieu: C.text(body.lieu, 200) || null, note: C.text(body.note, 2000) || null, date_entree: dateEntree };
}

router.get('/patrimoine', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    const arret = ctx.exerciceBrut ? (ctx.exerciceBrut.fin < C.today() ? ctx.exerciceBrut.fin : C.today()) : C.today();
    const tous = await C.biens(db, arret);
    const fmt = b => ({
      ...b,
      categorieLabel: C.CATEGORIES_BIEN[b.categorie],
      quantiteFmt: String(b.quantite).replace('.', ','),
      unitaireFmt: C.euro(b.valeur_unitaire),
      valeurFmt: C.euro(b.valeur),
      entreeFmt: C.frDate(b.date_entree),
      sortieFmt: b.date_sortie ? C.frDate(b.date_sortie) : null,
      fige: !!figeParCloture(ctx.exercicesBruts, b),
    });
    const presents = tous.filter(b => b.present);
    const listePrets = await S.prets(db);
    const fmtPret = p => ({ ...p, quantiteFmt: String(p.quantite).replace('.', ','), datePretFmt: C.frDate(p.date_pret),
      retourPrevuFmt: p.retour_prevu ? C.frDate(p.retour_prevu) : null, renduFmt: p.rendu_le ? C.frDate(p.rendu_le) : null,
      cautionFmt: p.caution ? C.euro(p.caution) : null });
    res.render('compta-patrimoine.hbs', {
      pretsEnCours: listePrets.filter(p => p.enCours).map(fmtPret),
      pretsRendus: listePrets.filter(p => !p.enCours).slice(0, 30).map(fmtPret),
      biensOptions: presents.map(b => ({ id: b.id, nom: b.nom })),
      ...ctx,
      pageTitle: 'Patrimoine · Comptabilité',
      tab: 'patrimoine',
      arretFmt: C.frDate(arret),
      aujourdhui: C.today(),
      categories: Object.entries(C.CATEGORIES_BIEN).map(([key, label]) => ({ key, label })),
      parCategorie: Object.entries(C.CATEGORIES_BIEN).map(([key, label]) => {
        const list = presents.filter(b => b.categorie === key);
        return { key, label, biens: list.map(fmt), totalFmt: C.euro(list.reduce((t, b) => t + b.valeur, 0)) };
      }).filter(c => c.biens.length),
      totalFmt: C.euro(presents.reduce((t, b) => t + b.valeur, 0)),
      autres: tous.filter(b => !b.present).map(fmt),
    });
  } catch (err) { next(err); }
});

router.post('/patrimoine', isFinance, async (req, res) => {
  try {
    const body = req.body || {};
    const f = parseBien(body);
    const exercices = await C.listExercices(db);
    dateBienLibre(exercices, f.date_entree, 'Date d\'entrée');
    const id = int(body.id);
    if (id) {
      const { rows } = await db.query(`SELECT to_char(date_entree, 'YYYY-MM-DD') AS date_entree, to_char(date_sortie, 'YYYY-MM-DD') AS date_sortie FROM compta_biens WHERE id = $1`, [id]);
      if (!rows[0]) return res.status(404).json({ error: 'Bien introuvable.' });
      const fige = figeParCloture(exercices, rows[0]);
      if (fige) throw new Error(`Ce bien figure au patrimoine de l'exercice clôturé ${fige.libelle} : il ne se modifie plus. Sortez-le du patrimoine puis inscrivez-le à nouveau.`);
      if (rows[0].date_sortie && rows[0].date_sortie < f.date_entree) throw new Error('La date d\'entrée doit précéder la date de sortie.');
      await db.query(
        `UPDATE compta_biens SET nom = $2, categorie = $3, quantite = $4, valeur_unitaire = $5, lieu = $6, note = $7, date_entree = $8, updated_at = now() WHERE id = $1`,
        [id, f.nom, f.categorie, f.quantite, f.valeur_unitaire, f.lieu, f.note, f.date_entree]
      );
      audit(req, 'compta_bien', `Bien modifié : ${f.nom} (${C.euro(f.quantite * f.valeur_unitaire)})`);
    } else {
      await db.query(
        `INSERT INTO compta_biens (nom, categorie, quantite, valeur_unitaire, lieu, note, date_entree) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [f.nom, f.categorie, f.quantite, f.valeur_unitaire, f.lieu, f.note, f.date_entree]
      );
      audit(req, 'compta_bien', `Bien ajouté au patrimoine : ${f.nom} (${C.euro(f.quantite * f.valeur_unitaire)})`);
    }
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Patrimoine'); }
});

// Sortie du patrimoine (vendu, consommé, perdu, cassé…) ou retour si la sortie était une erreur.
router.post('/patrimoine/:id(\\d+)/sortie', isFinance, async (req, res) => {
  try {
    const body = req.body || {};
    const { rows } = await db.query(`SELECT nom, to_char(date_entree, 'YYYY-MM-DD') AS date_entree, to_char(date_sortie, 'YYYY-MM-DD') AS date_sortie FROM compta_biens WHERE id = $1`, [req.params.id]);
    const bien = rows[0];
    if (!bien) return res.status(404).json({ error: 'Bien introuvable.' });
    const exercices = await C.listExercices(db);
    if (body.annuler) {
      if (!bien.date_sortie) return res.json({ ok: true });
      dateBienLibre(exercices, bien.date_sortie, 'Sortie');
      await db.query('UPDATE compta_biens SET date_sortie = NULL, motif_sortie = NULL, updated_at = now() WHERE id = $1', [req.params.id]);
      audit(req, 'compta_bien', `Bien remis au patrimoine : ${bien.nom}`);
      return res.json({ ok: true });
    }
    const date = body.date_sortie || C.today();
    if (!C.isRealDate(date)) throw new Error('Date de sortie invalide.');
    if (date < bien.date_entree) throw new Error('La sortie ne peut pas précéder l\'entrée au patrimoine.');
    dateBienLibre(exercices, date, 'Date de sortie');
    const motif = C.text(body.motif_sortie, 300);
    if (!motif) throw new Error('Indiquez le motif de la sortie (vendu, consommé, perdu…).');
    await db.query('UPDATE compta_biens SET date_sortie = $2, motif_sortie = $3, updated_at = now() WHERE id = $1', [req.params.id, date, motif]);
    audit(req, 'compta_bien', `Bien sorti du patrimoine : ${bien.nom} (${motif})`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Sortie du patrimoine'); }
});

// Suppression d'un bien inscrit par erreur, tant qu'il n'a figuré dans aucun exercice clôturé.
router.post('/patrimoine/:id(\\d+)/supprimer', isFinance, async (req, res) => {
  try {
    const { rows } = await db.query(`SELECT nom, to_char(date_entree, 'YYYY-MM-DD') AS date_entree, to_char(date_sortie, 'YYYY-MM-DD') AS date_sortie FROM compta_biens WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Bien introuvable.' });
    const fige = figeParCloture(await C.listExercices(db), rows[0]);
    if (fige) throw new Error(`Ce bien figure au patrimoine de l'exercice clôturé ${fige.libelle} : il ne se supprime pas.`);
    await db.query('DELETE FROM compta_biens WHERE id = $1', [req.params.id]);
    audit(req, 'compta_bien', `Bien supprimé (inscrit par erreur) : ${rows[0].nom}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Suppression d\'un bien'); }
});

// ── Prêts de matériel ──

function parsePret(body) {
  const objet = C.text(body.objet, 200);
  if (!objet) throw new Error('Indiquez ce qui est prêté.');
  const emprunteur = C.text(body.emprunteur, 200);
  if (!emprunteur) throw new Error('Indiquez à qui le matériel est prêté.');
  const quantite = String(body.quantite ?? '').trim() === '' ? 1 : C.parseAmount(body.quantite);
  if (!quantite || quantite <= 0) throw new Error('Quantité invalide.');
  const datePret = body.date_pret || C.today();
  if (!C.isRealDate(datePret)) throw new Error('Date du prêt invalide.');
  const retour = body.retour_prevu || null;
  if (retour && (!C.isRealDate(retour) || retour < datePret)) throw new Error('Le retour prévu doit suivre la date du prêt.');
  const caution = String(body.caution ?? '').trim() === '' ? null : C.parseAmount(body.caution, { allowZero: true });
  if (String(body.caution ?? '').trim() !== '' && caution === null) throw new Error('Caution invalide.');
  return { objet, emprunteur, quantite, date_pret: datePret, retour_prevu: retour, caution, bien_id: int(body.bien_id),
    contact: C.text(body.contact, 200) || null, note: C.text(body.note, 2000) || null };
}

router.post('/prets', isFinance, async (req, res) => {
  try {
    const f = parsePret(req.body || {});
    if (f.bien_id && !(await db.query('SELECT 1 FROM compta_biens WHERE id = $1', [f.bien_id])).rows.length) f.bien_id = null;
    const id = int(req.body.id);
    const cols = ['objet', 'emprunteur', 'quantite', 'date_pret', 'retour_prevu', 'caution', 'bien_id', 'contact', 'note'];
    if (id) {
      const { rowCount } = await db.query(`UPDATE compta_prets SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map(c => f[c])]);
      if (!rowCount) return res.status(404).json({ error: 'Prêt introuvable.' });
      audit(req, 'compta_pret', `Prêt modifié : ${f.objet} à ${f.emprunteur}`);
    } else {
      await db.query(`INSERT INTO compta_prets (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map(c => f[c]));
      audit(req, 'compta_pret', `Matériel prêté : ${f.objet} à ${f.emprunteur}`);
    }
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Prêt de matériel'); }
});

router.post('/prets/:id(\\d+)/rendu', isFinance, async (req, res) => {
  try {
    const p = (await db.query(`SELECT objet, emprunteur, to_char(date_pret, 'YYYY-MM-DD') AS date_pret FROM compta_prets WHERE id = $1`, [req.params.id])).rows[0];
    if (!p) return res.status(404).json({ error: 'Prêt introuvable.' });
    if (req.body.annuler) {
      await db.query('UPDATE compta_prets SET rendu_le = NULL, etat_retour = NULL WHERE id = $1', [req.params.id]);
      audit(req, 'compta_pret', `Retour annulé : ${p.objet} (${p.emprunteur})`);
      return res.json({ ok: true });
    }
    const date = req.body.rendu_le || C.today();
    if (!C.isRealDate(date) || date < p.date_pret) throw new Error('La date de retour doit suivre la date du prêt.');
    await db.query('UPDATE compta_prets SET rendu_le = $2, etat_retour = $3 WHERE id = $1', [req.params.id, date, C.text(req.body.etat_retour, 300) || null]);
    audit(req, 'compta_pret', `Matériel rendu : ${p.objet} (${p.emprunteur})`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Retour de matériel'); }
});

router.post('/prets/:id(\\d+)/supprimer', isFinance, async (req, res) => {
  try {
    const { rows } = await db.query('DELETE FROM compta_prets WHERE id = $1 RETURNING objet, emprunteur', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Prêt introuvable.' });
    audit(req, 'compta_pret', `Prêt supprimé : ${rows[0].objet} (${rows[0].emprunteur})`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Suppression d\'un prêt'); }
});

// ── Justificatifs manquants ──

router.get('/justificatifs', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    const [j, nom] = await Promise.all([S.justificatifsManquants(db), G.parametre(db, 'nom_asbl', 'Gertrude Festival ASBL')]);
    res.render('compta-justificatifs.hbs', {
      ...ctx,
      pageTitle: 'Justificatifs · Comptabilité',
      tab: 'journal',
      total: j.total,
      ouvertes: j.ouvertes,
      groupes: j.groupes.map(g => {
        const m = S.messageRelance(g, nom);
        const ouvertes = g.pieces.filter(e => !e.cloture);
        return {
          ...g, totalFmt: C.euro(g.total), nombre: g.pieces.length,
          relance: g.membre && ouvertes.length ? { sujet: m.sujet, corps: m.corps, mailto: g.email ? `mailto:${encodeURIComponent(g.email)}?subject=${encodeURIComponent(m.sujet)}&body=${encodeURIComponent(m.corps)}` : null } : null,
          pieces: g.pieces.map(e => ({ ...e, montantFmt: C.euro(e.montant), dateFmt: C.frDate(e.date_reglement) })),
        };
      }),
    });
  } catch (err) { next(err); }
});

// ── Comparaison de deux versions du budget ──

router.get('/budget/comparer', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    const list = editions.list();
    const edition = list.find(e => e.id === int(req.query.edition)) || list.find(e => e.courante) || list[0];
    if (!edition) return res.redirect('/admin/comptabilite/budget');
    const vs = await G.versions(db, edition.id);
    const a = int(req.query.a) || (vs[0] && vs[0].id);
    const b = int(req.query.b) || (vs[1] && vs[1].id) || a;
    const cmp = a && b ? await S.comparerVersions(db, edition.id, a, b) : null;
    const signe = n => (n > 0 ? '+' : '') + C.euro(n);
    res.render('compta-comparer.hbs', {
      ...ctx,
      pageTitle: 'Comparer deux budgets · Comptabilité',
      tab: 'budget',
      editionView: true,
      pickerAction: '/admin/comptabilite/budget/comparer',
      editionsPicker: list.map(e => ({ id: e.id, nom: e.nom, selected: e.id === edition.id })),
      edition,
      optionsA: vs.map(v => ({ id: v.id, nom: v.nom, selected: v.id === a })),
      optionsB: vs.map(v => ({ id: v.id, nom: v.nom, selected: v.id === b })),
      cmp: cmp && {
        ...cmp,
        a: { ...cmp.a, recettesFmt: C.euro(cmp.a.recettes), depensesFmt: C.euro(cmp.a.depenses), resultatFmt: C.euro(cmp.a.resultat), negatif: cmp.a.resultat < 0 },
        b: { ...cmp.b, recettesFmt: C.euro(cmp.b.recettes), depensesFmt: C.euro(cmp.b.depenses), resultatFmt: C.euro(cmp.b.resultat), negatif: cmp.b.resultat < 0 },
        ecartRecettesFmt: signe(C.round(cmp.b.recettes - cmp.a.recettes)), ecartDepensesFmt: signe(C.round(cmp.b.depenses - cmp.a.depenses)),
        ecartResultatFmt: signe(C.round(cmp.b.resultat - cmp.a.resultat)), ecartResultatNeg: cmp.b.resultat - cmp.a.resultat < 0,
        recettes: cmp.lignes.filter(l => l.sens === 'recette').map(l => ({ ...l, aFmt: C.euro(l.a), bFmt: C.euro(l.b), ecartFmt: l.ecart ? signe(l.ecart) : '—', neg: l.ecart < 0 })),
        depenses: cmp.lignes.filter(l => l.sens === 'depense').map(l => ({ ...l, aFmt: C.euro(l.a), bFmt: C.euro(l.b), ecartFmt: l.ecart ? signe(l.ecart) : '—', neg: l.ecart > 0 })),
      },
      memeVersion: a === b,
    });
  } catch (err) { next(err); }
});

// ── Assemblée générale : convocation, procuration, rapport d'activité, comptes et budget ──

const ORDRE_DEFAUT = ex => [
  'Approbation de l\'ordre du jour',
  'Rapport d\'activité',
  `Présentation et approbation des comptes de ${/^exercice\s/i.test(ex.libelle) ? `l'e${ex.libelle.slice(1)}` : `l'exercice ${ex.libelle}`}`,
  'Présentation et approbation du budget',
  'Décharge aux administrateurs',
  'Montant de la cotisation',
  'Divers',
];
async function lireAg(exercice) {
  const raw = await G.parametre(db, `ag_${exercice.id}`, null);
  let ag = null;
  try { ag = raw ? JSON.parse(raw) : null; } catch { ag = null; }
  return { date: '', heure: '', lieu: '', signataire: '', rapport: '', editionId: null, decisions: [], ordre: ORDRE_DEFAUT(exercice), ...(ag || {}), enregistre: !!ag };
}

router.get('/assemblee', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    if (!ctx.exerciceBrut) return res.redirect('/admin/comptabilite');
    const ag = await lireAg(ctx.exerciceBrut);
    const list = editions.list();
    const suivante = list.filter(e => e.annee >= Number(ctx.exerciceBrut.fin.slice(0, 4))).sort((x, y) => x.annee - y.annee)[0] || list.find(e => e.courante);
    const editionId = ag.editionId || (suivante && suivante.id) || null;
    const membresList = (await G.membres(db, null)).filter(m => m.actif && m.effectif);
    const emails = membresList.filter(m => m.email).map(m => m.email);
    const sujet = `Convocation à l'assemblée générale${ag.date ? ` du ${C.frDate(ag.date)}` : ''}`;
    const corps = `Bonjour à toutes et à tous,\n\nVous êtes convoqués à l'assemblée générale de l'ASBL${ag.date ? ` le ${C.frDate(ag.date)}` : ''}${ag.heure ? ` à ${ag.heure}` : ''}${ag.lieu ? `, ${ag.lieu}` : ''}.\n\nOrdre du jour :\n${ag.ordre.map((o, i) => `${i + 1}. ${o}`).join('\n')}\n\nLe dossier (comptes, budget, rapport d'activité et procuration) est joint.\n\n${ag.signataire || ''}`;
    const versionRef = editionId ? (await G.versions(db, editionId)).find(v => v.reference) : null;
    res.render('compta-assemblee.hbs', {
      ...ctx,
      pageTitle: 'Assemblée générale · Comptabilité',
      tab: 'echeances',
      ag: { ...ag, ordreTexte: ag.ordre.join('\n'), decisionsTexte: (ag.decisions || []).join('\n') },
      editionsOptions: list.map(e => ({ id: e.id, nom: e.nom, selected: e.id === editionId })),
      versionRef: versionRef && { nom: versionRef.nom, verrouillee: versionRef.verrouillee, resultatFmt: C.euro(versionRef.resultat), simulee: !!versionRef.simulation },
      membres: membresList.length,
      sansEmail: membresList.filter(m => !m.email).map(m => m.nom),
      mailto: emails.length ? `mailto:?bcc=${encodeURIComponent(emails.join(','))}&subject=${encodeURIComponent(sujet)}&body=${encodeURIComponent(corps)}` : null,
      limiteConvocation: ag.date ? C.frDate(C.shiftDate(ag.date, -15)) : null,
    });
  } catch (err) { next(err); }
});

router.post('/assemblee', isFinance, async (req, res) => {
  try {
    const ctx = await shell(req);
    if (!ctx.exerciceBrut) throw new Error('Aucun exercice.');
    const b = req.body || {};
    const date = b.date || '';
    if (date && !C.isRealDate(date)) throw new Error('Date de l\'assemblée invalide.');
    const heure = C.text(b.heure, 10);
    if (heure && !/^\d{1,2}[:h]\d{2}$/.test(heure)) throw new Error('Heure attendue sous la forme 19:30.');
    const lignes = t => String(t || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, 30).map(x => x.slice(0, 300));
    const ordre = lignes(b.ordre);
    if (!ordre.length) throw new Error('L\'ordre du jour est vide.');
    const editionId = int(b.edition_id);
    const ag = { date, heure, lieu: C.text(b.lieu, 300), signataire: C.text(b.signataire, 200), rapport: C.text(b.rapport, 20000), ordre,
      decisions: lignes(b.decisions), editionId: editionValide(editionId) };
    await G.setParametre(db, `ag_${ctx.exerciceBrut.id}`, JSON.stringify(ag));
    audit(req, 'compta_ag', `Assemblée générale ${ctx.exerciceBrut.libelle} préparée${date ? ` (${C.frDate(date)})` : ''}`);
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Assemblée générale'); }
});
const editionValide = id => (id && editions.list().some(e => e.id === id) ? id : null);

router.get('/assemblee.pdf', isFinance, async (req, res) => {
  try {
    const base = await shell(req);
    if (!base.exerciceBrut) return res.redirect('/admin/comptabilite');
    const ag = await lireAg(base.exerciceBrut);
    const doc = await buildCloturePdf(db, base.exerciceBrut, { ag });
    audit(req, 'export', `Dossier d'assemblée générale « ${base.exerciceBrut.libelle} »`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_ag_${base.exerciceBrut.code}.pdf"`);
    doc.pipe(res);
    doc.end();
  } catch (err) {
    console.error('❌ Dossier d\'AG:', err);
    errorLog.record('internal', `Dossier d'AG — ${err.message}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Année civile : aide à la déclaration à l'impôt des personnes morales ──

const anneeDemandee = req => {
  const t = C.today();
  const defaut = Number(t.slice(5, 7)) <= 6 ? Number(t.slice(0, 4)) - 1 : Number(t.slice(0, 4));
  const a = parseInt(req.query.annee, 10);
  return a >= 2000 && a <= 2100 ? a : defaut;
};

router.get('/ipm', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    const annee = anneeDemandee(req);
    const a = await S.anneeCivile(db, annee);
    const anneeCourante = Number(C.today().slice(0, 4));
    res.render('compta-ipm.hbs', {
      ...ctx,
      pageTitle: `Année civile ${annee} · IPM`,
      tab: 'echeances',
      a: {
        ...a,
        debutFmt: C.frDate(a.debut), finFmt: C.frDate(a.fin), arretFmt: C.frDate(a.arret),
        recettesFmt: C.euro(a.recettes), depensesFmt: C.euro(a.depenses), resultatFmt: C.euro(a.resultat), resultatNeg: a.resultat < 0,
        tresoDebutFmt: a.tresoDebut === null ? '—' : C.euro(a.tresoDebut), tresoFinFmt: a.tresoFin === null ? '—' : C.euro(a.tresoFin),
        creancesFmt: C.euro(a.creances), dettesFmt: C.euro(a.dettes), dettesMembresFmt: C.euro(a.dettesMembres), biensFmt: C.euro(a.totalBiens),
        patrimoineNetFmt: a.patrimoineNet === null ? '—' : C.euro(a.patrimoineNet),
        rubriques: a.rubriques.map(x => ({ ...x, montantFmt: C.euro(x.montant) })),
        interets: a.interets.map(x => ({ ...x, montantFmt: C.euro(x.montant), dFmt: C.frDate(x.d) })),
        beneficiaires: a.beneficiaires.map(x => ({ ...x, totalFmt: C.euro(x.total) })),
        exercicesTexte: a.exercices.map(e => `${e.libelle} (${C.frDate(e.debut)} → ${C.frDate(e.fin)})`).join(', '),
      },
      exerciceImposition: annee + 1,
      annees: [anneeCourante, anneeCourante - 1, anneeCourante - 2].map(y => ({ y, selected: y === annee })),
    });
  } catch (err) { next(err); }
});

router.get('/ipm.pdf', isFinance, async (req, res) => {
  try {
    const annee = anneeDemandee(req);
    const doc = await buildAnneeCivilePdf(db, annee);
    audit(req, 'export', `Comptes de l'année civile ${annee}`);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_comptes_annee_civile_${annee}.pdf"`);
    doc.pipe(res);
    doc.end();
  } catch (err) {
    console.error('❌ Comptes de l\'année civile:', err);
    errorLog.record('internal', `Comptes année civile — ${err.message}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// ── Tableau de bord du trésorier ──

router.get('/tableau', isFinance, async (req, res, next) => {
  try {
    const ctx = await shell(req);
    const t = await S.tableauDeBord(db);
    const p = t.rapport && t.rapport.patrimoine;
    const comptes = t.rapport ? t.rapport.comptes.filter(c => c.type !== 'membre' && (c.actif || c.solde)) : [];
    res.render('compta-tableau.hbs', {
      ...ctx,
      pageTitle: 'Tableau de bord · Comptabilité',
      tab: 'tableau',
      vide: !t.rapport,
      tresorerieFmt: p && C.euro(p.tresorerie), tresoNeg: p && p.tresorerie < 0,
      comptes: comptes.map(c => ({ nom: c.nom, soldeFmt: C.euro(c.solde), neg: c.solde < 0 })),
      aPayerFmt: p && C.euro(p.totalDettes), nbAPayer: p ? p.dettes.length : 0,
      aEncaisserFmt: p && C.euro(p.totalCreances), nbAEncaisser: p ? p.creances.length : 0,
      dusFmt: p && C.euro(p.dettesMembres),
      netFmt: p && C.euro(p.net), netNeg: p && p.net < 0,
      resultatFmt: t.rapport && C.euro(t.rapport.resultat.realise), resultatNeg: t.rapport && t.rapport.resultat.realise < 0,
      alertes: t.alertes.slice(0, 12), nbAlertes: t.alertes.length,
      echeances: t.echeances.map(e => ({ ...e, dateFmt: C.frDate(e.date_iso) })),
      justificatifs: t.justificatifs.ouvertes,
      prets: t.prets.map(x => ({ ...x, datePretFmt: C.frDate(x.date_pret) })), pretsEnRetard: t.pretsEnRetard.length,
      dus: t.dus.map(m => ({ nom: m.nom, duFmt: C.euro(m.du) })),
      cotisations: t.cotisations,
      budgets: t.budgets.map(b => ({
        edition: b.edition, version: b.version, seuil: b.seuil,
        depensesFmt: C.euro(b.depenses.realise), budgetDepensesFmt: C.euro(b.depenses.budget), pctDepenses: b.depenses.pct, barre: Math.min(100, b.depenses.pct || 0),
        recettesFmt: C.euro(b.recettes.realise), budgetRecettesFmt: C.euro(b.recettes.budget), pctRecettes: b.recettes.pct, barreR: Math.min(100, b.recettes.pct || 0),
        resultatBudgetFmt: C.euro(b.resultat.budget),
        aSurveiller: [...b.depasses, ...b.proches].slice(0, 6).map(l => ({ ...l, realiseFmt: C.euro(l.realise), budgetFmt: C.euro(l.budget), pctFmt: l.pct === null ? 'hors budget' : `${String(l.pct).replace('.', ',')} %`, depasse: l.etat !== 'proche' })),
      })),
      banques: t.banques.map(b => ({ ...b, dernierFmt: b.dernier ? C.frDate(b.dernier) : '—' })),
    });
  } catch (err) { next(err); }
});

// ── Sauvegarde complète et transfert vers un autre site ──

const DATA_ROOT = process.env.DATA_DIR || path.join(__dirname, '../data');
const FICHIERS_COMPTA = path.join(DATA_ROOT, 'compta');
const SAUVEGARDES = path.join(DATA_ROOT, 'compta-sauvegardes');
const uploadSauvegarde = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024, files: 1 } });
function recevoirSauvegarde(req, res, next) {
  uploadSauvegarde.single('sauvegarde')(req, res, err => {
    if (!err) return next();
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Sauvegarde trop lourde : 300 Mo maximum.' : 'Envoi du fichier impossible.' });
  });
}

router.get('/sauvegarde.zip', isFinance, recentAuth, async (req, res) => {
  try {
    const s = await T.exporter(db, { fileDir: FICHIERS_COMPTA, auteur: auteur(req) });
    audit(req, 'export', `Sauvegarde complète de la comptabilité (${s.compte.compta_ecritures || 0} écritures, ${s.justificatifs} justificatifs)`);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="gertrude_comptabilite_sauvegarde_${C.today()}.zip"`);
    res.send(s.zip);
  } catch (err) {
    console.error('❌ Sauvegarde:', err);
    errorLog.record('internal', `Sauvegarde de la comptabilité — ${err.message}`, req.originalUrl);
    if (!res.headersSent) res.status(500).send('Action impossible. Le détail figure dans le journal des erreurs.');
  }
});

// Deux temps : « analyser » dit ce que l'import ferait, « importer » remplace la comptabilité de ce site
router.post('/sauvegarde/importer', isAdmin, recentAuth, recevoirSauvegarde, async (req, res) => {
  try {
    if (!req.file) throw new Error('Choisissez le fichier de sauvegarde (.zip).');
    if (req.body.mode === 'analyser') {
      const a = await T.analyser(db, req.file.buffer);
      return res.json({ ok: true, analyse: {
        creeLe: a.data.cree_le, auteur: a.data.auteur, arret: a.data.arret, compte: a.compte, fichiers: a.fichiers, vide: a.vide, existant: a.existant,
        editions: (a.data.editions || []).filter(e => a.editions.has(e.id)).map(e => e.annee),
      } });
    }
    const remplacer = req.body.remplacer === 'true' && req.body.confirmation === 'REMPLACER';
    const r = await T.importer(db, req.file.buffer, { fileDir: FICHIERS_COMPTA, auteur: auteur(req), remplacer, dossierSecurite: SAUVEGARDES });
    audit(req, 'compta_import', `Comptabilité importée d'une sauvegarde : ${r.inseres.compta_ecritures || 0} écritures, ${r.justificatifs} justificatifs${r.securite ? `, copie de sécurité ${r.securite}` : ''}`);
    res.json({ ok: true, rapport: r });
  } catch (err) { fail(res, err, 'Import de la comptabilité'); }
});

router.post('/reprendre/ignores/reset', isFinance, async (req, res) => {
  try {
    await db.query(`DELETE FROM compta_parametres WHERE cle = 'reprise_ignores'`);
    audit(req, 'compta_reprise', 'Pièces des autres modules de nouveau proposées à la reprise');
    res.json({ ok: true });
  } catch (err) { fail(res, err, 'Reprise des modules'); }
});

module.exports = router;
