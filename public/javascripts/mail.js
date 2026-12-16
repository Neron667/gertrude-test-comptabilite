(function () {
  'use strict';

  const POLL_MS = 60000;
  const QUOTE_MAX = 8000;

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const app = $('mailApp');

  const imagesByDefault = () => window.gfMailPrefs.images === 'toujours';
  const state = { folder: 'INBOX', vue: null, page: 1, q: '', total: 0, perPage: 50, folders: [], items: [], message: null, darkOverride: null };

  // Les messages suivent le thème de la page, sauf bascule sur la conversation ouverte.
  const pageDark = () => document.documentElement.getAttribute('data-theme') === 'dark';
  const readsDark = () => (state.darkOverride === null ? pageDark() : state.darkOverride);

  // Thème de la messagerie (réglage « sombre ») : imposé à la page, ou celui mémorisé par le panel.
  function applyMailTheme() {
    const lock = { toujours: 'dark', jamais: 'light' }[window.gfMailPrefs.sombre] || null;
    window.gfThemeLock = lock;
    let theme = lock;
    if (!theme) {
      try { theme = localStorage.getItem('admin-theme') === 'dark' ? 'dark' : 'light'; } catch (e) { theme = 'light'; }
    }
    if (window.gfTheme) window.gfTheme.apply(theme === 'dark');
    else document.documentElement.setAttribute('data-theme', theme);
  }
  const isSingle = () => app.classList.contains('is-single');

  const parts = iso => new Date(iso);
  function shortDate(iso) {
    const date = parts(iso);
    const sameDay = date.toDateString() === new Date().toDateString();
    return sameDay
      ? date.toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  const longDate = iso => parts(iso).toLocaleString('fr-BE', { dateStyle: 'long', timeStyle: 'short' });
  const person = item => (item && (item.name ? `${item.name} <${item.address}>` : item.address)) || '';
  const people = list => (list || []).map(person).join(', ');
  const currentFolder = () => state.folders.find(folder => folder.path === state.folder);

  const folderTree = gfMailFolders({
    current: () => (state.vue ? '' : state.folder),
    select: selectFolder,
    relocated(from, to, delimiter) {
      const moved = path => (path === from || path.startsWith(`${from}${delimiter}`) ? `${to}${path.slice(from.length)}` : path);
      state.folder = moved(state.folder);
      if (state.message) {
        state.message.dossier = moved(state.message.dossier);
        state.message.messages.forEach(message => { message.dossier = moved(message.dossier); });
      }
    },
    emptied(folder) {
      if (state.message && state.message.dossier === folder.path) closeMessage();
    },
    changed: () => refreshAll(),
    dropMessage: (uid, target) => moveConversation(membersOfItem(uid), target),
  });

  const triage = gfMailTriage({
    vue: () => state.vue,
    openVue: selectVue,
    message: () => state.message,
    edited: () => loadMessages(),
    refreshed: () => { if (state.items.length) renderList(); },
  });

  const thread = gfMailThread({
    images: imagesByDefault,
    dark: readsDark,
    reply: (message, mode) => gfMailCompose.open(replyValues(message, mode)),
    remove: message => removeOne(message),
  });

  const isCampaignView = () => Boolean(state.vue && state.vue.envois);
  const bulk = gfMailCampaigns({
    active: isCampaignView,
    closeMessage,
    reload: () => loadMessages(),
    list: () => renderList(),
  });

  const isLaterView = () => Boolean(state.vue && state.vue.differes);
  const later = gfMailDiffere.view({
    active: isLaterView,
    closeMessage,
    reload: () => loadMessages(),
    list: () => renderList(),
  });

  function renderFolders() {
    folderTree.render(state.folders);
    bulk.renderNav();
    later.renderNav();
  }

  async function loadFolders() {
    const account = gfMailAccount.current().id;
    const { dossiers } = await gfMailApi('/admin/mail/api/dossiers');
    if (account !== gfMailAccount.current().id) return;
    state.folders = dossiers;
    // Dossier supprimé ou renommé depuis un autre poste : retour aux messages reçus.
    if (!currentFolder() || !currentFolder().selectable) {
      const inbox = dossiers.find(folder => folder.role === 'inbox') || dossiers[0];
      if (inbox) Object.assign(state, state.vue ? { folder: inbox.path } : { folder: inbox.path, page: 1, q: '' });
    }
    if (state.message && !dossiers.some(folder => folder.path === state.message.dossier)) closeMessage();
    renderFolders();
  }

  /* Le nombre d'éléments est annoncé dans une région dédiée, seulement quand il change :
     le sondage régulier ne doit pas faire relire la liste */
  let lastListStatus = '';
  function announceList(text) {
    if (text === lastListStatus) return;
    lastListStatus = text;
    $('mailListStatus').textContent = text;
  }
  const countLabel = (n, one, many) => `${n.toLocaleString('fr-BE')} ${n > 1 ? many : one}`;

  function renderList() {
    const folder = currentFolder();
    const folderLabel = state.vue ? triage.vueLabel(state.vue) : (folder ? folderTree.pathLabel(folder.path) : '');
    $('mailFolderName').textContent = state.q ? `Recherche : ${state.q}` : folderLabel;
    $('mailFolderName').title = folderLabel;
    $('mailExportSubs').hidden = !isCampaignView();
    $('mailEmptyFolder').hidden = state.vue || state.q || !folder || !['trash', 'junk'].includes(folder.role) || !state.total;
    const start = state.total ? (state.page - 1) * state.perPage + 1 : 0;
    const end = Math.min(state.page * state.perPage, state.total);
    $('mailRange').textContent = state.total ? `${start}-${end} sur ${state.total}` : '';
    $('mailPrev').disabled = state.page <= 1;
    $('mailNext').disabled = end >= state.total;
    const showRecipient = !state.vue && folder && (folder.role === 'sent' || folder.role === 'drafts');
    if (isLaterView()) {
      $('mailItems').innerHTML = state.items.length ? state.items.map(later.itemHtml).join('') : '<li class="mail-none">Aucun message en attente.</li>';
      announceList(state.total ? countLabel(state.total, 'message en attente', 'messages en attente') : 'Aucun message en attente');
      return;
    }
    if (isCampaignView()) {
      $('mailItems').innerHTML = state.items.length ? state.items.map(bulk.itemHtml).join('') : '<li class="mail-none">Aucun envoi.</li>';
      announceList(state.total ? countLabel(state.total, 'envoi', 'envois') : 'Aucun envoi');
      return;
    }
    announceList(`${$('mailFolderName').textContent} : ${state.total ? countLabel(state.total, 'message', 'messages') : 'aucun message'}`);
    const hasPinned = state.items.some(item => item.epingle);
    const sectionBefore = (item, index) => {
      if (!hasPinned) return '';
      if (index === 0 && item.epingle) return '<li class="mail-section">Épinglés</li>';
      if (!item.epingle && (index === 0 || state.items[index - 1].epingle)) return '<li class="mail-section">Autres messages</li>';
      return '';
    };
    $('mailItems').innerHTML = state.items.length ? state.items.map((item, index) => `${sectionBefore(item, index)}
      <li><div role="button" tabindex="0"${state.vue ? '' : ' draggable="true"'} class="mail-item${item.lu ? '' : ' is-unread'}${item.epingle ? ' is-pinned' : ''}${state.message && state.message.cles.includes(item.cle) ? ' is-on' : ''}" data-uid="${item.uid}" data-cle="${esc(item.cle)}">
        <span class="mail-item-top">
          <span class="mail-item-from">${esc(showRecipient ? (item.a || 'Sans destinataire') : ((item.participants || []).join(', ') || item.de.name || item.de.address || 'Expéditeur inconnu'))}${item.nombre > 1 ? `<span class="mail-count">${item.nombre}</span>` : ''}</span>
          <span class="mail-item-date">${item.epingle ? '<svg class="ic mail-pin-mark" aria-label="Épinglé" role="img"><use href="#i-pin"/></svg>' : ''}${esc(shortDate(item.date))}</span>
        </span>
        <span class="mail-item-subject">${esc(item.sujet)}</span>
        ${triage.itemBadges(item.gestion)}
        <span class="mail-item-marks">${[item.repondu ? 'Répondu' : '', item.suivi ? 'Suivi' : '', item.pieceJointe ? 'Pièce jointe' : ''].filter(Boolean).map(mark => `<i>${mark}</i>`).join('')}</span>
      </div></li>`).join('') : '<li class="mail-none">Aucun message.</li>';
  }

  // Une réponse lente ne doit pas écraser un dossier ouvert entre-temps : les UID ne valent que dans leur dossier.
  let listRequest = 0;
  async function loadMessages() {
    const request = ++listRequest;
    const data = isLaterView()
      ? await gfMailApi('/admin/mail/api/differes').then(({ items }) => ({ items, total: items.length, perPage: Math.max(items.length, 1) }))
      : isCampaignView()
      ? await gfMailApi(`/admin/mail/api/envois?${new URLSearchParams({ page: state.page })}`)
      : state.vue
      ? await gfMailApi(`/admin/mail/api/gestion/messages?${new URLSearchParams({ ...state.vue, page: state.page })}`)
      : await gfMailApi(`/admin/mail/api/messages?${new URLSearchParams({ dossier: state.folder, page: state.page, q: state.q })}`);
    if (request !== listRequest) return;
    // La dernière page vient de se vider : retour à celle qui existe encore.
    if (!data.items.length && data.total && state.page > 1) {
      state.page = Math.ceil(data.total / data.perPage);
      return loadMessages();
    }
    Object.assign(state, { items: data.items, total: data.total, perPage: data.perPage });
    renderList();
    if (isCampaignView()) bulk.track(data.items);
  }

  function showError(err) {
    gfToast(err.message, 'error');
  }

  // Le message d'ancrage sert aux requêtes de la conversation : de préférence dans le dossier affiché.
  function asConversation(conversation, dossier, uid) {
    const inFolder = conversation.messages.filter(message => message.dossier === dossier);
    const anchor = inFolder[inFolder.length - 1] || conversation.messages[conversation.messages.length - 1] || { dossier, uid };
    return Object.assign(conversation, { dossier: anchor.dossier, uid: anchor.uid, cle: (conversation.gestion || {}).cle || anchor.cle });
  }

  function showConversation(conversation) {
    bulk.hide();
    later.hide();
    $('mailEmpty').hidden = true;
    $('mailMessage').hidden = false;
    app.classList.add('is-reading');
    $('mailSubject').textContent = conversation.sujet;
    $('mailThreadCount').textContent = conversation.messages.length > 1 ? `${conversation.messages.length} messages` : '';
    $('mailFlag').textContent = conversation.messages.some(message => message.suivi) ? 'Ne plus suivre' : 'Suivre';
    $('mailPin').setAttribute('aria-pressed', String(Boolean(conversation.epingle)));
    $('mailPinLabel').textContent = conversation.epingle ? 'Désépingler' : 'Épingler';
    renderDarkButton();
    triage.renderMessage(conversation);
  }

  function renderDarkButton() {
    const dark = readsDark();
    const label = dark ? 'Afficher le message en clair' : 'Afficher le message en sombre';
    const button = $('mailDark');
    button.setAttribute('aria-pressed', String(dark));
    button.setAttribute('aria-label', label);
    button.title = label;
    button.querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
  }

  let openRequest = 0;
  async function openMessage(uid, dossier = state.folder) {
    const request = ++openRequest;
    const folder = state.folders.find(item => item.path === dossier);
    if (folder && folder.role === 'drafts') {
      const draft = await gfMailApi(`/admin/mail/api/messages/${uid}?${new URLSearchParams({ dossier })}`);
      if (request === openRequest) gfMailCompose.open(draftValues(draft, dossier));
      return;
    }
    const conversation = await gfMailApi(`/admin/mail/api/conversation?${new URLSearchParams({ dossier, uid })}`);
    if (request !== openRequest) return;
    if (isSingle() && !state.message) listScroll = $('mailItems').scrollTop;
    state.darkOverride = null;
    state.message = asConversation(conversation, dossier, uid);
    showConversation(state.message);
    thread.open(state.message);
    renderList();
    const unread = state.message.messages.filter(message => !message.lu && !message.expedie);
    if (unread.length && window.gfMailPrefs.marquerLu) {
      await Promise.all(unread.map(message => setMark(message, 'lu', true)));
      unread.forEach(message => { message.lu = true; });
      state.items.filter(item => state.message.cles.includes(item.cle)).forEach(item => { item.lu = true; });
      await loadFolders();
      renderList();
    }
  }

  // Une réponse peut arriver ou partir pendant la lecture : elle rejoint la conversation ouverte.
  async function reloadConversation() {
    const current = state.message;
    if (!current) return;
    const request = openRequest;
    const anchors = [{ dossier: current.dossier, uid: current.uid }, ...current.messages.slice().reverse()];
    for (const { dossier, uid } of anchors) {
      let fresh;
      try {
        fresh = await gfMailApi(`/admin/mail/api/conversation?${new URLSearchParams({ dossier, uid })}`);
      } catch {
        continue;
      }
      if (request !== openRequest || state.message !== current) return;
      const signature = conversation => conversation.messages.map(message => `${message.dossier}:${message.uid}`).join();
      if (signature(fresh) === signature(current)) {
        current.gestion = fresh.gestion;
        current.epingle = fresh.epingle;
        return showConversation(current);
      }
      state.message = asConversation(fresh, current.dossier, current.uid);
      showConversation(state.message);
      thread.open(state.message, current);
      return renderList();
    }
    if (request === openRequest) closeMessage();
  }

  // Le suivi garde un emplacement qui peut être périmé : le serveur le vérifie avant l'ouverture.
  async function openByKey(cle) {
    try {
      const found = await gfMailApi(`/admin/mail/api/gestion/localiser?${new URLSearchParams({ cle })}`);
      await openMessage(found.uid, found.dossier);
    } catch (err) {
      showError(err);
      await triage.load();
      await loadMessages();
    }
  }

  const setMark = (message, marque, valeur) => gfMailApi(`/admin/mail/api/messages/${message.uid}/marque`, { method: 'POST', json: { dossier: message.dossier, marque, valeur } });

  // En lecture à la place de la liste, le retour la retrouve là où elle était.
  let listScroll = 0;
  function closeMessage() {
    openRequest += 1;
    const wasOpen = state.message;
    const hadFocus = $('mailReader').contains(document.activeElement);
    state.message = null;
    state.darkOverride = null;
    thread.close();
    bulk.hide();
    later.hide();
    $('mailMessage').hidden = true;
    $('mailEmpty').hidden = false;
    app.classList.remove('is-reading');
    gfMailLayout.readerFull(false);
    if (wasOpen && isSingle()) {
      $('mailItems').scrollTop = listScroll;
      const item = $('mailItems').querySelector('.mail-item.is-on');
      if (item && hadFocus) item.focus({ preventScroll: true });
    }
  }

  async function refreshAll() {
    // Compteurs à part : une autre boîte injoignable ne doit pas retarder celle affichée.
    gfMailAccount.refresh().catch(() => {});
    await Promise.all([loadFolders(), triage.load(), bulk.loadCount(), later.loadCount()]);
    await loadMessages();
    await reloadConversation();
  }

  function selectVue(vue) {
    Object.assign(state, { vue, page: 1, q: '' });
    $('mailQuery').value = '';
    closeMessage();
    renderFolders();
    triage.renderQueues();
    loadMessages().catch(showError);
  }

  function selectFolder(path) {
    Object.assign(state, { folder: path, vue: null, page: 1, q: '' });
    $('mailQuery').value = '';
    closeMessage();
    renderFolders();
    triage.renderQueues();
    loadMessages().catch(showError);
  }

  $('mailItems').addEventListener('dragstart', event => {
    const button = event.target.closest('[data-uid]');
    if (button) folderTree.startDrag(event, Number(button.dataset.uid));
  });
  $('mailEmptyFolder').addEventListener('click', () => folderTree.empty(currentFolder()));

  const openItem = item => {
    if (isCampaignView()) return bulk.open(Number(item.dataset.uid)).catch(showError);
    if (isLaterView()) return later.open(Number(item.dataset.uid)).catch(showError);
    if (state.vue) return openByKey(item.dataset.cle);
    openMessage(Number(item.dataset.uid)).catch(showError);
  };
  $('mailItems').addEventListener('click', event => {
    const item = event.target.closest('[data-uid]');
    if (item) openItem(item);
  });
  // Élément non bouton : Firefox ne permet pas de faire glisser un <button>.
  $('mailItems').addEventListener('keydown', event => {
    const item = event.target.closest('[data-uid]');
    if (!item || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    openItem(item);
  });

  $('mailSearch').addEventListener('submit', event => {
    event.preventDefault();
    Object.assign(state, { q: $('mailQuery').value.trim(), vue: null, page: 1 });
    renderFolders();
    triage.renderQueues();
    loadMessages().catch(showError);
  });

  $('mailPrev').addEventListener('click', () => { state.page -= 1; loadMessages().catch(showError); });
  $('mailNext').addEventListener('click', () => { state.page += 1; loadMessages().catch(showError); });
  $('mailBack').addEventListener('click', closeMessage);

  // Conversation voisine dans la liste affichée : utile surtout en lecture plein écran.
  function neighbour(step) {
    const items = [...$('mailItems').querySelectorAll('[data-uid]')];
    const index = items.findIndex(item => item.classList.contains('is-on'));
    return index < 0 ? null : items[index + step] || null;
  }
  function updateNeighbours() {
    $('mailPrevMsg').disabled = !neighbour(-1);
    $('mailNextMsg').disabled = !neighbour(1);
  }
  new MutationObserver(updateNeighbours).observe($('mailItems'), { childList: true });
  $('mailPrevMsg').addEventListener('click', () => { const item = neighbour(-1); if (item) openItem(item); });
  $('mailNextMsg').addEventListener('click', () => { const item = neighbour(1); if (item) openItem(item); });

  const roleOfFolder = path => (state.folders.find(folder => folder.path === path) || {}).role || null;

  $('mailFlag').addEventListener('click', async () => {
    const { messages } = state.message;
    const flagged = messages.filter(message => message.suivi);
    const targets = flagged.length ? flagged : [messages[messages.length - 1]];
    try {
      await Promise.all(targets.map(message => setMark(message, 'suivi', !flagged.length)));
      targets.forEach(message => { message.suivi = !flagged.length; });
      showConversation(state.message);
      await loadMessages();
    } catch (err) { showError(err); }
  });

  $('mailPin').addEventListener('click', () => gfApi.busy($('mailPin'), async () => {
    const conversation = state.message;
    const valeur = !conversation.epingle;
    try {
      await gfMailApi(`/admin/mail/api/messages/${conversation.uid}/epingle`, { method: 'POST', json: { dossier: conversation.dossier, valeur } });
      conversation.epingle = valeur;
      if (state.message === conversation) showConversation(conversation);
      gfToast(valeur ? 'Conversation épinglée.' : 'Conversation désépinglée.', 'success');
      await loadMessages();
    } catch (err) { showError(err); }
  }));

  $('mailDark').addEventListener('click', () => {
    state.darkOverride = !readsDark();
    renderDarkButton();
    thread.refresh();
  });
  new MutationObserver(() => {
    if (!state.message || state.darkOverride !== null) return;
    renderDarkButton();
    thread.refresh();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // Échap revient à la liste ; le plein écran et les fenêtres ouvertes passent avant.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !isSingle() || !state.message || gfMailLayout.isReaderFull()) return;
    if (document.documentElement.classList.contains('gf-modal-lock') || document.querySelector('.gf-confirm-backdrop, .row-menu-list:not([hidden])')) return;
    event.preventDefault();
    closeMessage();
  }, true);

  $('mailUnread').addEventListener('click', async () => {
    const received = state.message.messages.filter(message => !message.expedie);
    const target = received[received.length - 1] || state.message.messages[state.message.messages.length - 1];
    try {
      await setMark(target, 'lu', false);
      closeMessage();
      await refreshAll();
    } catch (err) { showError(err); }
  });

  const membersOfItem = uid => (state.items.find(item => item.uid === uid) || { membres: [{ dossier: state.folder, uid }] }).membres;

  // Les copies envoyées restent dans Envoyés, comme l'attend qui les y cherche, sauf si la conversation n'a qu'elles.
  async function moveConversation(members, target, onMoved) {
    const movable = members.filter(member => !['sent', 'drafts'].includes(roleOfFolder(member.dossier)) && member.dossier !== target);
    const list = movable.length ? movable : members.filter(member => member.dossier !== target && roleOfFolder(member.dossier) !== 'drafts');
    for (const member of list) {
      await gfMailApi(`/admin/mail/api/messages/${member.uid}/deplacer`, { method: 'POST', json: { dossier: member.dossier, cible: target } });
    }
    if (onMoved) onMoved();
    gfToast(list.length > 1 ? `Conversation déplacée : ${list.length} messages.` : 'Message déplacé.', 'success');
    if (state.message && list.some(member => state.message.messages.some(message => message.dossier === member.dossier && message.uid === member.uid))) closeMessage();
    await refreshAll();
  }

  const NEW_FOLDER = 'gf:nouveau-dossier';
  const moveModal = $('mailMoveModal');
  const syncMoveTarget = () => {
    const creating = $('mailMoveTarget').value === NEW_FOLDER;
    $('mailMoveNewField').hidden = !creating;
    if (creating) $('mailMoveNew').focus();
  };
  $('mailMoveTarget').addEventListener('change', syncMoveTarget);
  $('mailMove').addEventListener('click', () => {
    $('mailMoveTarget').innerHTML = `${folderTree.moveOptions(state.message.dossier)}<option value="${NEW_FOLDER}">Nouveau dossier</option>`;
    $('mailMoveNew').value = '';
    $('mailMoveError').textContent = '';
    syncMoveTarget();
    gfModal.open(moveModal);
  });
  $('mailMoveForm').addEventListener('submit', event => {
    event.preventDefault();
    gfApi.busy($('mailMoveSave'), async () => {
      try {
        let target = $('mailMoveTarget').value;
        if (target === NEW_FOLDER) target = (await gfMailApi('/admin/mail/api/dossiers', { method: 'POST', json: { nom: $('mailMoveNew').value } })).path;
        await moveConversation(state.message.messages, target, () => gfModal.close(moveModal, { force: true }));
      } catch (err) { $('mailMoveError').textContent = err.message; }
    });
  });

  const deleteRequest = (message, definitive) => gfMailApi(`/admin/mail/api/messages/${message.uid}/supprimer`, { method: 'POST', json: { dossier: message.dossier, definitif: definitive } });

  $('mailDelete').addEventListener('click', async () => {
    const { messages } = state.message;
    const definitive = roleOfFolder(state.message.dossier) === 'trash';
    const targets = definitive ? messages.filter(message => roleOfFolder(message.dossier) === 'trash') : messages.filter(message => roleOfFolder(message.dossier) !== 'drafts');
    if (definitive) {
      const confirmed = await gfConfirm({
        title: 'Supprimer définitivement ?',
        message: targets.length > 1 ? `${targets.length} messages seront effacés de la boîte mail.` : 'Ce message sera effacé de la boîte mail.',
        confirmLabel: 'Supprimer', danger: true,
      });
      if (!confirmed) return;
    }
    try {
      for (const message of targets) await deleteRequest(message, definitive);
      gfToast(definitive ? 'Supprimé.' : (targets.length > 1 ? `Conversation placée dans la corbeille : ${targets.length} messages.` : 'Message placé dans la corbeille.'), 'success');
      closeMessage();
      await refreshAll();
    } catch (err) { showError(err); }
  });

  async function removeOne(message) {
    const definitive = roleOfFolder(message.dossier) === 'trash';
    if (definitive) {
      const confirmed = await gfConfirm({ title: 'Supprimer définitivement ?', message: 'Ce message sera effacé de la boîte mail.', confirmLabel: 'Supprimer', danger: true });
      if (!confirmed) return;
    }
    await deleteRequest(message, definitive);
    gfToast(definitive ? 'Message supprimé.' : 'Message placé dans la corbeille.', 'success');
    await refreshAll();
  }

  function citationOf(message) {
    return `Le ${longDate(message.date)}, ${person(message.de)} a écrit :\n${(message.texte || '').slice(0, QUOTE_MAX)}`;
  }

  const prefixed = (prefix, subject) => (new RegExp(`^${prefix}`, 'i').test(subject) ? subject : `${prefix} ${subject}`);

  function replyValues(message, mode) {
    // Les réponses restent sobres : Classique si c'est le réglage, sinon la mise en page Message.
    const gabarit = window.gfMailPrefs.design === 'classique' ? 'classique' : 'simple';
    const base = { refDossier: message.dossier, refUid: message.uid, repondDossier: message.dossier, repondUid: message.uid, gabarit };
    if (mode === 'transferer') {
      const header = ['Message transféré', `De : ${person(message.de)}`, `Date : ${longDate(message.date)}`, `Objet : ${message.sujet}`, `À : ${people(message.a)}`].join('\n');
      return { ...base, mode: 'transferer', titreFenetre: 'Transférer', sujet: prefixed('Fwd:', message.sujet), citation: `${header}\n\n${(message.texte || '').slice(0, QUOTE_MAX)}`, pieces: message.pieces };
    }
    // Répondre à un message envoyé par la boîte revient à écrire de nouveau à ses destinataires.
    const ownAddress = window.gfMailAccount.current().adresse.toLowerCase();
    const fromSelf = (message.de.address || '').toLowerCase() === ownAddress;
    const sender = message.repondreA || message.de;
    const others = [...message.a, ...message.cc].map(item => item.address).filter(Boolean);
    if (fromSelf) {
      const recipients = message.a.map(item => item.address).filter(address => address && address.toLowerCase() !== ownAddress);
      return {
        ...base,
        mode: 'repondre',
        titreFenetre: mode === 'tous' ? 'Répondre à tous' : 'Répondre',
        a: recipients.join(', '),
        cc: mode === 'tous' ? message.cc.map(item => item.address).filter(Boolean).join(', ') : '',
        sujet: prefixed('Re:', message.sujet),
        citation: window.gfMailPrefs.citer ? citationOf(message) : '',
        inReplyTo: message.messageId || '',
        references: [...(message.references || []), message.messageId].filter(Boolean).join(' '),
      };
    }
    const self = address => address.toLowerCase() === ownAddress || address.toLowerCase() === (sender.address || '').toLowerCase();
    return {
      ...base,
      mode: 'repondre',
      titreFenetre: mode === 'tous' ? 'Répondre à tous' : 'Répondre',
      a: sender.address,
      cc: mode === 'tous' ? others.filter(address => !self(address)).join(', ') : '',
      sujet: prefixed('Re:', message.sujet),
      citation: window.gfMailPrefs.citer ? citationOf(message) : '',
      inReplyTo: message.messageId || '',
      references: [...(message.references || []), message.messageId].filter(Boolean).join(' '),
    };
  }

  // Un brouillon créé ailleurs n'a pas de source : son texte devient des paragraphes.
  function draftValues(message, dossier) {
    const source = message.brouillon || {};
    const plain = (message.texte || '').split(/\r?\n{2,}/).map(block => `<p>${esc(block).replace(/\r?\n/g, '<br>')}</p>`).join('');
    return {
      titreFenetre: 'Brouillon',
      a: message.a.map(item => item.address).join(', '),
      cc: message.cc.map(item => item.address).join(', '),
      cci: message.cci.map(item => item.address).join(', '),
      sujet: message.sujet === '(sans objet)' ? '' : message.sujet,
      corpsHtml: source.corps !== undefined ? source.corps : plain,
      citation: source.citation || '',
      gabarit: source.gabarit || message.gabarit,
      signature: source.signature,
      groupe: source.groupe || '',
      repondDossier: source.repondDossier || '',
      repondUid: source.repondUid || '',
      titre: source.titre || '',
      bouton: source.bouton || '',
      lien: source.lien || '',
      mode: source.mode || '',
      inReplyTo: source.inReplyTo || '',
      references: source.references || '',
      brouillonUid: message.uid,
      refDossier: dossier,
      refUid: message.uid,
      pieces: message.pieces,
    };
  }

  document.querySelectorAll('[data-mail-reply]').forEach(button => {
    button.addEventListener('click', async () => {
      try {
        gfMailCompose.open(replyValues(await thread.full(thread.last()), button.dataset.mailReply));
      } catch (err) { showError(err); }
    });
  });
  $('mailCompose').addEventListener('click', () => gfMailCompose.open());
  $('mailBulkCompose').addEventListener('click', () => gfMailCompose.openGroup());
  $('mailBulkView').addEventListener('click', () => selectVue({ envois: '1' }));
  $('mailLaterView').addEventListener('click', () => selectVue({ differes: '1' }));
  document.addEventListener('gf:mail-differe', event => {
    selectVue({ differes: '1' });
    later.open(event.detail.id).catch(showError);
    later.loadCount().catch(() => {});
  });
  document.addEventListener('gf:mail-campaign', event => {
    selectVue({ envois: '1' });
    bulk.open(event.detail.id).catch(showError);
    loadFolders().catch(() => {});
  });
  document.querySelectorAll('[data-mail-close]').forEach(button => {
    button.addEventListener('click', () => gfModal.close(button.closest('.gf-modal-backdrop')));
  });
  document.addEventListener('gf:mail-changed', () => refreshAll().catch(() => {}));
  document.addEventListener('gf:mail-prefs', () => {
    app.classList.toggle('is-single', window.gfMailPrefs.lecture === 'pleine');
    applyMailTheme();
    gfMailLayout.refresh();
    state.page = 1;
    loadMessages().catch(showError);
    if (state.message) openMessage(state.message.uid, state.message.dossier).catch(showError);
  });
  document.addEventListener('gf:mail-sent', () => {
    refreshAll().catch(() => {});
  });

  document.addEventListener('gf:mail-account', () => {
    Object.assign(state, { folder: 'INBOX', vue: null, page: 1, q: '', items: [], total: 0, folders: [] });
    $('mailQuery').value = '';
    closeMessage();
    renderList();
    refreshAll().catch(err => {
      $('mailItems').innerHTML = `<li class="mail-none">${esc(err.message)}</li>`;
    });
  });

  function openFromHash() {
    if (location.hash === '#envois') {
      history.replaceState(null, '', location.pathname);
      return selectVue({ envois: '1' });
    }
    const campaign = /^#envoi=(\d+)$/.exec(location.hash);
    if (campaign) {
      history.replaceState(null, '', location.pathname);
      selectVue({ envois: '1' });
      return bulk.open(Number(campaign[1])).catch(showError);
    }
    const pending = /^#differe=(\d+)$/.exec(location.hash);
    if (pending) {
      history.replaceState(null, '', location.pathname + location.search);
      selectVue({ differes: '1' });
      return later.open(Number(pending[1])).catch(showError);
    }
    const match = /^#message=(.+)$/.exec(location.hash);
    if (!match) return;
    history.replaceState(null, '', location.pathname);
    openByKey(decodeURIComponent(match[1]));
  }
  window.addEventListener('hashchange', openFromHash);

  refreshAll().then(openFromHash).catch(err => {
    $('mailItems').innerHTML = `<li class="mail-none">${esc(err.message)}</li>`;
  });
  setInterval(() => {
    if (!document.hidden && !state.q) refreshAll().catch(() => {});
  }, POLL_MS);
})();
