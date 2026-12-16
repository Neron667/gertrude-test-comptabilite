/* Choix de la boîte mail. gfMailApi et gfMailUrl ajoutent la boîte à chaque requête : elle n'est pas
   portée par la session, pour que deux onglets restent indépendants. Événement gf:mail-account au changement. */
(function () {
  'use strict';

  const STORE_KEY = 'gf-mail-compte';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = name => `<svg class="ic" aria-hidden="true"><use href="#${name}"/></svg>`;

  let accounts = window.gfMailComptes.map(account => ({ nonLus: 0, joignable: true, ...account }));
  const wanted = () => {
    const query = new URLSearchParams(location.search).get('compte');
    if (query !== null) return Number(query) || 0;
    if (/^#envoi/.test(location.hash)) return 0;
    try {
      return Number(localStorage.getItem(STORE_KEY)) || 0;
    } catch {
      return 0;
    }
  };
  const byId = id => accounts.find(account => account.id === id);
  let currentId = byId(wanted()) ? wanted() : 0;
  const remember = id => {
    try {
      localStorage.setItem(STORE_KEY, String(id));
    } catch { /* Le choix vaut alors pour cette page seulement */ }
  };
  remember(currentId);

  const gfMailUrl = url => (currentId ? `${url}${url.includes('?') ? '&' : '?'}compte=${currentId}` : url);
  window.gfMailUrl = gfMailUrl;
  window.gfMailApi = (url, options) => gfApi(gfMailUrl(url), options);

  function renderSelect() {
    $('mailAccount').innerHTML = accounts.map(account => {
      const state = account.joignable === false ? ' (injoignable)' : (account.nonLus ? ` (${account.nonLus})` : '');
      return `<option value="${account.id}">${esc(account.adresse)}${state}</option>`;
    }).join('');
    $('mailAccount').value = String(currentId);
    const total = accounts.reduce((sum, account) => sum + (account.nonLus || 0), 0);
    const badge = $('adminMailCount');
    if (badge) {
      badge.textContent = total;
      badge.hidden = !total;
    }
  }

  function switchTo(id) {
    currentId = id;
    remember(id);
    renderSelect();
    document.dispatchEvent(new CustomEvent('gf:mail-account'));
  }

  async function refresh() {
    accounts = await gfApi('/admin/mail/api/comptes');
    if (!byId(currentId)) return switchTo(0);
    renderSelect();
  }

  window.gfMailAccount = {
    current: () => byId(currentId) || accounts[0],
    list: () => accounts,
    refresh,
  };

  $('mailAccount').addEventListener('change', event => {
    // Annuler un envoi rouvre son message : il doit rester dans la boîte qui l'envoie.
    if (window.gfMailCompose.hasPending()) {
      event.target.value = String(currentId);
      return gfToast('Un envoi est en attente : annuler ou envoyer avant de changer de boîte.', 'warning');
    }
    switchTo(Number(event.target.value) || 0);
  });

  const modal = $('mailAccountsModal');
  let editing = null;

  function resetForm() {
    editing = null;
    $('maFormTitle').textContent = 'Ajouter une boîte';
    $('maAdresseField').hidden = false;
    $('maAdresse').value = '';
    $('maNom').value = '';
    $('maPass').value = '';
    $('maPassLabel').textContent = 'Mot de passe de la boîte';
    $('maSave').textContent = 'Ajouter';
    $('maCancel').hidden = true;
    $('maError').textContent = '';
  }

  function renderList() {
    $('maList').innerHTML = accounts.map(account => `<li>
      <span class="ma-email">${esc(account.adresse)}<small>${esc(account.nom)}${account.principal ? ', boîte principale' : ''}${account.joignable === false ? ', injoignable' : ''}</small></span>
      ${account.principal ? '' : `
        <button type="button" class="admin-icon-btn" data-ma-edit="${account.id}" aria-label="Modifier ${esc(account.adresse)}" title="Modifier">${icon('i-pencil')}</button>
        <button type="button" class="admin-icon-btn" data-ma-remove="${account.id}" aria-label="Retirer ${esc(account.adresse)}" title="Retirer">${icon('i-trash-2')}</button>`}
    </li>`).join('');
  }

  $('mailAccountsManage').addEventListener('click', () => {
    resetForm();
    renderList();
    gfModal.open(modal, { focus: '#maAdresse' });
  });
  $('maCancel').addEventListener('click', resetForm);

  $('maList').addEventListener('click', async event => {
    const edit = event.target.closest('[data-ma-edit]');
    const remove = event.target.closest('[data-ma-remove]');
    const account = byId(Number((edit && edit.dataset.maEdit) || (remove && remove.dataset.maRemove)));
    if (!account) return;
    if (edit) {
      editing = account.id;
      $('maFormTitle').textContent = `Modifier ${account.adresse}`;
      $('maAdresseField').hidden = true;
      $('maNom').value = account.nom;
      $('maPass').value = '';
      $('maPassLabel').textContent = 'Nouveau mot de passe (facultatif)';
      $('maSave').textContent = 'Enregistrer';
      $('maCancel').hidden = false;
      $('maError').textContent = '';
      $('maNom').focus();
      return;
    }
    const confirmed = await gfConfirm({
      title: `Retirer ${account.adresse} ?`,
      message: 'Les emails restent sur le serveur. Le mot de passe, le suivi et les couleurs de cette boîte sont supprimés du panel.',
      confirmLabel: 'Retirer', danger: true,
    });
    if (!confirmed) return;
    try {
      await gfApi(`/admin/mail/api/comptes/${account.id}/supprimer`, { method: 'POST' });
      gfToast('Boîte retirée.', 'success');
      resetForm();
      await refresh();
      renderList();
    } catch (err) {
      gfToast(err.message, 'error');
    }
  });

  $('maForm').addEventListener('submit', event => {
    event.preventDefault();
    gfApi.busy($('maSave'), async () => {
      try {
        $('maError').textContent = '';
        if (editing) {
          await gfApi(`/admin/mail/api/comptes/${editing}`, { method: 'POST', json: { nom: $('maNom').value, motDePasse: $('maPass').value } });
          gfToast('Boîte modifiée.', 'success');
        } else {
          await gfApi('/admin/mail/api/comptes', { method: 'POST', json: { adresse: $('maAdresse').value, nom: $('maNom').value, motDePasse: $('maPass').value } });
          gfToast('Boîte ajoutée.', 'success');
        }
        resetForm();
        await refresh();
        renderList();
      } catch (err) {
        $('maError').textContent = err.message;
      }
    });
  });

  renderSelect();
})();
