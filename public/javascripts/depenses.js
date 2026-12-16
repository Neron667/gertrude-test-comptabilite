(function () {
  'use strict';

  const MESSAGES = {
    created: 'Dépense envoyée.',
    updated: 'Dépense modifiée.',
    cancelled: 'Demande retirée.',
    paid: 'Remboursement enregistré.',
    refused: 'Dépense refusée.',
    reopened: 'Dépense rouverte.',
  };

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);

  const flash = MESSAGES[new URLSearchParams(location.search).get('ok')];
  if (flash) {
    gfToast(flash, 'success');
    history.replaceState(null, '', location.pathname);
  }
  const reloadWith = code => { location.href = `${location.pathname}?ok=${code}`; };

  document.querySelectorAll('[data-dp-close]').forEach(btn => {
    btn.addEventListener('click', () => gfModal.close(btn.closest('.gf-modal-backdrop')));
  });

  const rows = [...document.querySelectorAll('#dpRows tr')];
  if ($('dpSearch')) {
    const applyFilters = () => {
      const term = $('dpSearch').value.trim().toLowerCase();
      let visible = 0;
      for (const row of rows) {
        const shown = (!term || row.dataset.recherche.includes(term))
          && (!$('dpStatut').value || row.dataset.statut === $('dpStatut').value)
          && (!$('dpOwner').value || row.dataset.owner === $('dpOwner').value);
        row.hidden = !shown;
        if (shown) visible++;
      }
      if ($('dpNoMatch')) $('dpNoMatch').hidden = visible > 0;
    };
    $('dpSearch').addEventListener('input', applyFilters);
    $('dpStatut').addEventListener('change', applyFilters);
    $('dpOwner').addEventListener('change', applyFilters);
  }

  const form = $('dpForm');
  if (form) {
    const select = $('dpCategorie');
    form.dataset.categories.split('|').filter(Boolean).forEach(value => select.add(new Option(value, value)));
    if (form.dataset.selected) select.value = form.dataset.selected;

    const modal = $('dpModal');
    const opener = $('dpNew') || $('dpEdit');
    if (opener) {
      opener.addEventListener('click', () => {
        $('dpError').textContent = '';
        gfModal.open(modal, { focus: '#dpObjet', guard: 'Les modifications seront perdues.' });
      });
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      $('dpError').textContent = '';
      gfApi.busy($('dpSave'), async () => {
        try {
          const result = await gfApi(form.dataset.action, { method: 'POST', body: new FormData(form) });
          gfModal.close(modal, { force: true });
          if ($('dpNew')) location.href = `/admin/depenses/${result.id}?ok=created`;
          else reloadWith('updated');
        } catch (err) {
          $('dpError').textContent = err.message;
        }
      });
    });
  }

  const page = $('dpPage');
  if (!page) return;
  const base = `/admin/depenses/${page.dataset.id}`;

  document.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        gfToast('Copié.', 'success');
      } catch {
        gfToast('Copie impossible dans ce navigateur.', 'warning');
      }
    });
  });

  const act = async (url, json, code) => {
    await gfApi(`${base}/${url}`, { method: 'POST', json });
    reloadWith(code);
  };

  const payForm = $('dpPayForm');
  if (payForm) {
    payForm.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('dpPaySave'), async () => {
        try {
          await act('rembourser', Object.fromEntries(new FormData(payForm)), 'paid');
        } catch (err) {
          gfToast(err.message, 'error');
        }
      });
    });
  }

  const refuseModal = $('dpRefuseModal');
  if ($('dpRefuse')) {
    $('dpRefuse').addEventListener('click', () => {
      $('dpRefuseError').textContent = '';
      gfModal.open(refuseModal, { focus: '#dpMotif', guard: 'Les modifications seront perdues.' });
    });
    $('dpRefuseForm').addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('dpRefuseSave'), async () => {
        try {
          await gfApi(`${base}/refuser`, { method: 'POST', json: { motif: $('dpMotif').value } });
          gfModal.close(refuseModal, { force: true });
          reloadWith('refused');
        } catch (err) {
          $('dpRefuseError').textContent = err.message;
        }
      });
    });
  }

  if ($('dpCancelRequest')) {
    $('dpCancelRequest').addEventListener('click', async () => {
      const confirmed = await gfConfirm({ title: 'Retirer cette demande ?', message: `« ${page.dataset.objet} » et son justificatif seront supprimés.`, confirmLabel: 'Retirer la demande', cancelLabel: 'Conserver', danger: true });
      if (!confirmed) return;
      try {
        await gfApi(`${base}/annuler`, { method: 'POST' });
        location.href = '/admin/depenses?ok=cancelled';
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  }

  if ($('dpReopen')) {
    $('dpReopen').addEventListener('click', async () => {
      const confirmed = await gfConfirm({ title: 'Rouvrir cette dépense ?', message: 'Les informations de traitement seront effacées de la fiche et conservées dans le journal d\'audit.', confirmLabel: 'Rouvrir', danger: true });
      if (!confirmed) return;
      try {
        await act('rouvrir', {}, 'reopened');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  }
})();
