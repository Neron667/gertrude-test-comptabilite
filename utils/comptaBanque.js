// Extraits bancaires : lecture des fichiers CSV, import sans doublon et rapprochement avec le journal.
// Format ING Business'Bank reconnu tel quel ; les autres banques (VDK…) par les noms de colonnes usuels,
// en français ou en néerlandais. Chaque ligne garde une empreinte : réimporter un extrait ne crée rien deux fois.
const crypto = require('crypto');
const C = require('./compta');

// ── Lecture CSV ──

function splitCsvLine(line, sep) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { cells.push(cur); cur = ''; } else cur += ch;
  }
  cells.push(cur);
  return cells.map(c => c.trim());
}

function parseCsv(text) {
  const clean = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n').filter(l => l.trim());
  if (!lines.length) return { header: [], rows: [] };
  const sep = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ';' : ',';
  const header = splitCsvLine(lines[0], sep);
  return { header, rows: lines.slice(1).map(l => splitCsvLine(l, sep)) };
}

// « 1.234,56 », « -52,80 », « 1234.56 »
function parseMontant(raw) {
  let v = String(raw || '').replace(/[\s €]/g, '');
  if (!v) return null;
  if (/,\d{1,2}$/.test(v)) v = v.replace(/\./g, '').replace(',', '.');
  else v = v.replace(/,/g, '');
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

// « 29/06/2026 », « 29-06-2026 », « 2026-06-29 »
function parseDate(raw) {
  const v = String(raw || '').trim();
  let m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return C.isRealDate(iso) ? iso : null;
  }
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return C.isRealDate(`${m[1]}-${m[2]}-${m[3]}`) ? `${m[1]}-${m[2]}-${m[3]}` : null;
  return null;
}

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const findCol = (header, patterns) => header.findIndex(h => patterns.some(p => p.test(norm(h))));

// Libellé ING : « Virement … De: NOM - IBAN … Communication: TEXTE Info personnelle: … »
function ingContrepartie(libelle) {
  const m = libelle.match(/(?:De|Vers|En faveur de)\s*:\s*(.+?)\s+-\s+([A-Z]{2}\d{2}[A-Z0-9]{8,30})/);
  if (m) return { nom: m[1].trim(), iban: m[2] };
  return { nom: null, iban: null };
}
function ingCommunication(libelle) {
  const m = libelle.match(/Communication\s*:\s*(.+?)(?:\s+Info personnelle\s*:|$)/);
  return m ? m[1].trim() : null;
}

function readExtrait(text) {
  const { header, rows } = parseCsv(text);
  if (!header.length) throw new Error('Fichier vide ou illisible.');
  const h = header.map(norm);

  // ING Business'Bank / Home'Bank
  if (h.includes('numero de compte') && h.includes('libelles') && h.includes('date comptable')) {
    const col = name => h.indexOf(name);
    return {
      format: 'ing',
      lignes: rows.filter(r => r.length >= 7).map(r => {
        const libelle = r[col('libelles')] || '';
        const cp = ingContrepartie(libelle);
        return {
          date_operation: parseDate(r[col('date comptable')]),
          date_valeur: parseDate(r[col('date valeur')]),
          montant: parseMontant(r[col('montant')]),
          contrepartie_nom: cp.nom,
          contrepartie_iban: r[col('compte contrepartie')] || cp.iban,
          communication: ingCommunication(libelle) || r[col('message')] || null,
          libelle: libelle.slice(0, 2000),
          reference_banque: r[col('numero de mouvement')] || null,
        };
      }),
    };
  }

  // Format générique (VDK, BNP, Belfius, KBC…) : colonnes repérées par leur nom
  const iDate = findCol(header, [/^date( d.?execution| comptable| operation)?$/, /boekingsdatum/, /^datum/, /^date/]);
  const iValeur = findCol(header, [/valeur/, /valuta/]);
  const iMontant = findCol(header, [/^montant/, /^bedrag/, /^amount/]);
  const iDebit = findCol(header, [/^debit/]);
  const iCredit = findCol(header, [/^credit/]);
  const iNom = findCol(header, [/nom (de la )?contrepartie/, /tegenpartij|naam/, /^contrepartie$/, /beneficiaire|donneur/]);
  const iIban = findCol(header, [/(iban|compte|rekening).*(contrepartie|tegenpartij)/, /^iban/, /contrepartie/]);
  const iComm = findCol(header, [/communication|mededeling|message|omschrijving|libelle|description/]);
  const iRef = findCol(header, [/reference|referentie|numero|volgnummer/]);
  if (iDate < 0 || (iMontant < 0 && iDebit < 0 && iCredit < 0)) {
    throw new Error('Colonnes de date ou de montant introuvables. Exporter l\'extrait en CSV depuis la banque, avec la ligne d\'en-tête.');
  }
  return {
    format: 'generique',
    lignes: rows.map(r => {
      let montant = iMontant >= 0 ? parseMontant(r[iMontant]) : null;
      if (montant === null && (iDebit >= 0 || iCredit >= 0)) {
        const credit = parseMontant(r[iCredit]) || 0;
        const debit = parseMontant(r[iDebit]) || 0;
        montant = Math.round((credit - Math.abs(debit)) * 100) / 100;
      }
      return {
        date_operation: parseDate(r[iDate]),
        date_valeur: iValeur >= 0 ? parseDate(r[iValeur]) : null,
        montant,
        contrepartie_nom: iNom >= 0 ? r[iNom] || null : null,
        contrepartie_iban: iIban >= 0 && iIban !== iNom ? r[iIban] || null : null,
        communication: iComm >= 0 ? r[iComm] || null : null,
        libelle: r.join(' | ').slice(0, 2000),
        reference_banque: iRef >= 0 ? r[iRef] || null : null,
      };
    }),
  };
}

const empreinte = l => crypto.createHash('sha256')
  .update([l.date_operation, l.date_valeur || '', Number(l.montant).toFixed(2), norm(l.libelle)].join('|')).digest('hex');

// Import : nouvelles lignes seulement. Les avis de frais à zéro sont classés d'office.
async function importer(db, { compteId, fichierNom, texte, auteur }) {
  const { format, lignes } = readExtrait(texte);
  const valides = lignes.filter(l => l.date_operation && l.montant !== null);
  if (!valides.length) throw new Error('Aucun mouvement lisible dans ce fichier.');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const imp = (await client.query(
      `INSERT INTO compta_banque_imports (compte_id, fichier_nom, format, nb_lignes, importe_par_nom) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [compteId, fichierNom, format, valides.length, auteur]
    )).rows[0].id;
    let nouvelles = 0;
    const vus = new Map();
    for (const l of valides) {
      // Deux mouvements identiques le même jour restent deux lignes distinctes
      let fp = empreinte(l);
      const n = (vus.get(fp) || 0) + 1;
      vus.set(fp, n);
      if (n > 1) fp = crypto.createHash('sha256').update(`${fp}#${n}`).digest('hex');
      const zero = Number(l.montant) === 0;
      const { rowCount } = await client.query(
        `INSERT INTO compta_banque_lignes (compte_id, import_id, date_operation, date_valeur, montant, contrepartie_nom, contrepartie_iban,
                                           communication, libelle, reference_banque, empreinte, statut, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (compte_id, empreinte) DO NOTHING`,
        [compteId, imp, l.date_operation, l.date_valeur, l.montant.toFixed(2), l.contrepartie_nom, l.contrepartie_iban,
          l.communication, l.libelle, l.reference_banque, fp, zero ? 'ignore' : 'a_traiter', zero ? 'Mouvement à zéro (avis de frais).' : null]
      );
      nouvelles += rowCount;
    }
    await client.query('UPDATE compta_banque_imports SET nb_nouvelles = $2 WHERE id = $1', [imp, nouvelles]);
    await client.query('COMMIT');
    return { format, lignes: valides.length, nouvelles, doublons: valides.length - nouvelles };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ── Rapprochement ──

const tokens = s => new Set(norm(s).replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(w => w.length > 2 && !['sprl', 'srl', 'asbl', 'vof', 'mme', 'mlle', 'les', 'des', 'pour', 'avec'].includes(w)));
function ressemblance(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let common = 0;
  for (const w of ta) if (tb.has(w)) common++;
  return common / Math.min(ta.size, tb.size);
}

const daysBetween = (a, b) => Math.abs((new Date(a) - new Date(b)) / 86400000);

// Écritures candidates pour une ligne : même montant, sens compatible, pas encore rapprochées.
// Score : date proche, nom ou communication ressemblant au tiers ou au libellé, même compte.
async function suggestions(db, ligne, { limite = 6 } = {}) {
  const montant = Math.abs(Number(ligne.montant));
  const entrant = Number(ligne.montant) > 0;
  const { rows } = await db.query(
    `SELECT e.id, e.sens, e.montant::float AS montant, e.libelle, e.tiers, e.compte_id, e.compte_dest_id, e.numero, x.code AS exercice_code,
            to_char(e.date_piece, 'YYYY-MM-DD') AS date_piece, to_char(e.date_reglement, 'YYYY-MM-DD') AS date_reglement,
            p.libelle AS poste, c.nom AS compte_nom
       FROM compta_ecritures e
       JOIN compta_exercices x ON x.id = e.exercice_id
       LEFT JOIN compta_postes p ON p.id = e.poste_id
       LEFT JOIN compta_comptes c ON c.id = e.compte_id
      WHERE NOT e.annulee AND e.montant = $1
        AND NOT EXISTS (SELECT 1 FROM compta_rapprochements r WHERE r.ecriture_id = e.id)
        AND (
          ($2 AND e.sens = 'recette') OR (NOT $2 AND e.sens = 'depense')
          OR (e.sens = 'virement' AND (($2 AND e.compte_dest_id = $3) OR (NOT $2 AND e.compte_id = $3)))
        )
        AND COALESCE(e.date_reglement, e.date_piece) BETWEEN ($4::date - 120) AND ($4::date + 120)`,
    [montant.toFixed(2), entrant, ligne.compte_id, ligne.date_operation]
  );
  const texte = `${ligne.contrepartie_nom || ''} ${ligne.communication || ''}`;
  return rows.map(e => {
    const date = e.date_reglement || e.date_piece;
    const jours = daysBetween(date, ligne.date_operation);
    let score = Math.max(0, 40 - jours) / 40 * 40;
    // Le nom de la contrepartie face au tiers de l'écriture compte d'abord ; la communication ensuite.
    const sim = Math.max(ressemblance(ligne.contrepartie_nom, e.tiers), ressemblance(texte, `${e.tiers || ''} ${e.libelle}`));
    score += sim * 40;
    if (e.compte_id === ligne.compte_id || (e.sens === 'virement' && e.compte_dest_id === ligne.compte_id)) score += 15;
    if (!e.date_reglement) score += 5;
    return { ...e, piece: C.pieceLabel(e.exercice_code, e.numero), jours: Math.round(jours), sim, score: Math.round(score) };
  }).sort((a, b) => b.score - a.score).slice(0, limite);
}

// Associe une ligne à une ou plusieurs écritures dont la somme signée vaut le montant de la ligne.
// Une recette ou une dépense sans compte, ou sur un autre compte, est rattachée au compte de la ligne
// et datée du mouvement si elle n'était pas réglée.
async function rapprocher(db, { ligneId, ecritureIds, auteur, exercices }) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const ligne = (await client.query('SELECT *, to_char(date_operation, \'YYYY-MM-DD\') AS date_iso FROM compta_banque_lignes WHERE id = $1 FOR UPDATE', [ligneId])).rows[0];
    if (!ligne) throw new Error('Ligne bancaire introuvable.');
    if (ligne.statut === 'rapproche') throw new Error('Cette ligne est déjà rapprochée.');
    const ids = [...new Set((ecritureIds || []).map(Number).filter(Boolean))];
    if (!ids.length) throw new Error('Choisir au moins une écriture.');
    const { rows } = await client.query(
      `SELECT e.*, x.statut AS exercice_statut, to_char(e.date_reglement, 'YYYY-MM-DD') AS reglement_iso
         FROM compta_ecritures e JOIN compta_exercices x ON x.id = e.exercice_id
        WHERE e.id = ANY($1) FOR UPDATE OF e`,
      [ids]
    );
    if (rows.length !== ids.length) throw new Error('Écriture introuvable.');
    let somme = 0;
    for (const e of rows) {
      if (e.annulee) throw new Error('Une écriture annulée ne se rapproche pas.');
      const m = Number(e.montant);
      if (e.sens === 'recette') somme += m;
      else if (e.sens === 'depense') somme -= m;
      else if (e.compte_dest_id === ligne.compte_id) somme += m;
      else if (e.compte_id === ligne.compte_id) somme -= m;
      else throw new Error('Ce virement ne passe pas par le compte de la ligne.');
    }
    if (Math.round(somme * 100) !== Math.round(Number(ligne.montant) * 100)) {
      throw new Error(`Les écritures choisies font ${C.euro(somme)}, la ligne ${C.euro(ligne.montant)}.`);
    }
    const deja = await client.query('SELECT ecriture_id FROM compta_rapprochements WHERE ecriture_id = ANY($1)', [ids]);
    if (deja.rows.length) throw new Error('Une des écritures est déjà rapprochée d\'une autre ligne.');
    for (const e of rows) {
      if (e.sens === 'virement') continue;
      const changeCompte = e.compte_id !== ligne.compte_id;
      const changeDate = !e.reglement_iso;
      if (changeCompte || changeDate) {
        if (e.exercice_statut === 'cloture') throw new Error('Une des écritures est dans un exercice clôturé : la régulariser dans l\'exercice ouvert.');
        if (changeDate) C.checkDateWritable(exercices, ligne.date_iso, 'Date du mouvement');
        if (e.reglement_iso) C.checkDateWritable(exercices, e.reglement_iso, 'Règlement d\'origine');
        const avant = C.snapshot(e);
        const apres = (await client.query(
          `UPDATE compta_ecritures SET compte_id = $2, date_reglement = COALESCE(date_reglement, $3), version = version + 1, modifie_par_nom = $4, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [e.id, ligne.compte_id, ligne.date_iso, auteur]
        )).rows[0];
        await client.query('INSERT INTO compta_historique (ecriture_id, action, auteur_nom, avant, apres) VALUES ($1, $2, $3, $4, $5)',
          [e.id, 'rapprochement', auteur, JSON.stringify(avant), JSON.stringify(C.snapshot(apres))]);
      }
      await client.query('INSERT INTO compta_rapprochements (ligne_id, ecriture_id) VALUES ($1, $2)', [ligne.id, e.id]);
    }
    for (const e of rows.filter(x => x.sens === 'virement')) {
      await client.query('INSERT INTO compta_rapprochements (ligne_id, ecriture_id) VALUES ($1, $2)', [ligne.id, e.id]);
    }
    await client.query(`UPDATE compta_banque_lignes SET statut = 'rapproche', traite_par_nom = $2 WHERE id = $1`, [ligne.id, auteur]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function defaire(db, ligneId, auteur) {
  const { rowCount } = await db.query(`UPDATE compta_banque_lignes SET statut = 'a_traiter', note = NULL, traite_par_nom = $2 WHERE id = $1`, [ligneId, auteur]);
  await db.query('DELETE FROM compta_rapprochements WHERE ligne_id = $1', [ligneId]);
  return rowCount;
}

// Rapprochement automatique : une seule écriture candidate sûre, de même montant : soit à 10 jours au
// plus avec un nom qui ressemble, soit une pièce encore à régler (créance, facture) au nom identique.
// Chaque écriture ne sert qu'une fois.
async function rapprochementAuto(db, { compteId, auteur, exercices }) {
  let faits = 0;
  // Plusieurs passes : une ligne ambiguë peut se résoudre quand une autre a pris sa candidate
  for (let passe = 0; passe < 3; passe++) {
    const { rows } = await db.query(
      `SELECT l.*, to_char(l.date_operation, 'YYYY-MM-DD') AS date_iso FROM compta_banque_lignes l WHERE l.compte_id = $1 AND l.statut = 'a_traiter' ORDER BY l.date_operation, l.id`,
      [compteId]
    );
    const avant = faits;
    for (const ligne of rows) {
      const s = await suggestions(db, { ...ligne, date_operation: ligne.date_iso });
      const memeCompte = e => e.compte_id === ligne.compte_id || e.compte_dest_id === ligne.compte_id;
      const sures = s.filter(e => (e.jours <= 10 && e.score >= 60) || (!e.date_reglement && e.sim >= 0.99) || (e.jours === 0 && memeCompte(e)));
      // Choix : une seule candidate sûre ; sinon la seule du même jour ; sinon une meilleure qui se détache nettement
      const memeJour = sures.filter(e => e.jours === 0);
      let choix = null;
      if (sures.length === 1) choix = sures[0];
      else if (memeJour.length === 1 && (memeJour[0].sim >= 0.5 || sures.every(e => e === memeJour[0] || e.sim <= memeJour[0].sim))) choix = memeJour[0];
      else if (sures.length > 1 && sures[0].score - sures[1].score >= 15) choix = sures[0];
      if (!choix) continue;
      try {
        await rapprocher(db, { ligneId: ligne.id, ecritureIds: [choix.id], auteur, exercices });
        faits++;
      } catch { /* laissée à traiter à la main */ }
    }
    if (faits === avant) break;
  }
  return faits;
}

// État du compte : lignes par statut et comparaison avec le solde comptable.
async function etat(db, compteId) {
  const { rows } = await db.query(
    `SELECT COUNT(*) FILTER (WHERE statut = 'a_traiter')::int AS a_traiter,
            COUNT(*) FILTER (WHERE statut = 'rapproche')::int AS rapproche,
            COUNT(*) FILTER (WHERE statut = 'ignore')::int AS ignore,
            to_char(MIN(date_operation), 'YYYY-MM-DD') AS premiere, to_char(MAX(date_operation), 'YYYY-MM-DD') AS derniere,
            COALESCE(SUM(montant), 0)::float AS total
       FROM compta_banque_lignes WHERE compte_id = $1`,
    [compteId]
  );
  return rows[0];
}

module.exports = { parseCsv, parseMontant, parseDate, readExtrait, importer, suggestions, rapprocher, defaire, rapprochementAuto, etat, ressemblance };
