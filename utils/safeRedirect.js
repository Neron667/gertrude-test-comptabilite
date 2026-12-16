// Valide une redirection interne. Les navigateurs lisent « /\ » comme « // » (domaine externe),
// d'où le refus de tout antislash et des caractères de contrôle.
function safeRedirect(redirect) {
  if (typeof redirect !== 'string' || !redirect.startsWith('/')) return '/';
  if (redirect[1] === '/' || redirect[1] === '\\') return '/';
  if (/[\\\x00-\x1f]/.test(redirect)) return '/';
  return redirect;
}

module.exports = safeRedirect;
