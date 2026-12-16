/* Notifications du panel : compteur sur la cloche, liste déroulante et blocs [data-notif-list].
   Données initiales dans #gfNotifData, puis rafraîchies au retour sur l'onglet et chaque minute :
   une signature faite dans un autre onglet disparaît sans recharger la page. */
(function () {
  'use strict';

  const dataEl = document.getElementById('gfNotifData');
  const bell = document.getElementById('adminBell');
  if (!dataEl || !bell) return;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const count = bell.querySelector('.admin-bell-count');
  const list = document.getElementById('adminBellList');
  const hamburger = document.getElementById('adminHamburger');

  const link = (item, cls) =>
    `<a class="${cls}" href="${esc(item.url)}"${item.external ? ' target="_blank" rel="noopener"' : ''}>` +
    `<strong>${esc(item.title)}</strong><span>${esc(item.detail)}</span>` +
    `${item.external ? '<span class="visually-hidden"> (nouvel onglet)</span>' : ''}</a>`;

  function render(items) {
    count.textContent = items.length;
    count.hidden = items.length === 0;
    bell.setAttribute('aria-label', items.length ? `Notifications : ${items.length}` : 'Aucune notification');
    hamburger.classList.toggle('has-notif', items.length > 0);
    hamburger.setAttribute('aria-label', items.length === 0 ? 'Menu'
      : `Menu, ${items.length} ${items.length > 1 ? 'notifications' : 'notification'}`);
    list.innerHTML = items.length
      ? items.map(item => link(item, 'admin-bell-item')).join('')
      : '<p class="admin-bell-empty">Aucune notification.</p>';
    /* Liste ouverte pendant un rafraîchissement : les nouveaux liens gardent le motif menu */
    if (!list.hidden) {
      list.querySelectorAll('a').forEach(a => { a.setAttribute('role', 'menuitem'); a.setAttribute('tabindex', '-1'); });
    }

    document.querySelectorAll('[data-notif-list]').forEach(box => {
      box.hidden = items.length === 0;
      box.querySelector('[data-notif-items]').innerHTML = items.map(item => link(item, 'todo-item')).join('');
    });
  }

  let loading = false;
  async function refresh() {
    if (loading || document.hidden) return;
    loading = true;
    try {
      render(await gfApi('/admin/api/notifications'));
    } catch (e) {
      /* La liste affichée reste valable ; gfApi gère déjà la session expirée */
    } finally {
      loading = false;
    }
  }

  render(JSON.parse(dataEl.textContent));
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 60000);
})();
