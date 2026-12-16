/* Recherche globale du panel (Ctrl+K) : comptes, billets, codes promo, lineup, sponsors et pages.
   Les résultats de type fiche ouvrent gfOpenFiche quand elle existe (page /admin), sinon y renvoient.
   Motif combobox ARIA : le focus reste dans le champ, l'option active est désignée par
   aria-activedescendant et le nombre de résultats est annoncé dans une région live. */
(function () {
  'use strict';

  const PAGES = [
    ['Tableau de bord', '/admin#section-stats'], ['Commandes et billets', '/admin#section-billets'],
    ['Types de billets', '/admin#section-types-billets'], ['Codes promo', '/admin#section-promos'],
    ['Clients et équipe', '/admin#section-users'], ['Lineup', '/admin#section-lineup'],
    ['Sponsors', '/admin/sponsors'], ['Galerie', '/admin#section-galerie'],
    ['Scanner', '/check'], ['Entrées en direct', '/admin/jourj'], ['Finances', '/admin/finances'], ['Dépenses', '/admin/depenses'],
    ['Messagerie', '/admin/mail'], ['Envois groupés', '/admin/mail#envois'], ['Newsletter', '/admin/mail#envois'], ['Documents', '/admin/signatures'],
    ['Papier à en-tête', '/admin/courrier'], ['Sécurité', '/admin/security'], ['Paramètres', '/admin#section-settings'],
    ['Éditions', '/admin#section-settings'], ['Mon profil', '/admin/profil']
  ];

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normalize = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  const root = document.createElement('div');
  root.className = 'gf-modal-backdrop gf-search-backdrop';
  root.style.display = 'none';
  root.setAttribute('aria-label', 'Recherche globale');
  root.innerHTML =
    '<div class="gf-search">' +
      '<div class="gf-search-field"><svg class="ic" aria-hidden="true"><use href="#i-search"/></svg>' +
      '<input type="search" placeholder="Nom, email, code, page…" aria-label="Recherche globale" autocomplete="off"' +
      ' role="combobox" aria-autocomplete="list" aria-controls="gfSearchList" aria-expanded="false"></div>' +
      '<div class="gf-search-results"></div>' +
      '<div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true"></div>' +
    '</div>';
  document.body.appendChild(root);

  const input = root.querySelector('input');
  const box = root.querySelector('.gf-search-results');
  const status = root.querySelector('[role="status"]');
  let results = [];
  let active = 0;
  let pending = null;
  let timer = null;
  let announceTimer = null;

  function announce() {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      const n = results.length;
      status.textContent = n === 0 ? 'Aucun résultat' : n === 1 ? '1 résultat' : n + ' résultats';
    }, 500);
  }

  function option(r, i) {
    return '<button type="button" role="option" tabindex="-1" id="gfSearchOpt' + i + '" class="gf-search-item' + (i === active ? ' is-active' : '') +
      '" aria-selected="' + (i === active) + '" data-index="' + i + '">' +
      '<span>' + esc(r.label) + '</span>' + (r.hint ? '<small>' + esc(r.hint) + '</small>' : '') + '</button>';
  }

  function render() {
    const groups = [];
    results.forEach((r, i) => {
      if (!groups.length || groups[groups.length - 1].name !== r.group) groups.push({ name: r.group, items: [] });
      groups[groups.length - 1].items.push(option(r, i));
    });
    box.innerHTML = results.length
      ? '<div role="listbox" id="gfSearchList" aria-label="Résultats">' + groups.map((g, n) =>
          '<div role="group" aria-labelledby="gfSearchGroup' + n + '"><p class="gf-search-group" id="gfSearchGroup' + n + '">' + esc(g.name) + '</p>' +
          g.items.join('') + '</div>').join('') + '</div>'
      : '<p class="gf-search-empty">Aucun résultat.</p>';
    input.setAttribute('aria-expanded', String(results.length > 0));
    const current = box.querySelector('.is-active');
    if (current) {
      input.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function pagesFor(q) {
    const term = normalize(q);
    return PAGES.filter(([label]) => normalize(label).includes(term)).map(([label, url]) => ({ group: 'Pages', label, url }));
  }

  async function search() {
    const q = input.value.trim();
    if (pending) pending.abort();
    results = pagesFor(q);
    active = 0;
    render();
    if (q.length < 2) { announce(); return; }
    const controller = pending = new AbortController();
    try {
      const data = await gfApi('/admin/api/search?q=' + encodeURIComponent(q), { signal: controller.signal });
      results = [...data.results, ...pagesFor(q)];
      active = 0;
      render();
      announce();
    } catch (err) {
      if (err.name !== 'AbortError') {
        box.insertAdjacentHTML('beforeend', '<p class="gf-search-empty">' + esc(err.message) + '</p>');
        clearTimeout(announceTimer);
        status.textContent = err.message;
      }
    }
  }

  function go(result) {
    if (!result) return;
    gfModal.close(root, { force: true });
    if (result.fiche) {
      if (window.gfOpenFiche) window.gfOpenFiche(result.fiche);
      else location.href = '/admin?fiche=' + encodeURIComponent(result.fiche);
      return;
    }
    location.href = result.url;
  }

  function open() {
    input.value = '';
    results = pagesFor('');
    active = 0;
    status.textContent = '';
    render();
    gfModal.open(root, { focus: 'input' });
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 180); });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); active = Math.min(results.length - 1, active + 1); render(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); active = Math.max(0, active - 1); render(); }
    if (event.key === 'Enter') { event.preventDefault(); go(results[active]); }
  });
  box.addEventListener('click', event => {
    const item = event.target.closest('[data-index]');
    if (item) go(results[Number(item.dataset.index)]);
  });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); open(); }
  });
  const opener = document.getElementById('adminSearchOpen');
  if (opener) opener.addEventListener('click', open);
})();
