/* Arborescence des dossiers de la messagerie : affichage, actions et dépôt de messages.
   gfMailFolders({ current, select, relocated, changed, dropMessage }) */
(function () {
  'use strict';

  const OPEN_KEY = 'gf-mail-dossiers-ouverts';
  const DRAG_TYPE = 'application/x-gf-mail';
  const EXPAND_DELAY_MS = 600;
  const ICONS = { inbox: 'i-inbox', drafts: 'i-file-pen', sent: 'i-send', archive: 'i-archive', junk: 'i-octagon-alert', trash: 'i-trash-2' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = name => `<svg class="ic" aria-hidden="true"><use href="#${name}"/></svg>`;
  const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`;

  function readOpen() {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY)) || []);
    } catch {
      return new Set();
    }
  }

  const COLORS = ['rouge', 'orange', 'jaune', 'vert', 'turquoise', 'bleu', 'violet', 'rose'];

  window.gfMailFolders = function (hooks) {
    const $ = id => document.getElementById(id);
    const nav = $('mailTree');
    const modal = $('mailFolderModal');
    const open = readOpen();
    let folders = [];
    let revealed = null;
    let dragUid = null;
    let expandTimer = null;
    let lastHtml = '';
    let lastOwnHtml = '';
    let colorTarget = null;
    let submitAction = null;

    const byPath = path => folders.find(folder => folder.path === path);
    const childrenOf = path => folders.filter(folder => folder.parent === path);
    const descendants = folder => {
      const children = childrenOf(folder.path);
      return children.concat(...children.map(descendants));
    };
    const ancestors = folder => {
      const parent = folder.parent && byPath(folder.parent);
      return parent ? [...ancestors(parent), parent] : [];
    };
    const pathLabel = path => {
      const folder = byPath(path);
      return folder ? [...ancestors(folder), folder].map(item => item.label).join(' / ') : '';
    };
    const colorOf = folder => folder.couleur || (folder.parent && byPath(folder.parent) ? colorOf(byPath(folder.parent)) : null);
    const saveOpen = () => {
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify([...open]));
      } catch { /* L'arborescence revient simplement fermée au prochain chargement */ }
    };

    function count(folder, isOpen) {
      if (folder.role === 'drafts') return folder.messages ? `<span class="mail-folder-count">${folder.messages}</span>` : '';
      const unseen = isOpen ? folder.unseen : descendants(folder).reduce((sum, item) => sum + item.unseen, folder.unseen);
      return unseen ? `<span class="mail-folder-count is-unread" title="${plural(unseen, 'non lu')}">${unseen}</span>` : '';
    }

    function menu(folder) {
      const items = [];
      if (!folder.role) items.push('<button type="button" data-action="sub">Nouveau sous-dossier</button>', '<button type="button" data-action="rename">Renommer</button>', '<button type="button" data-action="move">Déplacer</button>');
      items.push('<button type="button" data-action="color">Couleur</button>');
      if (folder.unseen && folder.selectable) items.push('<button type="button" data-action="read">Tout marquer comme lu</button>');
      if (['trash', 'junk'].includes(folder.role) && folder.messages) items.push(`<button type="button" class="row-menu-danger" data-action="empty">Vider ${folder.role === 'trash' ? 'la corbeille' : 'les indésirables'}</button>`);
      if (!folder.role) items.push('<button type="button" class="row-menu-danger" data-action="delete">Supprimer</button>');
      if (!items.length) return '';
      return `<div class="row-menu">
        <button type="button" class="admin-icon-btn" data-row-menu aria-haspopup="true" aria-expanded="false" aria-label="Actions du dossier ${esc(folder.label)}" title="Actions">${icon('i-ellipsis')}</button>
        <div class="row-menu-list" hidden>${items.join('')}</div>
      </div>`;
    }

    function row(folder, depth) {
      const children = childrenOf(folder.path);
      const isOpen = children.length && open.has(folder.path);
      const toggle = children.length
        ? `<button type="button" class="mail-folder-toggle" data-toggle aria-expanded="${isOpen ? 'true' : 'false'}" aria-label="${isOpen ? 'Replier' : 'Déplier'} ${esc(folder.label)}">${icon('i-chevron-right')}</button>`
        : '<span class="mail-folder-spacer"></span>';
      const on = folder.path === hooks.current();
      const color = colorOf(folder);
      return `<li>
        <div class="mail-folder${on ? ' is-on' : ''}" data-path="${esc(folder.path)}"${color ? ` data-color="${esc(color)}"` : ''} style="--depth:${depth}">
          ${toggle}
          <button type="button" class="mail-folder-open" data-open title="${esc(pathLabel(folder.path))}"${folder.selectable ? '' : ' disabled'}${on ? ' aria-current="true"' : ''}>
            ${icon(ICONS[folder.role] || 'i-folder')}<span class="mail-folder-name">${esc(folder.label)}</span>${count(folder, isOpen)}
          </button>
          ${menu(folder)}
        </div>
        ${isOpen ? `<ul>${children.map(child => row(child, depth + 1)).join('')}</ul>` : ''}
      </li>`;
    }

    function render(next) {
      folders = next;
      // On n'ouvre les parents qu'au changement de dossier, pour que la personne puisse les refermer.
      const current = byPath(hooks.current());
      if (current && current.path !== revealed) {
        revealed = current.path;
        ancestors(current).forEach(item => open.add(item.path));
      }
      const roots = folders.filter(folder => !folder.parent);
      const personal = roots.filter(folder => !folder.role);
      const html = `<ul>${roots.filter(folder => folder.role).map(folder => row(folder, 0)).join('')}</ul>`;
      const ownHtml = `<div class="mail-tree-head"><span>Dossiers</span><button type="button" class="admin-icon-btn" data-new aria-label="Nouveau dossier" title="Nouveau dossier">${icon('i-plus')}</button></div>
        ${personal.length ? `<ul>${personal.map(folder => row(folder, 0)).join('')}</ul>` : '<p class="mail-tree-none">Aucun dossier.</p>'}`;
      // Le sondage ne doit pas fermer un menu ouvert ni perdre le défilement quand rien n'a changé.
      if (html !== lastHtml) {
        $('mailFolders').innerHTML = html;
        lastHtml = html;
      }
      if (ownHtml !== lastOwnHtml) {
        $('mailOwnFolders').innerHTML = ownHtml;
        lastOwnHtml = ownHtml;
      }
    }

    function flatOptions(list, depth, exclude) {
      return list.filter(folder => !exclude(folder)).map(folder =>
        [{ folder, depth }, ...flatOptions(childrenOf(folder.path), depth + 1, exclude)]).flat();
    }
    const optionHtml = ({ folder, depth }, disabled) =>
      `<option value="${esc(folder.path)}"${disabled ? ' disabled' : ''}>${'   '.repeat(depth)}${esc(folder.label)}</option>`;

    const parentOptions = excluded => {
      const banned = excluded ? new Set([excluded.path, ...descendants(excluded).map(item => item.path)]) : new Set();
      const list = flatOptions(folders.filter(folder => !folder.parent && !folder.role), 0, folder => banned.has(folder.path));
      return `<option value="">Premier niveau</option>${list.map(entry => optionHtml(entry)).join('')}`;
    };

    function moveOptions(fromPath) {
      const roots = folders.filter(folder => !folder.parent && folder.role !== 'drafts');
      return flatOptions(roots, 0, () => false).map(entry => optionHtml(entry, !entry.folder.selectable || entry.folder.path === fromPath)).join('');
    }

    function showModal({ title, label, name, parent, excluded, withName, withParent, submit }) {
      $('mailFolderTitle').textContent = title;
      $('mailFolderSave').textContent = label;
      $('mailFolderError').textContent = '';
      $('mailFolderNameField').hidden = !withName;
      $('mailFolderParentField').hidden = !withParent;
      $('mailFolderInput').value = name || '';
      if (withParent) {
        $('mailFolderParent').innerHTML = parentOptions(excluded);
        $('mailFolderParent').value = parent || '';
      }
      submitAction = submit;
      gfModal.open(modal, { focus: withName ? '#mailFolderInput' : '#mailFolderParent' });
    }

    function remapOpen(from, to) {
      [...open].filter(path => path === from || path.startsWith(`${from}${byPath(from).delimiter}`)).forEach(path => {
        open.delete(path);
        open.add(`${to}${path.slice(from.length)}`);
      });
      saveOpen();
    }

    function relocated(folder, to) {
      remapOpen(folder.path, to);
      hooks.relocated(folder.path, to, folder.delimiter);
    }

    const post = (path, json) => gfMailApi(`/admin/mail/api/dossiers${path}`, { method: 'POST', json });

    function createFolder(parent) {
      showModal({
        title: 'Nouveau dossier', label: 'Créer', parent: parent ? parent.path : '', withName: true, withParent: true,
        async submit() {
          const parentPath = $('mailFolderParent').value;
          const { path } = await post('', { nom: $('mailFolderInput').value, parent: parentPath });
          if (parentPath) {
            open.add(parentPath);
            saveOpen();
          }
          gfToast('Dossier créé.', 'success');
          return path;
        },
      });
    }

    function renameFolder(folder) {
      showModal({
        title: 'Renommer le dossier', label: 'Renommer', name: folder.label, withName: true,
        async submit() {
          const { path } = await post('/renommer', { dossier: folder.path, nom: $('mailFolderInput').value });
          if (path !== folder.path) {
            relocated(folder, path);
            gfToast('Dossier renommé.', 'success');
          }
        },
      });
    }

    function moveFolder(folder) {
      showModal({
        title: `Déplacer ${folder.label}`, label: 'Déplacer', parent: folder.parent || '', excluded: folder, withParent: true,
        async submit() {
          const parentPath = $('mailFolderParent').value;
          const { path } = await post('/deplacer', { dossier: folder.path, parent: parentPath });
          if (path !== folder.path) {
            relocated(folder, path);
            if (parentPath) open.add(parentPath);
            saveOpen();
            gfToast('Dossier déplacé.', 'success');
          }
        },
      });
    }

    async function deleteFolder(folder) {
      const inner = descendants(folder);
      const total = inner.reduce((sum, item) => sum + item.messages, folder.messages);
      const lines = [
        inner.length ? `${plural(inner.length, 'sous-dossier')} ${inner.length > 1 ? 'seront supprimés' : 'sera supprimé'}.` : '',
        total ? `${plural(total, 'message')} ${total > 1 ? 'passeront' : 'passera'} dans la corbeille.` : 'Ce dossier est vide.',
      ].filter(Boolean);
      const confirmed = await gfConfirm({ title: `Supprimer ${folder.label} ?`, message: lines.join(' '), confirmLabel: 'Supprimer', danger: true });
      if (!confirmed) return;
      await post('/supprimer', { dossier: folder.path, confirme: true });
      gfToast('Dossier supprimé.', 'success');
      await hooks.changed();
    }

    async function emptyFolder(folder) {
      const confirmed = await gfConfirm({
        title: folder.role === 'trash' ? 'Vider la corbeille ?' : 'Vider les indésirables ?',
        message: `${plural(folder.messages, 'message')} ${folder.messages > 1 ? 'seront effacés' : 'sera effacé'} définitivement.`,
        confirmLabel: 'Vider', danger: true,
      });
      if (!confirmed) return;
      await post('/vider', { dossier: folder.path, definitif: true });
      gfToast(folder.role === 'trash' ? 'Corbeille vidée.' : 'Indésirables vidés.', 'success');
      hooks.emptied(folder);
      await hooks.changed();
    }

    async function markRead(folder) {
      await post('/tout-lu', { dossier: folder.path });
      await hooks.changed();
    }

    function pickColor(folder) {
      colorTarget = folder;
      $('mailColorTitle').textContent = `Couleur de ${folder.label}`;
      $('mailColorError').textContent = '';
      $('mailColorSwatches').innerHTML = gfMailFolders.swatches(folder.couleur);
      gfModal.open($('mailColorModal'));
    }

    async function saveColor(couleur) {
      try {
        await post('/couleur', { dossier: colorTarget.path, couleur });
        gfModal.close($('mailColorModal'), { force: true });
        await hooks.changed();
      } catch (err) {
        $('mailColorError').textContent = err.message;
      }
    }
    $('mailColorSwatches').addEventListener('click', event => {
      const swatch = event.target.closest('[data-swatch]');
      if (swatch) saveColor(swatch.dataset.swatch);
    });
    $('mailColorNone').addEventListener('click', () => saveColor(null));

    const ACTIONS = { color: pickColor, sub: createFolder, rename: renameFolder, move: moveFolder, delete: deleteFolder, empty: emptyFolder, read: markRead };

    nav.addEventListener('click', event => {
      if (event.target.closest('[data-new]')) return createFolder(null);
      const rowEl = event.target.closest('[data-path]');
      if (!rowEl) return;
      const folder = byPath(rowEl.dataset.path);
      if (!folder) return;
      const action = event.target.closest('[data-action]');
      if (action) {
        Promise.resolve(ACTIONS[action.dataset.action](folder)).catch(err => gfToast(err.message, 'error'));
      } else if (event.target.closest('[data-toggle]')) {
        if (open.has(folder.path)) open.delete(folder.path);
        else open.add(folder.path);
        saveOpen();
        render(folders);
      } else if (event.target.closest('[data-open]')) {
        hooks.select(folder.path);
      }
    });

    nav.addEventListener('contextmenu', event => {
      const trigger = event.target.closest('[data-path]')?.querySelector('[data-row-menu]');
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      trigger.click();
    });

    $('mailFolderForm').addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('mailFolderSave'), async () => {
        try {
          $('mailFolderError').textContent = '';
          await submitAction();
          gfModal.close(modal, { force: true });
          await hooks.changed();
        } catch (err) {
          $('mailFolderError').textContent = err.message;
        }
      });
    });

    function dropTarget(event) {
      if (dragUid === null) return null;
      const rowEl = event.target.closest('[data-path]');
      const folder = rowEl && byPath(rowEl.dataset.path);
      if (!folder || !folder.selectable || folder.role === 'drafts' || folder.path === hooks.current()) return null;
      return rowEl;
    }
    const clearDrop = () => {
      clearTimeout(expandTimer);
      expandTimer = null;
      nav.querySelectorAll('.is-drop').forEach(el => el.classList.remove('is-drop'));
    };

    nav.addEventListener('dragover', event => {
      const rowEl = dropTarget(event);
      if (!rowEl) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (rowEl.classList.contains('is-drop')) return;
      clearDrop();
      rowEl.classList.add('is-drop');
      const path = rowEl.dataset.path;
      if (childrenOf(path).length && !open.has(path)) {
        expandTimer = setTimeout(() => {
          open.add(path);
          saveOpen();
          render(folders);
          nav.querySelector(`[data-path="${CSS.escape(path)}"]`)?.classList.add('is-drop');
        }, EXPAND_DELAY_MS);
      }
    });
    nav.addEventListener('dragleave', event => {
      const rowEl = event.target.closest('[data-path]');
      if (rowEl && !rowEl.contains(event.relatedTarget)) clearDrop();
    });
    nav.addEventListener('drop', event => {
      const rowEl = dropTarget(event);
      clearDrop();
      if (!rowEl) return;
      event.preventDefault();
      Promise.resolve(hooks.dropMessage(dragUid, rowEl.dataset.path)).catch(err => gfToast(err.message, 'error'));
    });
    document.addEventListener('dragend', () => {
      dragUid = null;
      clearDrop();
      document.querySelectorAll('.mail-item.is-dragging').forEach(el => el.classList.remove('is-dragging'));
    });

    return {
      render,
      pathLabel,
      moveOptions,
      empty: folder => emptyFolder(folder).catch(err => gfToast(err.message, 'error')),
      startDrag(event, uid) {
        dragUid = uid;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(DRAG_TYPE, String(uid));
        event.target.closest('.mail-item')?.classList.add('is-dragging');
      },
    };
  };
  window.gfMailFolders.swatches = selected => COLORS.map(color =>
    `<button type="button" class="mail-swatch${color === selected ? ' is-on' : ''}" data-swatch="${color}" data-color="${color}" aria-label="${color}" aria-pressed="${color === selected}" title="${color}"></button>`).join('');
})();
