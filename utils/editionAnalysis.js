// Analyse d'une édition : transforme les billets en indicateurs de comportement.
const TZ = 'Europe/Brussels';
const DAY_MS = 86400000;
const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const LEAD_BUCKETS = [
  { label: 'Plus de 60 jours avant', min: 61, max: Infinity },
  { label: '31 à 60 jours avant', min: 31, max: 60 },
  { label: '15 à 30 jours avant', min: 15, max: 30 },
  { label: '8 à 14 jours avant', min: 8, max: 14 },
  { label: '2 à 7 jours avant', min: 2, max: 7 },
  { label: 'La veille', min: 1, max: 1 },
  { label: 'Le jour même ou après', min: -Infinity, max: 0 },
];
const CAMPAIGN_WINDOW_MS = 3 * DAY_MS;

// Les colonnes sans fuseau suivent le fuseau de la base, peut-être différent de celui de Bruxelles.
const toLocal = column => `to_char((${column} AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI:SS')`;
const tzToLocal = column => `to_char(${column} AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI:SS')`;

const toMs = value => (value ? Date.parse(`${value}Z`) : null);
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);
const round = (value, digits = 2) => (value === null ? null : Number(value.toFixed(digits)));
const ratio = (part, total) => (total > 0 ? part / total : null);

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function describe(values) {
  const sorted = values.filter(v => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return { n: 0, mean: null, median: null, q1: null, q3: null, min: null, max: null };
  return {
    n: sorted.length,
    mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
    median: quantile(sorted, 0.5),
    q1: quantile(sorted, 0.25),
    q3: quantile(sorted, 0.75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

// Minutes depuis minuit le jour de l'événement : une arrivée à 00:30 reste après celle de 23:30.
function clockLabel(minutes) {
  if (minutes === null) return '';
  const rounded = Math.round(minutes);
  const days = Math.floor(rounded / 1440);
  const inDay = rounded - days * 1440;
  const text = `${String(Math.floor(inDay / 60)).padStart(2, '0')}:${String(inDay % 60).padStart(2, '0')}`;
  return days > 0 ? `${text} (+${days} j)` : text;
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

async function loadTickets(db, editionId) {
  const { rows } = await db.query(
    `SELECT be.id, b.id AS billet_id, b.nom AS type_nom, b.type AS categorie, b.prix::float AS prix_catalogue,
            be.price_paid::float AS price_paid, be.stripe_session_id, be.promo_code, be.user_id, be.generated_by,
            be.sponsor_id, be.artiste_id, be.utilise, be.email_envoye, be.rembourse_montant::float AS rembourse_montant,
            be.stripe_refund_id, s.name AS sponsor_nom, a.nom AS artiste_nom,
            COALESCE(NULLIF(be.beneficiaire, ''), NULLIF(u.full_name, ''), u.username) AS nom,
            LOWER(COALESCE(NULLIF(be.email, ''), u.email)) AS email, u.phone AS telephone,
            ${toLocal('be.created_at')} AS achat, ${toLocal('be.utilise_date')} AS entree, ${tzToLocal('be.rembourse_at')} AS rembourse
       FROM billets_emis be
       JOIN billets b ON b.id = be.billet_id
       LEFT JOIN users u ON u.id = be.user_id
       LEFT JOIN sponsors s ON s.id = be.sponsor_id
       LEFT JOIN artistes a ON a.id = be.artiste_id
      WHERE b.edition_id = $1
      ORDER BY be.created_at ASC, be.id ASC`,
    [editionId]
  );
  return rows;
}

function mostFrequentDay(values) {
  const counts = groupBy(values, value => value.slice(0, 10));
  return [...counts.entries()].sort((a, b) => b[1].length - a[1].length)[0]?.[0] || null;
}

function enrich(rows, edition) {
  const eventDay = edition.date_event_iso
    || mostFrequentDay(rows.map(r => r.entree).filter(Boolean))
    || (rows.length ? rows[rows.length - 1].achat.slice(0, 10) : null);
  const eventStart = eventDay ? Date.parse(`${eventDay}T00:00:00Z`) : null;
  // Le lendemain midi couvre une soirée qui finit tard ; le reste relève des essais du scanner.
  const eventEnd = eventStart === null ? null : eventStart + DAY_MS * 1.5;

  const buyerIds = new Map();
  const orderIds = new Map();
  const tickets = rows.map(row => {
    const achatMs = toMs(row.achat);
    const entreeMs = toMs(row.entree);
    const inWindow = entreeMs !== null && eventStart !== null && entreeMs >= eventStart && entreeMs <= eventEnd;
    const session = row.stripe_session_id;
    const paid = session ? (row.price_paid ?? row.prix_catalogue) : 0;
    const canal = !session ? 'Invitation' : paid > 0 ? 'Payant' : 'Promo 100 %';
    const orderKey = session || `t${row.id}`;
    const buyerKey = row.email || (row.user_id ? `u${row.user_id}` : null);
    if (!orderIds.has(orderKey)) orderIds.set(orderKey, `C${String(orderIds.size + 1).padStart(4, '0')}`);
    if (buyerKey && !buyerIds.has(buyerKey)) buyerIds.set(buyerKey, `A${String(buyerIds.size + 1).padStart(4, '0')}`);
    const leadDays = eventStart === null ? null : Math.round((Date.parse(`${row.achat.slice(0, 10)}T00:00:00Z`) - eventStart) / -DAY_MS);
    return {
      ...row,
      achatMs,
      entreeMs,
      canal,
      paid,
      remise: session ? Math.max(row.prix_catalogue - paid, 0) : 0,
      refunded: Boolean(row.rembourse),
      sold: Boolean(session) && !row.rembourse,
      orderKey,
      orderId: orderIds.get(orderKey),
      buyerKey,
      buyerId: buyerKey ? buyerIds.get(buyerKey) : '',
      leadDays,
      arrivalMinutes: inWindow ? (entreeMs - eventStart) / 60000 : null,
      scanOutside: Boolean(row.utilise) && entreeMs !== null && !inWindow,
    };
  });
  return { tickets, eventDay, eventStart };
}

const presenceOf = list => ratio(list.filter(t => t.utilise).length, list.length);

function arrivalRow(label, list) {
  const stats = describe(list.map(t => t.arrivalMinutes));
  return {
    groupe: label,
    arrivees: stats.n,
    moyenne: clockLabel(stats.mean),
    mediane: clockLabel(stats.median),
    q1: clockLabel(stats.q1),
    q3: clockLabel(stats.q3),
    premiere: clockLabel(stats.min),
    derniere: clockLabel(stats.max),
  };
}

function bucketOf(leadDays) {
  return LEAD_BUCKETS.find(bucket => leadDays >= bucket.min && leadDays <= bucket.max);
}

function buildSales(sold, eventStart, campaigns) {
  if (!sold.length) return [];
  const byDay = groupBy(sold, t => t.achat.slice(0, 10));
  const first = Date.parse(`${sold[0].achat.slice(0, 10)}T00:00:00Z`);
  const last = Date.parse(`${sold[sold.length - 1].achat.slice(0, 10)}T00:00:00Z`);
  const rows = [];
  let cumul = 0;
  for (let ms = first; ms <= last; ms += DAY_MS) {
    const day = dayOf(ms);
    const list = byDay.get(day) || [];
    cumul += list.length;
    rows.push({
      date: day,
      avantEvenement: eventStart === null ? null : Math.round((eventStart - ms) / DAY_MS),
      jour: WEEKDAYS[(new Date(ms).getUTCDay() + 6) % 7],
      vendus: list.length,
      recette: round(list.reduce((sum, t) => sum + t.paid, 0)),
      cumul,
      partCumul: ratio(cumul, sold.length),
      campagne: campaigns.filter(c => c.envoi.slice(0, 10) === day).map(c => c.sujet).join(' ; '),
    });
  }
  return rows;
}

function buildOrders(sold) {
  const orders = [...groupBy(sold, t => t.orderKey).values()];
  const sizes = groupBy(orders, order => Math.min(order.length, 6));
  const spreads = list => {
    const times = list.map(t => t.arrivalMinutes).filter(v => v !== null);
    return times.length >= 2 ? Math.max(...times) - Math.min(...times) : null;
  };
  const table = [...sizes.entries()].sort((a, b) => a[0] - b[0]).map(([size, list]) => {
    const flat = list.flat();
    return {
      taille: size >= 6 ? '6 billets et plus' : `${size} billet${size > 1 ? 's' : ''}`,
      commandes: list.length,
      partCommandes: ratio(list.length, orders.length),
      billets: flat.length,
      panierMoyen: round(flat.reduce((sum, t) => sum + t.paid, 0) / list.length),
      presence: presenceOf(flat),
      ecartMedianMinutes: round(describe(list.map(spreads)).median, 0),
    };
  });
  return {
    orders,
    table,
    sizeStats: describe(orders.map(order => order.length)),
    basketStats: describe(orders.map(order => order.reduce((sum, t) => sum + t.paid, 0))),
    spreadStats: describe(orders.map(spreads)),
  };
}

function buildArrivalSlots(arrivals, lineup) {
  if (!arrivals.length) return [];
  const slotOf = minutes => Math.floor(minutes / 15) * 15;
  const counts = groupBy(arrivals, t => slotOf(t.arrivalMinutes));
  const keys = [...counts.keys()];
  const rows = [];
  let cumul = 0;
  for (let slot = Math.min(...keys); slot <= Math.max(...keys); slot += 15) {
    const total = (counts.get(slot) || []).length;
    cumul += total;
    rows.push({
      creneau: clockLabel(slot),
      entrees: total,
      part: ratio(total, arrivals.length),
      cumul,
      partCumul: ratio(cumul, arrivals.length),
      scene: lineup.filter(a => a.minutes !== null && slotOf(a.minutes) === slot).map(a => a.nom).join(', '),
    });
  }
  return rows;
}

// Une heure de passage avant 8 h appartient à la nuit qui suit le festival.
function buildLineup(artistes, arrivals) {
  return artistes.map(artiste => {
    let minutes = null;
    if (artiste.heure) {
      const [h, m] = artiste.heure.split(':').map(Number);
      minutes = h * 60 + m + (h < 8 ? 1440 : 0);
    }
    const between = (from, to) => arrivals.filter(t => t.arrivalMinutes >= from && t.arrivalMinutes < to).length;
    return {
      nom: artiste.nom,
      minutes,
      heure: clockLabel(minutes),
      avant: minutes === null ? null : between(minutes - 30, minutes),
      apres: minutes === null ? null : between(minutes, minutes + 30),
      dejaEntres: minutes === null ? null : arrivals.filter(t => t.arrivalMinutes < minutes).length,
    };
  }).sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
}

function buildPromos(valid, promoRows) {
  const used = groupBy(valid.filter(t => t.promo_code), t => t.promo_code.toUpperCase());
  const definitions = new Map(promoRows.map(p => [p.code.toUpperCase(), p]));
  const codes = new Set([...used.keys(), ...definitions.keys()]);
  return [...codes].map(code => {
    const list = used.get(code) || [];
    const definition = definitions.get(code);
    return {
      code,
      reduction: definition ? `${definition.discount_value} ${definition.discount_type === 'percent' ? '%' : '€'}` : '',
      limite: definition ? definition.max_uses : null,
      billets: list.length,
      commandes: groupBy(list, t => t.orderKey).size,
      recette: round(list.reduce((sum, t) => sum + t.paid, 0)),
      remise: round(list.reduce((sum, t) => sum + t.remise, 0)),
      presence: presenceOf(list),
    };
  }).sort((a, b) => b.billets - a.billets);
}

function buildInvitations(tickets) {
  const invited = tickets.filter(t => t.canal === 'Invitation' && !t.refunded);
  const sourceOf = t => (t.sponsor_nom ? `Sponsor : ${t.sponsor_nom}` : t.artiste_nom ? `Artiste : ${t.artiste_nom}` : `${t.type_nom}`);
  return [...groupBy(invited, sourceOf).entries()].map(([source, list]) => ({
    source,
    emis: list.length,
    entres: list.filter(t => t.utilise).length,
    presence: presenceOf(list),
    arriveeMediane: clockLabel(describe(list.map(t => t.arrivalMinutes)).median),
  })).sort((a, b) => b.emis - a.emis);
}

function buildCampaigns(campaigns, sold) {
  const countBetween = (from, to) => sold.filter(t => t.achatMs >= from && t.achatMs < to).length;
  return campaigns.map(campaign => {
    const at = toMs(campaign.envoi);
    return {
      date: campaign.envoi.slice(0, 16).replace('T', ' '),
      sujet: campaign.sujet,
      segment: campaign.segment,
      envoyes: campaign.envoyes,
      echecs: campaign.echecs,
      avant: countBetween(at - CAMPAIGN_WINDOW_MS, at),
      apres: countBetween(at, at + CAMPAIGN_WINDOW_MS),
    };
  });
}

// Indicateurs d'une édition, assez légers pour être recalculés sur toutes les éditions à comparer.
async function coreOf(db, edition) {
  const rows = await loadTickets(db, edition.id);
  const { tickets, eventDay, eventStart } = enrich(rows, edition);
  const valid = tickets.filter(t => !t.refunded);
  const sold = tickets.filter(t => t.sold);
  const arrivals = valid.filter(t => t.arrivalMinutes !== null);
  const orders = groupBy(sold, t => t.orderKey);
  return {
    tickets, valid, sold, arrivals, eventDay, eventStart,
    kpi: {
      emis: valid.length,
      vendus: sold.length,
      invitations: valid.filter(t => t.canal === 'Invitation').length,
      rembourses: tickets.filter(t => t.refunded).length,
      recette: round(sold.reduce((sum, t) => sum + t.paid, 0)),
      commandes: orders.size,
      entres: valid.filter(t => t.utilise).length,
      presence: presenceOf(valid),
      delaiMedian: describe(sold.map(t => t.leadDays)).median,
      arriveeMediane: describe(arrivals.map(t => t.arrivalMinutes)).median,
      billetsParCommande: describe([...orders.values()].map(o => o.length)).mean,
      prixMoyen: sold.length ? sold.reduce((sum, t) => sum + t.paid, 0) / sold.length : null,
    },
  };
}

function buildLoyalty(core, edition, editions, coreByEdition) {
  const earlier = editions.filter(e => e.annee < edition.annee);
  const buyersOf = id => new Set(coreByEdition.get(id).sold.map(t => t.buyerKey).filter(Boolean));
  const current = buyersOf(edition.id);
  const pastBuyers = new Set(earlier.flatMap(e => [...buyersOf(e.id)]));
  const returning = [...current].filter(key => pastBuyers.has(key)).length;
  const previous = earlier.sort((a, b) => b.annee - a.annee)[0] || null;
  const previousBuyers = previous ? buyersOf(previous.id) : new Set();
  const kept = [...previousBuyers].filter(key => current.has(key)).length;
  return {
    acheteurs: current.size,
    nouveaux: current.size - returning,
    fideles: returning,
    partFideles: earlier.length ? ratio(returning, current.size) : null,
    precedente: previous ? previous.nom : null,
    acheteursPrecedente: previousBuyers.size,
    revenus: kept,
    retention: previous ? ratio(kept, previousBuyers.size) : null,
    nonIdentifies: core.sold.filter(t => !t.buyerKey).length,
  };
}

const pct = value => (value === null ? 'n/d' : `${Math.round(value * 100)} %`);
const frNumber = (value, digits = 1) => value.toLocaleString('fr-BE', { maximumFractionDigits: digits });
const frDate = iso => iso.split('-').reverse().join('/');
const reliability = n => (n >= 100 ? 'Bonne' : n >= 30 ? 'Moyenne' : 'Faible');

function buildInsights(a) {
  const out = [];
  const add = (theme, texte, effectif) => out.push({ theme, texte, effectif, fiabilite: reliability(effectif) });
  const { sold, valid, arrivals } = a.core;
  const n = sold.length;

  if (n) {
    const half = a.sales.find(row => row.partCumul >= 0.5);
    if (half && half.avantEvenement !== null) add('Ventes', `La moitié des billets était vendue ${half.avantEvenement} jours avant le festival, le ${frDate(half.date)}.`, n);
    const last7 = sold.filter(t => t.leadDays <= 7).length;
    add('Ventes', `${pct(ratio(last7, n))} des billets ont été achetés dans les 7 derniers jours.`, n);
    const best = [...a.sales].sort((x, y) => y.vendus - x.vendus)[0];
    add('Ventes', `Meilleure journée : ${frDate(best.date)} (${best.jour.toLowerCase()}) avec ${best.vendus} billets, soit ${pct(ratio(best.vendus, n))} des ventes.`, n);
    const hour = [...a.hours].sort((x, y) => y.vendus - x.vendus)[0];
    add('Moment d\'achat', `Tranche horaire la plus active : ${hour.heure}, avec ${pct(hour.part)} des achats.`, n);
    const weekday = [...a.weekdays].sort((x, y) => y.vendus - x.vendus)[0];
    add('Moment d\'achat', `Jour de la semaine le plus actif : ${weekday.jour.toLowerCase()}, avec ${pct(weekday.part)} des achats.`, n);
  }

  const orders = a.ordersData;
  if (orders.orders.length) {
    const single = orders.orders.filter(o => o.length === 1).length;
    add('Commandes', `Une commande contient en moyenne ${frNumber(orders.sizeStats.mean)} billets. ${pct(ratio(single, orders.orders.length))} des commandes ne contiennent qu'un billet.`, orders.orders.length);
    if (orders.spreadStats.n) {
      add('Groupes', `Dans une même commande, l'écart médian entre la première et la dernière arrivée est de ${Math.round(orders.spreadStats.median)} minutes.`, orders.spreadStats.n);
    }
  }

  if (valid.length) {
    const ranked = a.leadTable.filter(row => row.vendus >= 10 && row.presence !== null).sort((x, y) => x.presence - y.presence);
    add('Présence', `${pct(a.core.kpi.presence)} des billets valides ont été scannés à l'entrée.`, valid.length);
    if (ranked.length >= 2) {
      add('Présence', `Présence la plus basse : achats « ${ranked[0].tranche.toLowerCase()} » (${pct(ranked[0].presence)}). La plus haute : « ${ranked[ranked.length - 1].tranche.toLowerCase()} » (${pct(ranked[ranked.length - 1].presence)}).`, ranked[0].vendus + ranked[ranked.length - 1].vendus);
    }
  }

  if (arrivals.length) {
    const stats = describe(arrivals.map(t => t.arrivalMinutes));
    add('Arrivées', `Heure médiane d'arrivée : ${clockLabel(stats.median)}. Heure moyenne : ${clockLabel(stats.mean)}. La moitié des entrées a lieu entre ${clockLabel(stats.q1)} et ${clockLabel(stats.q3)}.`, stats.n);
    const peak = [...a.arrivalSlots].sort((x, y) => y.entrees - x.entrees)[0];
    add('Arrivées', `Pic d'affluence à ${peak.creneau} : ${peak.entrees} entrées en 15 minutes, soit ${pct(peak.part)} du total. Ce créneau sert à dimensionner l'accueil.`, stats.n);
  }

  const loyalty = a.loyalty;
  if (loyalty.partFideles !== null && loyalty.acheteurs) {
    add('Fidélité', `${pct(loyalty.partFideles)} des acheteurs avaient déjà acheté lors d'une édition précédente.`, loyalty.acheteurs);
  }
  if (loyalty.retention !== null && loyalty.acheteursPrecedente) {
    add('Fidélité', `${pct(loyalty.retention)} des acheteurs de « ${loyalty.precedente} » sont revenus.`, loyalty.acheteursPrecedente);
  }

  const promoSold = sold.filter(t => t.promo_code).length;
  if (n && promoSold) add('Codes promo', `${pct(ratio(promoSold, n))} des billets vendus ont utilisé un code promo, pour ${frNumber(sold.reduce((sum, t) => sum + t.remise, 0), 2)} € de remises.`, n);

  const refunded = a.core.kpi.rembourses;
  if (refunded) add('Remboursements', `${refunded} billets remboursés, soit ${pct(ratio(refunded, n + refunded))} des billets vendus au départ.`, n + refunded);

  const campaign = a.campaigns.filter(c => c.apres > 0 || c.avant > 0).sort((x, y) => (y.apres - y.avant) - (x.apres - x.avant))[0];
  if (campaign) add('Communication', `Campagne suivie de la plus forte hausse : « ${campaign.sujet} », ${campaign.avant} ventes dans les 3 jours avant et ${campaign.apres} dans les 3 jours après. La hausse peut avoir d'autres causes.`, campaign.avant + campaign.apres);

  const previous = a.comparison.find(row => row.annee < a.edition.annee);
  if (previous && previous.vendus) {
    const diff = n - previous.vendus;
    add('Évolution', `${n} billets vendus contre ${previous.vendus} pour « ${previous.nom} » (${diff >= 0 ? '+' : ''}${pct(ratio(diff, previous.vendus))}).`, n);
  }

  if (!out.length) add('Données', 'Aucune donnée exploitable pour cette édition.', 0);
  return out;
}

async function analyzeEdition(db, editionId) {
  const { rows: editions } = await db.query(
    `SELECT id, nom, annee, lieu, courante, to_char(date_event, 'YYYY-MM-DD') AS date_event_iso FROM editions ORDER BY annee DESC, id DESC`
  );
  const edition = editions.find(e => e.id === Number(editionId));
  if (!edition) return null;

  const coreByEdition = new Map();
  for (const item of editions) coreByEdition.set(item.id, await coreOf(db, item));
  const core = coreByEdition.get(edition.id);
  const { valid, sold, arrivals, tickets, eventStart } = core;

  const [types, artistes, promos, campaignRows, sponsors] = await Promise.all([
    db.query('SELECT id, nom, type, prix::float AS prix, stock FROM billets WHERE edition_id = $1 ORDER BY ordre, id', [edition.id]),
    db.query(`SELECT nom, to_char(heure_passage, 'HH24:MI') AS heure FROM artistes WHERE edition_id = $1`, [edition.id]),
    db.query('SELECT code, discount_type, discount_value::float AS discount_value, max_uses FROM promo_codes WHERE edition_id = $1', [edition.id]),
    db.query(`SELECT sujet, segment, envoyes, echecs, ${tzToLocal('created_at')} AS envoi FROM email_campagnes ORDER BY created_at`),
    db.query(`SELECT f.nom, se.statut, se.montant::float AS montant, s.active AS affiche, s.id AS sponsor_id
                FROM sponsor_editions se JOIN sponsor_fiches f ON f.id = se.fiche_id
                LEFT JOIN sponsors s ON s.id = f.sponsor_id
               WHERE se.edition_id = $1 ORDER BY f.nom`, [edition.id]),
  ]);

  // La table des campagnes n'a pas d'édition : on garde celles envoyées pendant la période de vente.
  const saleStart = sold.length ? sold[0].achatMs : null;
  const saleEnd = eventStart === null ? null : eventStart + DAY_MS;
  const campaigns = campaignRows.rows.filter(c => saleStart !== null && toMs(c.envoi) >= saleStart - CAMPAIGN_WINDOW_MS && (saleEnd === null || toMs(c.envoi) <= saleEnd));

  const n = sold.length;
  const sales = buildSales(sold, eventStart, campaigns);
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const vendus = sold.filter(t => Number(t.achat.slice(11, 13)) === hour).length;
    return { heure: `${String(hour).padStart(2, '0')}h`, vendus, part: ratio(vendus, n) };
  });
  const weekdays = WEEKDAYS.map((jour, index) => {
    const vendus = sold.filter(t => (new Date(t.achatMs).getUTCDay() + 6) % 7 === index).length;
    return { jour, vendus, part: ratio(vendus, n) };
  });
  const leadTable = LEAD_BUCKETS.map(bucket => {
    const list = sold.filter(t => t.leadDays !== null && bucketOf(t.leadDays) === bucket);
    return {
      tranche: bucket.label,
      vendus: list.length,
      part: ratio(list.length, n),
      recette: round(list.reduce((sum, t) => sum + t.paid, 0)),
      prixMoyen: list.length ? round(list.reduce((sum, t) => sum + t.paid, 0) / list.length) : null,
      presence: presenceOf(list),
      arriveeMediane: clockLabel(describe(list.map(t => t.arrivalMinutes)).median),
    };
  });
  const typeTable = types.rows.map(type => {
    const all = tickets.filter(t => t.billet_id === type.id);
    const list = all.filter(t => !t.refunded);
    const soldList = list.filter(t => t.sold);
    return {
      nom: type.nom,
      categorie: type.type,
      prix: type.prix,
      stock: type.stock,
      emis: list.length,
      vendus: soldList.length,
      rembourses: all.length - list.length,
      recette: round(soldList.reduce((sum, t) => sum + t.paid, 0)),
      prixMoyen: soldList.length ? round(soldList.reduce((sum, t) => sum + t.paid, 0) / soldList.length) : null,
      entres: list.filter(t => t.utilise).length,
      presence: presenceOf(list),
      delaiMedian: describe(soldList.map(t => t.leadDays)).median,
      arriveeMediane: clockLabel(describe(list.map(t => t.arrivalMinutes)).median),
    };
  });
  const ordersData = buildOrders(sold);
  const lineup = buildLineup(artistes.rows, arrivals);
  const arrivalSlots = buildArrivalSlots(arrivals, lineup);
  const arrivalGroups = [
    arrivalRow('Toutes les entrées', arrivals),
    ...[...groupBy(arrivals, t => `Billet : ${t.type_nom}`).entries()].map(([label, list]) => arrivalRow(label, list)),
    ...[...groupBy(arrivals, t => `Canal : ${t.canal}`).entries()].map(([label, list]) => arrivalRow(label, list)),
    ...LEAD_BUCKETS.map(b => [`Achat : ${b.label.toLowerCase()}`, arrivals.filter(t => t.leadDays !== null && bucketOf(t.leadDays) === b)])
      .filter(([, list]) => list.length).map(([label, list]) => arrivalRow(label, list)),
  ];
  const comparison = editions.map(item => {
    const { kpi } = coreByEdition.get(item.id);
    return {
      nom: item.nom,
      annee: item.annee,
      vendus: kpi.vendus,
      invitations: kpi.invitations,
      rembourses: kpi.rembourses,
      recette: kpi.recette,
      prixMoyen: round(kpi.prixMoyen),
      commandes: kpi.commandes,
      billetsParCommande: round(kpi.billetsParCommande),
      delaiMedian: kpi.delaiMedian,
      entres: kpi.entres,
      presence: kpi.presence,
      arriveeMediane: clockLabel(kpi.arriveeMediane),
    };
  });

  const analysis = {
    edition,
    eventDay: core.eventDay,
    core,
    sales,
    hours,
    weekdays,
    leadTable,
    typeTable,
    ordersData,
    arrivalSlots,
    arrivalGroups,
    arrivalStats: describe(arrivals.map(t => t.arrivalMinutes)),
    leadStats: describe(sold.map(t => t.leadDays)),
    lineup,
    promos: buildPromos(valid, promos.rows),
    invitations: buildInvitations(tickets),
    campaigns: buildCampaigns(campaigns, sold),
    comparison,
    loyalty: buildLoyalty(core, edition, editions, coreByEdition),
    sponsors: sponsors.rows,
    scansHorsEvenement: tickets.filter(t => t.scanOutside).length,
    scansSansHeure: valid.filter(t => t.utilise && !t.entree).length,
  };
  analysis.insights = buildInsights(analysis);
  return analysis;
}

module.exports = { analyzeEdition, clockLabel };
