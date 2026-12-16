// Heures affichées et exportées : toujours en heure de Bruxelles, quel que soit le fuseau de la base.
const TZ = 'Europe/Brussels';

// `timestamp` sans fuseau (created_at, utilise_date de billets_emis) : la valeur est dans le
// fuseau de la base, puis convertie.
const local = column => `((${column}) AT TIME ZONE current_setting('TimeZone') AT TIME ZONE '${TZ}')`;

// `timestamptz` : conversion directe.
const localTz = column => `((${column}) AT TIME ZONE '${TZ}')`;

module.exports = { TZ, local, localTz };
