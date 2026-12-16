(function () {
  'use strict';

  const MESSAGES = {
    saved: 'Fiche enregistrée.',
    logged: 'Action ajoutée au journal.',
    sent: 'Email envoyé.',
    failed: 'Email non envoyé. L\'échec figure dans le journal.',
  };
  const POLL_MS = 20000;

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);
  const page = $('sfPage');
  const base = `/admin/sponsors/${page.dataset.id}`;
  const version = Number(page.dataset.version);

  const flash = new URLSearchParams(location.search).get('ok');
  if (MESSAGES[flash]) {
    gfToast(MESSAGES[flash], flash === 'failed' ? 'error' : 'success');
    history.replaceState(null, '', location.pathname);
  }
  const reloadWith = code => { location.href = `${location.pathname}?ok=${code}`; };

  // L'édition affichée accompagne chaque enregistrement : le serveur refuse si elle a changé depuis
  const save = fields => gfApi(base, { method: 'POST', json: { ...fields, version, edition_id: page.dataset.edition } });

  $('sfFollow').addEventListener('submit', event => {
    event.preventDefault();
    gfApi.busy($('sfFollowSave'), async () => {
      try {
        await save(Object.fromEntries(new FormData(event.target)));
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  });

  const addToEdition = $('sfAddEdition');
  if (addToEdition) {
    addToEdition.addEventListener('click', () => gfApi.busy(addToEdition, async () => {
      try {
        await gfApi(`${base}/edition`, { method: 'POST', json: { version } });
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    }));
  }

  const take = $('sfTake');
  if (take) {
    take.addEventListener('click', () => gfApi.busy(take, async () => {
      try {
        await save({ responsable_id: page.dataset.me });
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    }));
  }

  $('sfLog').addEventListener('submit', event => {
    event.preventDefault();
    gfApi.busy($('sfLogSave'), async () => {
      try {
        await gfApi(`${base}/activites`, { method: 'POST', json: { type: $('sfLogType').value, detail: $('sfLogText').value } });
        reloadWith('logged');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  });

  function bindModal(modal, opener, focus, onOpen) {
    modal.querySelectorAll('[data-sf-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(modal)));
    $(opener).addEventListener('click', () => {
      onOpen();
      gfModal.open(modal, { focus, guard: 'Les modifications seront perdues.' });
    });
  }

  const editModal = $('sfEditModal');
  const editError = $('sfEditError');
  bindModal(editModal, 'sfEdit', '#sfNom', () => { editError.textContent = ''; });
  $('sfEditForm').addEventListener('submit', event => {
    event.preventDefault();
    editError.textContent = '';
    gfApi.busy($('sfEditSave'), async () => {
      try {
        await save(Object.fromEntries(new FormData(event.target)));
        gfModal.close(editModal, { force: true });
        reloadWith('saved');
      } catch (err) {
        editError.textContent = err.message;
      }
    });
  });

  const mailModal = $('sfMailModal');
  const mailError = $('sfMailError');
  bindModal(mailModal, 'sfWrite', '#sfMailSubject', () => {
    mailError.textContent = '';
    if (!$('sfMailTo').value) $('sfMailTo').value = page.dataset.email || '';
  });

  async function sendMail(confirme) {
    const result = await gfApi(`${base}/email`, {
      method: 'POST',
      json: { to: $('sfMailTo').value, sujet: $('sfMailSubject').value, corps: $('sfMailBody').value, confirme },
    });
    if (!result.needsConfirm) return true;
    const proceed = await gfConfirm({
      title: 'Envoyer quand même ?',
      message: result.warning,
      confirmLabel: 'Envoyer',
      cancelLabel: 'Annuler',
    });
    return proceed ? sendMail(true) : false;
  }

  $('sfMailForm').addEventListener('submit', event => {
    event.preventDefault();
    mailError.textContent = '';
    gfApi.busy($('sfMailSend'), async () => {
      try {
        if (!await sendMail(false)) return;
        gfModal.close(mailModal, { force: true });
        reloadWith('sent');
      } catch (err) {
        mailError.textContent = err.message;
      }
    });
  });

  const siteModal = $('sfSiteModal');
  const siteError = $('sfSiteError');
  bindModal(siteModal, 'sfSiteEdit', '#sfSiteSince', () => {
    siteError.textContent = '';
    gfFileField.clear($('sfSiteLogo'));
  });
  $('sfSiteForm').addEventListener('submit', event => {
    event.preventDefault();
    siteError.textContent = '';
    const body = new FormData(event.target);
    body.set('version', version);
    gfApi.busy($('sfSiteSave'), async () => {
      try {
        await gfApi(`${base}/site`, { method: 'POST', body });
        gfModal.close(siteModal, { force: true });
        reloadWith('saved');
      } catch (err) {
        siteError.textContent = err.message;
      }
    });
  });

  const toggle = $('sfSiteToggle');
  if (toggle) {
    toggle.addEventListener('click', () => gfApi.busy(toggle, async () => {
      try {
        await gfApi(`${base}/site/visibilite`, { method: 'POST', json: { version } });
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    }));
  }

  const removeFromSite = $('sfSiteRemove');
  if (removeFromSite) {
    removeFromSite.addEventListener('click', async () => {
      const confirmed = await gfConfirm({
        title: 'Retirer du site ?',
        message: `Le logo et le texte de « ${removeFromSite.dataset.nom} » sont retirés du site. La fiche et son journal sont conservés.`,
        confirmLabel: 'Retirer',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await gfApi(`${base}/site/retirer`, { method: 'POST', json: { version } });
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  }

  const del = $('sfDelete');
  if (del) {
    del.addEventListener('click', async () => {
      const confirmed = await gfConfirm({
        title: 'Supprimer cette fiche ?',
        message: `« ${del.dataset.nom} » et son journal seront supprimés.`,
        confirmLabel: 'Supprimer',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await gfApi(`${base}/delete`, { method: 'POST' });
        location.href = '/admin/sponsors';
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  }

  // Signale le travail d'une autre personne sans recharger : une saisie en cours serait perdue.
  const knownActivity = Number(page.dataset.activity);
  const banner = $('sfUpdated');
  $('sfReload').addEventListener('click', () => location.reload());

  async function poll() {
    if (document.hidden || !banner.hidden) return;
    try {
      const state = await gfApi(`${base}/etat`);
      if (state.version !== version || state.activityId !== knownActivity) {
        $('sfUpdatedText').textContent = `Fiche mise à jour${state.by ? ` par ${state.by}` : ''}.`;
        banner.hidden = false;
      }
    } catch { /* Sans réseau, la fiche affichée reste consultable */ }
  }
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', poll);
})();
