const scanFeed = require('./scanFeed');
const editions = require('./editions');
const { PAYANT, NET } = require('./ventes');
const { local } = require('./heureLocale');

// Heure de scan en heure de Bruxelles, découpée en quarts d'heure
const ARRIVEE = local('utilise_date');
const QUART = `date_trunc('hour', ${ARRIVEE}) + INTERVAL '15 min' * FLOOR(EXTRACT(MINUTE FROM ${ARRIVEE}) / 15)`;

// Billets valides de l'édition courante : base de tous les comptages du Jour J
const editionScope = () => `be.rembourse_at IS NULL AND be.billet_id IN (SELECT id FROM billets WHERE edition_id = ${Number(editions.current().id) || 0})`;

async function counts(db) {
    const { rows } = await db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE utilise = true)::int AS scanned
         FROM billets_emis be WHERE ${editionScope()}`
    );
    const { total, scanned } = rows[0];
    return { total, scanned, remaining: total - scanned };
}

async function live(db) {
    const [base, byTypeResult, slotsResult] = await Promise.all([
        counts(db),
        db.query(
            `SELECT b.nom,
                    COUNT(be.id)::int AS total,
                    COUNT(be.id) FILTER (WHERE be.utilise = true)::int AS scanned
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             WHERE ${editionScope()}
             GROUP BY b.nom
             ORDER BY total DESC`
        ),
        db.query(
            `SELECT TO_CHAR(slot_ts, 'HH24:MI') AS slot, total FROM (
                SELECT ${QUART} AS slot_ts,
                       COUNT(*)::int AS total
                FROM billets_emis be
                WHERE ${editionScope()} AND utilise = true AND utilise_date >= LOCALTIMESTAMP - INTERVAL '12 hours'
                GROUP BY slot_ts
                ORDER BY slot_ts ASC
            ) sub`
        )
    ]);

    return {
        ...base,
        byType: byTypeResult.rows,
        slots: slotsResult.rows.map(r => ({ slot: r.slot, total: parseInt(r.total, 10) })),
        recent: scanFeed.list(30),
        doubles: scanFeed.countDoubles()
    };
}

// Statistiques détaillées de l'événement (affichage + base des exports CSV).
// Toutes les heures d'arrivée viennent de billets_emis.utilise_date (posé au scan).
async function report(db) {
    const [kpiResult, arrivalsResult, peakResult, byTypeResult] = await Promise.all([
        db.query(
            `SELECT COUNT(*)::int AS emis,
                    COUNT(*) FILTER (WHERE utilise)::int AS entres,
                    COUNT(*) FILTER (WHERE ${PAYANT})::int AS payants,
                    COUNT(*) FILTER (WHERE user_id IS NOT NULL)::int AS comptes,
                    COUNT(*) FILTER (WHERE user_id IS NULL)::int AS guests
             FROM billets_emis be WHERE ${editionScope()}`
        ),
        db.query(
            `SELECT MIN(utilise_date) AS premiere,
                    MAX(utilise_date) AS derniere,
                    PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY utilise_date) AS mediane
             FROM billets_emis be WHERE ${editionScope()} AND utilise = true`
        ),
        db.query(
            `SELECT TO_CHAR(slot_ts, 'HH24:MI') AS slot, total FROM (
                SELECT ${QUART} AS slot_ts,
                       COUNT(*)::int AS total
                FROM billets_emis be
                WHERE ${editionScope()} AND utilise = true
                GROUP BY slot_ts
            ) sub ORDER BY total DESC, slot_ts ASC LIMIT 1`
        ),
        db.query(
            `SELECT b.nom, b.type,
                    COUNT(be.id)::int AS emis,
                    COUNT(be.id) FILTER (WHERE be.utilise)::int AS entres,
                    ROUND(COALESCE(SUM(${NET}) FILTER (WHERE ${PAYANT}), 0)::numeric, 2)::float AS revenu
             FROM billets_emis be
             JOIN billets b ON b.id = be.billet_id
             WHERE ${editionScope()}
             GROUP BY b.nom, b.type
             ORDER BY emis DESC`
        )
    ]);

    const k = kpiResult.rows[0];
    const a = arrivalsResult.rows[0];
    const byType = byTypeResult.rows.map(r => ({
        nom: r.nom,
        type: r.type,
        emis: r.emis,
        entres: r.entres,
        taux: r.emis > 0 ? Math.round(r.entres / r.emis * 100) : 0,
        revenu: r.revenu
    }));
    const revenuTotal = Math.round(byType.reduce((s, t) => s + t.revenu, 0) * 100) / 100;

    return {
        emis: k.emis,
        entres: k.entres,
        restants: k.emis - k.entres,
        tauxPresence: k.emis > 0 ? Math.round(k.entres / k.emis * 100) : 0,
        payants: k.payants,
        comptes: k.comptes,
        guests: k.guests,
        doubles: scanFeed.countDoubles(),
        premiereArrivee: a.premiere,
        derniereArrivee: a.derniere,
        medianeArrivee: a.mediane,
        pic: peakResult.rows[0] ? { slot: peakResult.rows[0].slot, total: peakResult.rows[0].total } : null,
        revenuTotal,
        byType
    };
}

module.exports = { counts, live, report };
