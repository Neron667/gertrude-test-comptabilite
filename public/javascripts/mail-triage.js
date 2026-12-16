/* Suivi des messages : files à gauche, statut, attribution et étiquettes sur le message.
   gfMailTriage({ vue, openVue, message, edited, refreshed }) */
(function () {
  'use strict';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = name => `<svg class="ic" aria-hidden="true"><use href="#${name}"/></svg>`;
  const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('');
  const sameVue = (a, b) => Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);
  const MANAGE = 'gf:gerer';

  window.gfMailTriage = function (hooks) {
    const $ = id => document.getElementById(id);
    const tagsModal = $('mailTagsModal');
    let meta = { statuts: [], tags: [], equipe: [], compteurs: {}, moi: null };
    let lastHtml = '';
    let editingTag = null;
    let tagColor = 'bleu';

    const statutOf = id => meta.statuts.find(statut => statut.id === id);

    function vueLabel(vue) {
      if (vue.envois) return 'Envois groupés';
      if (vue.differes) return 'En attente';
      if (vue.assigne === 'moi') return 'Mes messages suivis';
      if (vue.statut) return (statutOf(vue.statut) || {}).nom || '';
      if (vue.tag) return (meta.tags.find(tag => String(tag.id) === String(vue.tag)) || {}).nom || '';
      return '';
    }

    function queueRow(vue, content, count) {
      const on = sameVue(hooks.vue(), vue);
      return `<li><div class="mail-folder${on ? ' is-on' : ''}">
        <span class="mail-folder-spacer"></span>
        <button type="button" class="mail-folder-open" data-vue="${esc(JSON.stringify(vue))}"${on ? ' aria-current="true"' : ''}>
          ${content}${count ? `<span class="mail-folder-count">${count}</span>` : ''}
        </button>
      </div></li>`;
    }

    function renderQueues() {
      const counts = meta.compteurs;
      const html = `<div class="mail-tree-head"><span>Suivi</span></div>
        <ul>
          ${queueRow({ assigne: 'moi' }, `${icon('i-user-round')}<span class="mail-folder-name">Mes messages suivis</span>`, counts.moi)}
          ${meta.statuts.map(statut => queueRow({ statut: statut.id }, `<span class="mail-queue-dot" data-statut="${statut.id}"></span><span class="mail-folder-name">${esc(statut.nom)}</span>`, counts[statut.id])).join('')}
        </ul>
        <div class="mail-tree-head"><span>Étiquettes</span><button type="button" class="admin-icon-btn" data-manage-tags aria-label="Gérer les étiquettes" title="Gérer les étiquettes">${icon('i-settings')}</button></div>
        ${meta.tags.length ? `<ul>${meta.tags.map(tag => queueRow({ tag: String(tag.id) }, `<span class="mail-queue-dot" data-color="${esc(tag.couleur)}"></span><span class="mail-folder-name">${esc(tag.nom)}</span>`, tag.messages)).join('')}</ul>` : '<p class="mail-tree-none">Aucune étiquette.</p>'}`;
      if (html !== lastHtml) {
        $('mailQueues').innerHTML = html;
        lastHtml = html;
      }
    }

    async function load() {
      const account = gfMailAccount.current().id;
      const fresh = await gfMailApi('/admin/mail/api/gestion/meta');
      if (account !== gfMailAccount.current().id) return;
      meta = fresh;
      renderQueues();
      hooks.refreshed();
      const message = hooks.message();
      // Le sondage ne referme pas une liste que la personne est en train de consulter.
      if (message && !$('mailTriage').contains(document.activeElement)) renderMessage(message);
    }

    function itemBadges(gestion) {
      if (!gestion) return '';
      const statut = statutOf(gestion.statut);
      const parts = [
        statut ? `<span class="badge badge-${statut.badge}">${esc(statut.nom)}</span>` : '',
        gestion.nouvelleReponse ? '<span class="badge badge-pending">Nouvelle réponse</span>' : '',
        ...gestion.tags.map(tag => `<span class="mail-chip" data-color="${esc(tag.couleur)}">${esc(tag.nom)}</span>`),
        gestion.assigne ? `<span class="mail-assignee" title="Attribué à ${esc(gestion.assigne.nom)}">${esc(initials(gestion.assigne.nom))}</span>` : '',
      ].filter(Boolean);
      return parts.length ? `<span class="mail-item-gestion">${parts.join('')}</span>` : '';
    }

    function renderMessage(message) {
      const gestion = message.gestion || { statut: null, assigne: null, tags: [] };
      $('mtStatut').innerHTML = `<option value="">Sans statut</option>${meta.statuts.map(statut => `<option value="${statut.id}">${esc(statut.nom)}</option>`).join('')}`;
      $('mtStatut').value = gestion.statut || '';
      // Une personne qui n'a plus accès reste affichée tant que le message lui est attribué.
      const team = gestion.assigne && !meta.equipe.some(person => person.id === gestion.assigne.id) ? [...meta.equipe, gestion.assigne] : meta.equipe;
      $('mtAssigne').innerHTML = `<option value="">Personne</option>${team.map(person => `<option value="${person.id}">${esc(person.nom)}${person.id === meta.moi ? ' (moi)' : ''}</option>`).join('')}`;
      $('mtAssigne').value = gestion.assigne ? String(gestion.assigne.id) : '';
      $('mtTags').innerHTML = gestion.tags.map(tag => `<span class="mail-chip" data-color="${esc(tag.couleur)}">${esc(tag.nom)}<button type="button" data-remove-tag="${tag.id}" aria-label="Retirer ${esc(tag.nom)}" title="Retirer">${icon('i-x')}</button></span>`).join('');
      const used = new Set(gestion.tags.map(tag => tag.id));
      $('mtTagAdd').innerHTML = `<option value="">Ajouter une étiquette</option>${meta.tags.filter(tag => !used.has(tag.id)).map(tag => `<option value="${tag.id}">${esc(tag.nom)}</option>`).join('')}<option value="${MANAGE}">Gérer les étiquettes</option>`;
      const by = $('mtBy');
      by.hidden = !gestion.modifiePar;
      if (gestion.modifiePar) by.textContent = `Modifié par ${gestion.modifiePar}, le ${new Date(gestion.modifieAt).toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short' })}`;
    }

    async function save(fields) {
      const message = hooks.message();
      if (!message) return;
      try {
        const { gestion } = await gfMailApi(`/admin/mail/api/messages/${message.uid}/gestion`, { method: 'POST', json: { dossier: message.dossier, ...fields } });
        message.gestion = gestion;
        await load();
        await hooks.edited(gestion);
      } catch (err) {
        gfToast(err.message, 'error');
        renderMessage(message);
      }
    }
    const currentTags = () => ((hooks.message() || {}).gestion || { tags: [] }).tags.map(tag => tag.id);

    $('mtStatut').addEventListener('change', event => save({ statut: event.target.value || null }));
    $('mtAssigne').addEventListener('change', event => save({ assigne: event.target.value ? Number(event.target.value) : null }));
    $('mtTagAdd').addEventListener('change', event => {
      const value = event.target.value;
      event.target.value = '';
      if (value === MANAGE) openTags();
      else if (value) save({ tags: [...currentTags(), Number(value)] });
    });
    $('mtTags').addEventListener('click', event => {
      const button = event.target.closest('[data-remove-tag]');
      if (button) save({ tags: currentTags().filter(id => id !== Number(button.dataset.removeTag)) });
    });

    $('mailQueues').addEventListener('click', event => {
      if (event.target.closest('[data-manage-tags]')) return openTags();
      const button = event.target.closest('[data-vue]');
      if (button) hooks.openVue(JSON.parse(button.dataset.vue));
    });

    function resetTagForm() {
      editingTag = null;
      tagColor = 'bleu';
      $('mtTagName').value = '';
      $('mtTagNameLabel').textContent = 'Nouvelle étiquette';
      $('mtTagSave').textContent = 'Ajouter';
      $('mtTagCancel').hidden = true;
      $('mtTagError').textContent = '';
      $('mtTagSwatches').innerHTML = gfMailFolders.swatches(tagColor);
    }

    function renderTagList() {
      $('mtTagList').innerHTML = meta.tags.map(tag => `<li>
        <span class="mail-chip" data-color="${esc(tag.couleur)}">${esc(tag.nom)}</span>
        <span class="text-muted">${tag.messages}</span>
        <button type="button" class="admin-icon-btn" data-edit-tag="${tag.id}" aria-label="Modifier ${esc(tag.nom)}" title="Modifier">${icon('i-pencil')}</button>
        <button type="button" class="admin-icon-btn" data-delete-tag="${tag.id}" aria-label="Supprimer ${esc(tag.nom)}" title="Supprimer">${icon('i-trash-2')}</button>
      </li>`).join('');
    }

    function openTags() {
      resetTagForm();
      renderTagList();
      gfModal.open(tagsModal, { focus: '#mtTagName' });
    }

    $('mtTagSwatches').addEventListener('click', event => {
      const swatch = event.target.closest('[data-swatch]');
      if (!swatch) return;
      tagColor = swatch.dataset.swatch;
      $('mtTagSwatches').innerHTML = gfMailFolders.swatches(tagColor);
    });
    $('mtTagCancel').addEventListener('click', resetTagForm);

    $('mtTagForm').addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('mtTagSave'), async () => {
        try {
          const json = { nom: $('mtTagName').value, couleur: tagColor };
          await gfMailApi(`/admin/mail/api/gestion/tags${editingTag ? `/${editingTag}` : ''}`, { method: 'POST', json });
          resetTagForm();
          await load();
          renderTagList();
          await refreshOpenMessage();
        } catch (err) {
          $('mtTagError').textContent = err.message;
        }
      });
    });

    $('mtTagList').addEventListener('click', async event => {
      const edit = event.target.closest('[data-edit-tag]');
      const remove = event.target.closest('[data-delete-tag]');
      const tag = meta.tags.find(item => String(item.id) === (edit ? edit.dataset.editTag : remove && remove.dataset.deleteTag));
      if (!tag) return;
      if (edit) {
        editingTag = tag.id;
        tagColor = tag.couleur;
        $('mtTagName').value = tag.nom;
        $('mtTagNameLabel').textContent = 'Modifier l\'étiquette';
        $('mtTagSave').textContent = 'Enregistrer';
        $('mtTagCancel').hidden = false;
        $('mtTagSwatches').innerHTML = gfMailFolders.swatches(tagColor);
        $('mtTagName').focus();
        return;
      }
      const confirmed = await gfConfirm({
        title: `Supprimer ${tag.nom} ?`,
        message: tag.messages ? `Elle sera retirée de ${tag.messages} message${tag.messages > 1 ? 's' : ''}.` : 'Aucun message ne porte cette étiquette.',
        confirmLabel: 'Supprimer', danger: true,
      });
      if (!confirmed) return;
      try {
        await gfMailApi(`/admin/mail/api/gestion/tags/${tag.id}/supprimer`, { method: 'POST' });
        const vue = hooks.vue();
        await load();
        renderTagList();
        if (vue && String(vue.tag) === String(tag.id)) hooks.openVue({ statut: 'a_traiter' });
        else await refreshOpenMessage();
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });

    // Recharge le suivi du message ouvert : ses étiquettes viennent de changer de nom, de couleur ou d'existence.
    async function refreshOpenMessage() {
      const message = hooks.message();
      if (message) {
        const query = new URLSearchParams({ dossier: message.dossier, uid: message.uid });
        const fresh = await gfMailApi(`/admin/mail/api/conversation?${query}`);
        message.gestion = fresh.gestion;
        renderMessage(message);
      }
      await hooks.edited(message ? message.gestion : null);
    }

    return { load, vueLabel, renderQueues, itemBadges, renderMessage };
  };
})();
