const crypto   = require('crypto');
const db       = require('../app');
const settings = require('../config/settings');
const { buildCalendar } = require('./ics');

const TZ = 'Europe/Brussels';
const TOKEN_KEY = 'agenda_token';
const CALENDAR_NAME = 'Gertrude Festival';
const FEED_HISTORY_DAYS = 365;

const SELECT_EVENT = `
  SELECT e.*,
    to_char(e.debut AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI') AS debut_local,
    to_char(e.fin   AT TIME ZONE '${TZ}', 'YYYY-MM-DD"T"HH24:MI') AS fin_local
  FROM agenda_events e`;

async function getToken() {
  await db.query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
    [TOKEN_KEY, crypto.randomBytes(32).toString('hex')]
  );
  return settings.get(TOKEN_KEY);
}

async function rotateToken() {
  await settings.set(TOKEN_KEY, crypto.randomBytes(32).toString('hex'));
}

function links(token) {
  const base = process.env.BASE_URL || 'https://www.gertrudefestival.be';
  const ics = `${base}/agenda/${token}.ics`;
  const webcal = ics.replace(/^https?:/, 'webcal:');
  return {
    ics,
    webcal,
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(ics)}&name=${encodeURIComponent(CALENDAR_NAME)}`,
  };
}

// DTEND d'une journée entière est exclusif en iCalendar : le lendemain du dernier jour.
function dayAfter(localDate) {
  const [year, month, day] = localDate.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10).replace(/-/g, '');
}

function toIcsEvent(row) {
  const descriptionParts = [row.description, row.lien].filter(Boolean);
  return {
    uid: `agenda-${row.id}@gertrudefestival.be`,
    title: row.titre,
    allDay: row.journee,
    start: row.debut,
    end: row.fin,
    startDate: row.debut_local.slice(0, 10).replace(/-/g, ''),
    endDate: dayAfter(row.fin_local),
    location: row.lieu,
    // Plusieurs agendas n'affichent pas URL : le lien figure aussi dans la description.
    description: descriptionParts.join('\n\n'),
    url: row.lien,
    sequence: row.sequence,
    updatedAt: row.updated_at,
  };
}

async function buildFeed() {
  const { rows } = await db.query(
    `${SELECT_EVENT} WHERE e.fin >= now() - make_interval(days => $1) ORDER BY e.debut`,
    [FEED_HISTORY_DAYS]
  );
  return buildCalendar({ name: CALENDAR_NAME, timezone: TZ, events: rows.map(toIcsEvent) });
}

module.exports = { TZ, SELECT_EVENT, getToken, rotateToken, links, buildFeed };
