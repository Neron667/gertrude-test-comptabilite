/* Actions du panel sans rechargement de page.
   <form data-live-form data-live="promos,stats" data-confirm="Supprimer ?" data-confirm-title="…" data-reset data-keep-open>
   Le formulaire est envoyé en fetch : la route répond comme d'habitude (redirect vers /admin?success=…),
   et la page reçue sert à remplacer uniquement les zones [data-live-region="nom"] déclarées.
   Pas de template en double côté client, et un formulaire sans JS garde son comportement normal.

   gfLiveForm.post(url, { fields, live, button }) → pour les boutons rendus en JS.
   gfLiveForm.refresh('stats') → remet une zone à jour sans action.
   gfLiveForm.messages = { success: {…}, error: {…} } : libellés des codes ?success / ?error.
   Événement document 'gf:live-done' : detail = { form, ok, success, error }. */
(function () {
  'use strict';

  const regionNames = value => String(value || '').split(',').map(s => s.trim()).filter(Boolean);

  // Le serveur ne calcule que les données des zones annoncées ; « none » : aucune zone à remplacer.
  // L'en-tête suit la redirection vers /admin (même origine).
  const regionsHeader = names => ({ 'X-Live-Regions': names.length ? names.join(',') : 'none' });

  function swapRegions(html, names) {
    if (!names.length) return;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    names.forEach(name => {
      const selector = '[data-live-region="' + name + '"]';
      const next = doc.querySelector(selector);
      document.querySelectorAll(selector).forEach(current => {
        if (!next) return;
        const keptValue = current.tagName === 'SELECT' ? current.value : null;
        current.innerHTML = next.innerHTML;
        [...next.attributes].forEach(attr => current.setAttribute(attr.name, attr.value));
        if (keptValue !== null) current.value = keptValue;
      });
    });
  }

  function report(result) {
    const { messages } = gfLiveForm;
    if (result.emailError) { gfToast('Billets créés, mais l\'envoi de l\'email a échoué.', 'warning', 6000); return; }
    const entry = result.ok ? messages.success[result.success] : messages.error[result.error];
    const [text, type] = Array.isArray(entry) ? entry : [entry, result.ok ? 'success' : 'error'];
    if (text) gfToast(text, type, type === 'error' ? 6000 : 3500);
    else if (result.message) gfToast(result.message, result.ok ? 'success' : 'error', 6000);
  }

  async function post(url, config) {
    const { fields, live, button } = config || {};
    const send = async () => {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'X-Requested-With': 'gfApi', 'Content-Type': 'application/x-www-form-urlencoded', ...regionsHeader(regionNames(live)) },
          body: new URLSearchParams(fields || {})
        });
      } catch {
        return { ok: false, message: 'Connexion impossible. Réessayer après vérification du réseau.' };
      }

      if (res.status === 401 || gfApi.isLoginRedirect(res)) {
        gfApi.sessionExpired();
        return { ok: false, message: 'Session expirée.' };
      }
      const body = await res.text();
      if (!res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        let refusal = {};
        try { refusal = JSON.parse(body); } catch {}
        if (res.status === 403 && refusal.reauth) gfApi.reauth();
        return { ok: false, message: refusal.error || 'Action refusée.' };
      }
      if (!res.ok) {
        const readable = body.length < 200 && !body.includes('<');
        return { ok: false, message: readable ? body : 'Le serveur a rencontré une erreur (' + res.status + ').' };
      }
      const landing = new URL(res.url);
      const result = {
        ok: !landing.searchParams.get('error'),
        success: landing.searchParams.get('success'),
        error: landing.searchParams.get('error'),
        emailError: !!landing.searchParams.get('email_error')
      };
      swapRegions(body, regionNames(live));
      return result;
    };
    const result = await gfApi.busy(button, send);
    if (result) report(result);
    return result || { ok: false, ignored: true };
  }

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('[data-live-form]')) return;
    event.preventDefault();

    if (form.dataset.confirm) {
      const accepted = await gfConfirm({
        title: form.dataset.confirmTitle || 'Confirmer',
        message: form.dataset.confirm,
        confirmLabel: form.dataset.confirmLabel || 'Confirmer',
        danger: form.dataset.confirmSafe === undefined
      });
      if (!accepted) return;
    }

    const action = form.getAttribute('action');
    const button = form.querySelector('[type="submit"]');
    const hadFocus = document.activeElement === button;
    const result = await post(action, {
      fields: new FormData(form),
      live: form.dataset.live,
      button
    });
    if (result.ignored) return;

    if (result.ok) {
      if (form.hasAttribute('data-reset')) form.reset();
      const modal = form.closest('.gf-modal-backdrop');
      if (modal && gfModal.isOpen(modal) && !form.hasAttribute('data-keep-open')) gfModal.close(modal, { force: true });
    }
    // La zone remplacée a pu emporter le bouton focalisé : le clavier repart du bouton équivalent
    if (hadFocus && !form.isConnected) {
      const twin = [...document.querySelectorAll('form[data-live-form]')].find(f => f.getAttribute('action') === action);
      if (twin) twin.querySelector('[type="submit"]').focus();
    }
    document.dispatchEvent(new CustomEvent('gf:live-done', { detail: { form, ...result } }));
  });

  // Remet à jour des zones sans action préalable (ex. après un appel gfApi)
  async function refresh(live) {
    try {
      const names = regionNames(live);
      const res = await fetch('/admin', { headers: { 'X-Requested-With': 'gfApi', ...regionsHeader(names) } });
      if (res.ok) swapRegions(await res.text(), names);
    } catch { /* simple mise à jour d'affichage : la prochaine action resynchronise */ }
  }

  window.gfLiveForm = { post, refresh, messages: { success: {}, error: {} } };
})();
