(function () {
  'use strict';

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);

  const rows = [...document.querySelectorAll('#ssRows tr')];
  const search = $('ssSearch');
  const statut = $('ssStatut');
  const owner = $('ssOwner');
  const noMatch = $('ssNoMatch');

  function applyFilters() {
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    for (const row of rows) {
      const shown = (!term || row.dataset.recherche.includes(term))
        && (!statut.value || row.dataset.statut === statut.value)
        && (!owner.value || row.dataset.owner === owner.value);
      row.hidden = !shown;
      if (shown) visible++;
    }
    if (noMatch) noMatch.hidden = visible > 0;
  }
  search.addEventListener('input', applyFilters);
  statut.addEventListener('change', applyFilters);
  owner.addEventListener('change', applyFilters);

  const modal = $('ssModal');
  const errorEl = $('ssError');
  $('ssNew').addEventListener('click', () => {
    errorEl.textContent = '';
    gfModal.open(modal, { focus: '#ssNom', guard: 'Les modifications seront perdues.' });
  });
  modal.querySelectorAll('[data-ss-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(modal)));

  $('ssForm').addEventListener('submit', event => {
    event.preventDefault();
    errorEl.textContent = '';
    const json = Object.fromEntries(new FormData(event.target));
    gfApi.busy($('ssSave'), async () => {
      try {
        const { id } = await gfApi('/admin/sponsors', { method: 'POST', json });
        gfModal.close(modal, { force: true });
        location.href = `/admin/sponsors/${id}`;
      } catch (err) {
        errorEl.textContent = err.message;
      }
    });
  });
})();
