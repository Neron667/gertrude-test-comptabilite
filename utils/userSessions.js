// Sessions d'un compte (table `session` de connect-pg-simple) : fermées quand le mot de passe
// change, pour qu'un appareil resté connecté ailleurs ne garde pas l'accès.
const db = () => require('../app');

async function closeOthers(userId, keepSid) {
  const { rowCount } = await db().query(
    `DELETE FROM session WHERE (sess->>'userId')::text = $1 AND sid <> $2`,
    [String(userId), keepSid || '']
  );
  return rowCount;
}

module.exports = { closeOthers };
