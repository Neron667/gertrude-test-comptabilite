(function () {
  'use strict';

  const MESSAGES = {
    created: 'Demandes envoyées.',
    paye: 'Paiement déclaré.',
    recu: 'Réception enregistrée.',
    relancer: 'Relance envoyée.',
    annuler: 'Demande retirée.',
    rouvrir: 'Demande rouverte.',
  };
  const CONFIRMS = {
    annuler: { title: 'Retirer cette demande ?', confirmLabel: 'Retirer la demande', cancelLabel: 'Conserver', danger: true },
    rouvrir: { title: 'Rouvrir cette demande ?', confirmLabel: 'Rouvrir', danger: true },
  };

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);
  const base = '/admin/depenses/paiements';

  const flash = MESSAGES[new URLSearchParams(location.search).get('ok')];
  if (flash) {
    gfToast(flash, 'success');
    history.replaceState(null, '', location.pathname);
  }
  const reloadWith = code => { location.href = `${location.pathname}?ok=${code}`; };

  document.querySelectorAll('[data-py-close]').forEach(btn => {
    btn.addEventListener('click', () => gfModal.close(btn.closest('.gf-modal-backdrop')));
  });

  const rows = [...document.querySelectorAll('#pyRows tr')];
  const applyFilters = () => {
    const term = $('pySearch').value.trim().toLowerCase();
    let visible = 0;
    for (const row of rows) {
      const shown = (!term || row.dataset.recherche.includes(term)) && (!$('pyStatut').value || row.dataset.statut === $('pyStatut').value);
      row.hidden = !shown;
      if (shown) visible++;
    }
    if ($('pyNoMatch')) $('pyNoMatch').hidden = visible > 0;
  };
  $('pySearch').addEventListener('input', applyFilters);
  $('pyStatut').addEventListener('change', applyFilters);

  // Un IBAN différent de celui de l'ASBL ne vaut que pour la demande : la saisie le signale
  const ibanInput = $('pyIban');
  const updateIbanNote = () => {
    const asbl = ibanInput.dataset.asblIban;
    const value = ibanInput.value.replace(/\s/g, '').toUpperCase();
    $('pyIbanReset').hidden = !asbl;
    if (!asbl) {
      $('pyIbanNoteText').textContent = 'Aucun IBAN de l\'ASBL enregistré : un administrateur le règle dans les paramètres du panel. L\'IBAN saisi vaut pour cette demande uniquement et demande une confirmation du mot de passe.';
      $('pyIbanNote').hidden = false;
      return;
    }
    $('pyIbanNoteText').textContent = 'IBAN différent de celui de l\'ASBL : utilisé pour cette demande uniquement, sans modifier celui de l\'ASBL. Une confirmation du mot de passe est demandée.';
    $('pyIbanNote').hidden = !value || value === asbl;
  };
  ibanInput.addEventListener('input', updateIbanNote);
  $('pyIbanReset').addEventListener('click', () => {
    ibanInput.value = ibanInput.dataset.asblIbanFmt;
    updateIbanNote();
    ibanInput.focus();
  });

  const modal = $('pyModal');
  if ($('pyNew')) {
    $('pyNew').addEventListener('click', () => {
      $('pyError').textContent = '';
      updateIbanNote();
      gfModal.open(modal, { focus: '#pyObjet', guard: 'Les modifications seront perdues.' });
    });
  }
  $('pyForm').addEventListener('submit', event => {
    event.preventDefault();
    $('pyError').textContent = '';
    const data = new FormData(event.target);
    const json = { ...Object.fromEntries(data), membres: data.getAll('membres') };
    gfApi.busy($('pySave'), async () => {
      try {
        await gfApi(base, { method: 'POST', json });
        gfModal.close(modal, { force: true });
        reloadWith('created');
      } catch (err) {
        $('pyError').textContent = err.message;
      }
    });
  });

  const receivedModal = $('pyReceivedModal');
  let receivedId = null;

  document.addEventListener('click', async event => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      try {
        await navigator.clipboard.writeText(copy.dataset.copy);
        gfToast('Copié.', 'success');
      } catch {
        gfToast('Copie impossible dans ce navigateur.', 'warning');
      }
      return;
    }

    const received = event.target.closest('[data-py-received]');
    if (received) {
      receivedId = received.dataset.id;
      $('pyReceivedTitle').textContent = `Paiement reçu : ${received.dataset.numero}`;
      $('pyRecuRef').value = received.dataset.communication;
      $('pyReceivedError').textContent = '';
      gfModal.open(receivedModal, { focus: '#pyRecuDate' });
      return;
    }

    const action = event.target.closest('[data-py-action]');
    if (!action) return;
    const name = action.dataset.pyAction;
    if (CONFIRMS[name] && !await gfConfirm({ ...CONFIRMS[name], message: action.dataset.confirmText })) return;
    try {
      await gfApi(`${base}/${action.dataset.id}/${name}`, { method: 'POST' });
      reloadWith(name);
    } catch (err) {
      gfToast(err.message, 'error');
    }
  });

  $('pyReceivedForm').addEventListener('submit', event => {
    event.preventDefault();
    $('pyReceivedError').textContent = '';
    gfApi.busy($('pyReceivedSave'), async () => {
      try {
        await gfApi(`${base}/${receivedId}/recu`, { method: 'POST', json: { date: $('pyRecuDate').value, reference: $('pyRecuRef').value } });
        gfModal.close(receivedModal, { force: true });
        reloadWith('recu');
      } catch (err) {
        $('pyReceivedError').textContent = err.message;
      }
    });
  });
})();
