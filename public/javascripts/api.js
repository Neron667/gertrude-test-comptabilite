/* Appels réseau du panel : un seul chemin pour les erreurs et la session expirée.
   Usage : const data = await gfApi('/admin/api/billets?page=2');
           await gfApi('/admin/sponsors/ordre', { method: 'POST', json: { ids } });
           await gfApi(url, { method: 'POST', body: formData });
   Lève une erreur dont `message` est affichable tel quel.
   gfApi.busy(bouton, fn) verrouille le bouton le temps de fn : un second clic est ignoré. */
(function () {
  'use strict';

  let sessionNoticeShown = false;

  async function sessionExpired() {
    if (sessionNoticeShown) return;
    sessionNoticeShown = true;
    const relogin = await gfConfirm({
      title: 'Session expirée',
      message: 'Reconnexion nécessaire. La saisie en cours n\'a pas été enregistrée.',
      confirmLabel: 'Se reconnecter',
      cancelLabel: 'Fermer'
    });
    if (relogin) {
      location.href = '/auth/login?redirect=' + encodeURIComponent(location.pathname + location.hash);
    }
  }

  // Action sensible : le serveur demande une confirmation d'identité récente, puis on revient ici
  async function reauth() {
    const go = await gfConfirm({
      title: 'Confirmation nécessaire',
      message: 'Cette action demande de confirmer son identité. Elle sera à relancer ensuite.',
      confirmLabel: 'Confirmer mon identité',
      cancelLabel: 'Annuler'
    });
    if (go) location.href = '/auth/confirm?redirect=' + encodeURIComponent(location.pathname + location.hash);
  }

  const isLoginRedirect = res => res.redirected && new URL(res.url).pathname.startsWith('/auth/login');

  async function gfApi(url, options) {
    const { json, headers, ...init } = options || {};
    const requestHeaders = { 'X-Requested-With': 'gfApi', Accept: 'application/json', ...headers };
    if (json !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    }

    let res;
    try {
      res = await fetch(url, { ...init, headers: requestHeaders });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error('Connexion impossible. Réessayer après vérification du réseau.');
    }

    if (res.status === 401 || isLoginRedirect(res)) {
      sessionExpired();
      throw new Error('Session expirée.');
    }

    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const payload = isJson ? await res.json().catch(() => null) : await res.text().catch(() => '');

    // Plusieurs routes historiques répondent 200 avec { error } : traité comme un échec
    if (isJson && payload && payload.reauth) reauth();
    if (isJson && payload && payload.error) throw new Error(payload.error);
    if (!res.ok) {
      const text = typeof payload === 'string' && payload.length < 200 && !payload.includes('<') ? payload : '';
      throw new Error(text || 'Le serveur a rencontré une erreur (' + res.status + ').');
    }
    return payload;
  }

  gfApi.busy = async function (button, task) {
    if (!button) return task();
    if (button.getAttribute('aria-busy') === 'true') return undefined;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    try {
      return await task();
    } finally {
      button.removeAttribute('aria-busy');
      button.disabled = false;
    }
  };

  gfApi.sessionExpired = sessionExpired;
  gfApi.reauth = reauth;
  gfApi.isLoginRedirect = isLoginRedirect;
  window.gfApi = gfApi;
})();
