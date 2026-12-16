/* Fenêtre de rédaction de la messagerie. gfMailCompose.open(valeurs), événement gf:mail-changed au retour.
   valeurs : { titreFenetre, a, cc, cci, groupe, sujet, corpsHtml, citation, gabarit, titre, bouton, lien, mode,
               refDossier, refUid, inReplyTo, references, brouillonUid, pieces, differe }
   differe : { id, version, pieces } ouvre un message en attente (relecture ou programmé) pour le modifier :
   pas de brouillon automatique ni de pièce jointe, « Enregistrer » remplace « Envoyer ».
   Le menu du bouton Envoyer propose de programmer l'envoi ou de demander une relecture (gfMailDiffere.ask).
   Choisir un groupe dans « À » fait de ce message un envoi groupé : mêmes outils, envoi individuel à chacun.
   Le brouillon s'enregistre seul : fermer la fenêtre ne perd jamais rien.
   Fenêtre normale, plein écran (choix mémorisé dans ce navigateur) ou réduite en bas de l'écran pour
   consulter la boîte pendant la rédaction ; ouvrir un autre message range d'abord celui-ci dans Brouillons.
   L'envoi part après UNDO_SECONDS, dans ce navigateur : le message est d'abord enregistré en brouillon,
   donc quitter la page pendant le délai n'envoie rien et ne perd rien. */
(function () {
  'use strict';

  const AUTOSAVE_MS = 12000;
  const UNDO_SECONDS = 10;
  const PREVIEW_MS = 450;
  const MAX_BYTES = 10 * 1024 * 1024;
  const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  const ATTACHMENT_WORDS = /pi[eè]ces? jointes?|ci-joint|en annexe/i;

  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const size = bytes => (bytes < 1048576 ? `${Math.max(Math.round(bytes / 1024), 1)} Ko` : `${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo`);

  const modal = $('mcModal');
  const editor = $('mcBody');
  const designRoot = $('mcDesign');
  let current = {};
  let files = [];
  let kept = [];
  let dirty = false;
  let saving = null;
  let autosaveTimer = null;
  let previewTimer = null;
  let savedSelection = null;
  let groups = [];
  let designTouched = false;
  let signatureTouched = false;

  document.execCommand('defaultParagraphSeparator', false, 'p');

  /* Destinataires : pastilles, collage multiple et suggestions. */
  function recipientField(root, inputId, { onGroup } = {}) {
    const input = $(inputId);
    const list = document.createElement('ul');
    list.className = 'mc-suggest';
    list.hidden = true;
    list.setAttribute('role', 'listbox');
    root.appendChild(list);
    let chips = [];
    let results = [];
    let active = -1;
    let timer = null;

    function render() {
      root.querySelectorAll('.mc-chip').forEach(chip => chip.remove());
      chips.forEach((chip, index) => {
        const el = document.createElement('span');
        el.className = `mc-chip${EMAIL_RE.test(chip.email) ? '' : ' is-bad'}`;
        el.title = chip.email;
        el.innerHTML = `<span>${esc(chip.name || chip.email)}</span><button type="button" aria-label="Retirer ${esc(chip.email)}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>`;
        el.querySelector('button').addEventListener('click', () => {
          chips.splice(index, 1);
          render();
          changed();
          input.focus();
        });
        root.insertBefore(el, input);
      });
      input.placeholder = chips.length ? '' : (input.dataset.placeholder || '');
    }

    function add(email, name) {
      const clean = String(email || '').trim().replace(/^[<(]+|[>),;]+$/g, '');
      if (!clean || chips.some(chip => chip.email.toLowerCase() === clean.toLowerCase())) return;
      chips.push({ email: clean, name: name || '' });
    }

    function addText(text) {
      String(text).split(/[,;\n]+/).forEach(part => {
        const match = /^(.*)<([^>]+)>\s*$/.exec(part.trim());
        if (match) add(match[2], match[1].trim().replace(/^"|"$/g, ''));
        else add(part);
      });
      render();
      changed();
    }

    const hide = () => { list.hidden = true; active = -1; };

    function showResults() {
      list.innerHTML = results.map((item, index) => `<li role="option" data-index="${index}" class="${index === active ? 'is-on' : ''}"><strong>${esc(item.nom)}</strong><span>${item.groupe ? `Envoi groupé · ${item.total} personne${item.total > 1 ? 's' : ''}` : `${esc(item.email)}${item.detail ? ` · ${esc(item.detail)}` : ''}`}</span></li>`).join('');
      list.hidden = !results.length;
    }

    function pick(index) {
      const item = results[index];
      if (!item) return;
      if (item.groupe) {
        input.value = '';
        hide();
        onGroup(item.groupe);
        return;
      }
      add(item.email, item.nom);
      input.value = '';
      render();
      hide();
      changed();
    }

    input.addEventListener('input', () => {
      clearTimeout(timer);
      const term = input.value.trim();
      if (term.length < 2) return hide();
      timer = setTimeout(async () => {
        try {
          const found = await gfMailApi(`/admin/mail/api/contacts?q=${encodeURIComponent(term)}`);
          // Une réponse reste adressée à des personnes : les groupes n'y sont pas proposés.
          results = found.filter(item => !item.groupe || (onGroup && !current.mode));
          active = results.length ? 0 : -1;
          if (input.value.trim() === term) showResults();
        } catch { hide(); }
      }, 180);
    });
    input.addEventListener('keydown', event => {
      if (!list.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        active = (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
        showResults();
      } else if (event.key === 'Enter' || event.key === ',' || event.key === ';' || event.key === 'Tab') {
        if (!list.hidden && active >= 0 && event.key !== ',' && event.key !== ';') {
          event.preventDefault();
          pick(active);
        } else if (input.value.trim()) {
          event.preventDefault();
          addText(input.value);
          input.value = '';
          hide();
        } else if (event.key === 'Enter') {
          event.preventDefault();
        }
      } else if (event.key === 'Backspace' && !input.value && chips.length) {
        chips.pop();
        render();
        changed();
      } else if (event.key === 'Escape' && !list.hidden) {
        event.stopPropagation();
        hide();
      }
    });
    input.addEventListener('paste', event => {
      const text = event.clipboardData.getData('text');
      if (/[,;\n@]/.test(text)) {
        event.preventDefault();
        addText(text);
      }
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (input.value.trim()) {
        addText(input.value);
        input.value = '';
      }
      hide();
    }, 120));
    list.addEventListener('mousedown', event => {
      const item = event.target.closest('[data-index]');
      if (item) {
        event.preventDefault();
        pick(Number(item.dataset.index));
      }
    });
    root.addEventListener('click', event => { if (event.target === root) input.focus(); });

    return {
      set(text) { chips = []; addText(text || ''); },
      value: () => chips.map(chip => chip.email).join(', '),
      count: () => chips.length,
      invalid: () => chips.filter(chip => !EMAIL_RE.test(chip.email)).map(chip => chip.email),
      flush() { if (input.value.trim()) { addText(input.value); input.value = ''; } },
    };
  }

  const to = recipientField($('mcToBox'), 'mcTo', { onGroup: setGroup });
  const cc = recipientField($('mcCcBox'), 'mcCc');
  const bcc = recipientField($('mcBccBox'), 'mcBcc');

  function setCopyRows(showCc, showBcc) {
    $('mcCcRow').hidden = !showCc;
    $('mcBccRow').hidden = !showBcc;
    $('mcShowCc').hidden = showCc;
    $('mcShowBcc').hidden = showBcc;
  }
  $('mcShowCc').addEventListener('click', () => { setCopyRows(true, !$('mcBccRow').hidden); $('mcCc').focus(); });
  $('mcShowBcc').addEventListener('click', () => { setCopyRows(!$('mcCcRow').hidden, true); $('mcBcc').focus(); });

  /* Envoi groupé. */
  const selectedGroup = () => groups.find(group => group.id === current.groupe) || null;

  function refreshSendLabel() {
    if (current.differe) {
      $('mcSendLabel').textContent = 'Enregistrer les modifications';
      return;
    }
    const group = current.groupe ? selectedGroup() : null;
    const count = group ? `${group.total} personne${group.total > 1 ? 's' : ''}` : '';
    $('mcSendLabel').textContent = group ? (group.approbation ? `Soumettre pour ${count}` : `Envoyer à ${count}`) : 'Envoyer';
    $('mcGroupHint').textContent = group && group.approbation
      ? 'Chaque personne reçoit son propre email, avec un lien de désabonnement. L\'envoi part après l\'approbation d\'un autre administrateur.'
      : 'Chaque personne reçoit son propre email, avec un lien de désabonnement.';
  }

  function applyGroupMode() {
    const grouped = Boolean(current.groupe);
    $('mcGroupRow').hidden = !grouped;
    $('mcGroupHint').hidden = !grouped;
    $('mcToRow').hidden = grouped;
    $('mcTest').hidden = !grouped;
    $('mcAttach').hidden = grouped || Boolean(current.differe);
    $('mcSendMore').hidden = grouped || Boolean(current.differe);
    $('mcDiscard').hidden = Boolean(current.differe);
    if (grouped) setCopyRows(false, false);
    if (!current.titreFenetre) {
      windowTitle = grouped ? 'Envoi groupé' : 'Nouveau message';
      $('mcTitle').textContent = windowTitle;
    }
    refreshSendLabel();
  }

  // Une newsletter part par défaut avec le design Festival et sans signature personnelle, sauf choix explicite.
  function applyGroupDefaults(grouped) {
    if (!designTouched && designRoot.gfSetDesign) {
      designRoot.gfSetDesign(grouped ? 'festival' : window.gfMailPrefs.design, true);
      applyTemplate(designRoot.gfTemplate);
    }
    if (!signatureTouched) $('mcSignature').checked = grouped ? false : window.gfMailPrefs.signature.active;
  }

  async function setGroup(id) {
    try {
      groups = await gfMailApi('/admin/mail/api/envois/groupes');
    } catch (err) {
      return showError(err.message);
    }
    current.groupe = id;
    $('mcGroup').innerHTML = groups.map(group => `<option value="${group.id}">${esc(group.nom)} (${group.total})</option>`).join('');
    $('mcGroup').value = id;
    applyGroupMode();
    applyGroupDefaults(true);
    changed();
    $('mcSubject').focus();
  }

  $('mcGroup').addEventListener('change', () => {
    current.groupe = $('mcGroup').value;
    refreshSendLabel();
    changed();
  });
  $('mcGroupLeave').addEventListener('click', () => {
    current.groupe = '';
    applyGroupMode();
    applyGroupDefaults(false);
    changed();
    $('mcTo').focus();
  });

  /* Éditeur. */
  const COMMANDS = { gras: 'bold', italique: 'italic', souligne: 'underline', puces: 'insertUnorderedList', numeros: 'insertOrderedList' };

  function refreshToolbar() {
    document.querySelectorAll('[data-mc-cmd]').forEach(button => {
      const command = COMMANDS[button.dataset.mcCmd];
      if (command) button.setAttribute('aria-pressed', String(document.queryCommandState(command)));
    });
  }

  document.querySelectorAll('[data-mc-cmd]').forEach(button => {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      editor.focus();
      const name = button.dataset.mcCmd;
      if (COMMANDS[name]) document.execCommand(COMMANDS[name]);
      else if (name === 'citation') document.execCommand('formatBlock', false, document.queryCommandValue('formatBlock') === 'blockquote' ? 'p' : 'blockquote');
      else if (name === 'effacer') document.execCommand('removeFormat');
      refreshToolbar();
      changed();
    });
  });
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === editor) refreshToolbar();
  });

  /* Taille du texte : execCommand ne connaît que les tailles <font> 1 à 7. La taille 7 sert de marqueur,
     aussitôt remplacé par un <span> en em, seule forme gardée par cleanBody côté serveur. */
  let sizeRange = null;
  const unwrap = element => element.replaceWith(...element.childNodes);
  $('mcSizeBtn').addEventListener('mousedown', event => {
    event.preventDefault();
    const selection = getSelection();
    sizeRange = selection.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
  });
  modal.querySelectorAll('[data-mc-size]').forEach(button => {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      editor.focus();
      if (sizeRange) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(sizeRange);
      }
      if (getSelection().isCollapsed) return gfToast('Sélectionner d\'abord le texte à agrandir ou réduire.', 'info');
      document.execCommand('styleWithCSS', false, false);
      document.execCommand('fontSize', false, '7');
      editor.querySelectorAll('font[size="7"]').forEach(font => {
        font.querySelectorAll('span[style*="font-size"]').forEach(unwrap);
        if (button.dataset.mcSize) {
          const span = document.createElement('span');
          span.style.fontSize = button.dataset.mcSize;
          span.append(...font.childNodes);
          font.replaceWith(span);
        } else {
          unwrap(font);
        }
      });
      changed();
    });
  });

  // Notes internes (« ## ») : surlignées dans l'éditeur, retirées à l'envoi par le serveur.
  function markNotes() {
    editor.querySelectorAll('p, li, div, blockquote').forEach(block => {
      block.classList.toggle('mc-note', /^\s*##/.test(block.textContent));
    });
  }
  editor.addEventListener('input', markNotes);

  // Un collage n'apporte que du texte : polices et couleurs d'un autre document casseraient le design.
  editor.addEventListener('paste', event => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const html = text.split(/\r?\n{2,}/).map(block => `<p>${esc(block).replace(/\r?\n/g, '<br>')}</p>`).join('');
    document.execCommand('insertHTML', false, html);
  });
  editor.addEventListener('input', changed);

  const linkBar = $('mcLinkBar');
  function openLinkBar() {
    const selection = getSelection();
    savedSelection = selection.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
    linkBar.hidden = false;
    const parent = selection.anchorNode && selection.anchorNode.parentElement && selection.anchorNode.parentElement.closest('a');
    $('mcLinkUrl').value = parent ? parent.getAttribute('href') : '';
    $('mcLinkUrl').focus();
  }
  function applyLink() {
    let url = $('mcLinkUrl').value.trim();
    linkBar.hidden = true;
    editor.focus();
    if (savedSelection) {
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(savedSelection);
    }
    if (!url) {
      document.execCommand('unlink');
    } else {
      if (!/^(https?:|mailto:)/i.test(url)) url = url.includes('@') ? `mailto:${url}` : `https://${url}`;
      if (getSelection().isCollapsed) document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url.replace(/^mailto:/i, ''))}</a>&nbsp;`);
      else document.execCommand('createLink', false, url);
    }
    changed();
  }
  $('mcLink').addEventListener('mousedown', event => event.preventDefault());
  $('mcLink').addEventListener('click', openLinkBar);
  $('mcLinkApply').addEventListener('click', applyLink);
  $('mcLinkUrl').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); applyLink(); }
    if (event.key === 'Escape') { event.stopPropagation(); linkBar.hidden = true; editor.focus(); }
  });

  /* Pièces jointes. */
  function renderAttachments() {
    const items = [
      ...kept.map(piece => ({ nom: piece.nom, taille: piece.taille, remove: () => { kept = kept.filter(p => p !== piece); } })),
      ...files.map(file => ({ nom: file.name, taille: file.size, remove: () => { files = files.filter(f => f !== file); } })),
    ];
    const box = $('mcAttachments');
    box.innerHTML = '';
    box.hidden = !items.length;
    items.forEach(item => {
      const chip = document.createElement('span');
      chip.className = 'mc-file';
      chip.innerHTML = `<svg class="ic" aria-hidden="true"><use href="#i-paperclip"/></svg><span class="mc-file-name">${esc(item.nom)}</span><span class="mc-file-size">${size(item.taille)}</span><button type="button" aria-label="Retirer ${esc(item.nom)}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>`;
      chip.querySelector('button').addEventListener('click', () => {
        item.remove();
        renderAttachments();
        changed();
        editor.focus();
      });
      box.appendChild(chip);
    });
  }

  function addFiles(list) {
    const total = () => files.reduce((sum, f) => sum + f.size, 0) + kept.reduce((sum, p) => sum + p.taille, 0);
    for (const file of list) {
      if (total() + file.size > MAX_BYTES) {
        showError('Pièces jointes trop lourdes : 10 Mo maximum au total.');
        break;
      }
      files.push(file);
    }
    renderAttachments();
    changed();
  }
  $('mcAttach').addEventListener('click', () => $('mcFiles').click());
  $('mcFiles').addEventListener('change', () => {
    addFiles($('mcFiles').files);
    $('mcFiles').value = '';
  });
  const writer = $('mcWriter');
  ['dragenter', 'dragover'].forEach(type => writer.addEventListener(type, event => {
    if ([...event.dataTransfer.types].includes('Files')) {
      event.preventDefault();
      writer.classList.add('is-drop');
    }
  }));
  writer.addEventListener('dragleave', event => { if (!writer.contains(event.relatedTarget)) writer.classList.remove('is-drop'); });
  writer.addEventListener('drop', event => {
    writer.classList.remove('is-drop');
    if (event.dataTransfer.files.length) {
      event.preventDefault();
      addFiles(event.dataTransfer.files);
    }
  });

  /* Champs dépendant du design. */
  function applyTemplate(template) {
    editor.classList.toggle('is-compact', template.id === 'classique');
    const hasTitle = template.fields.includes('titre');
    const hasButton = template.fields.includes('bouton');
    $('mcTitleRow').hidden = !hasTitle;
    $('mcButtonAdd').hidden = !hasButton || !$('mcButtonRow').hidden;
    if (!hasButton) $('mcButtonRow').hidden = true;
    $('mcDesignHint').textContent = template.description;
  }
  designRoot.addEventListener('gf:design-change', event => {
    designTouched = true;
    applyTemplate(event.detail);
    changed();
  });
  $('mcButtonAdd').addEventListener('click', () => {
    $('mcButtonRow').hidden = false;
    $('mcButtonAdd').hidden = true;
    $('mcBoutonInput').focus();
  });
  $('mcButtonRemove').addEventListener('click', () => {
    $('mcBoutonInput').value = '';
    $('mcLienInput').value = '';
    $('mcButtonRow').hidden = true;
    $('mcButtonAdd').hidden = false;
    changed();
  });

  ['mcSubject', 'mcTitre', 'mcBoutonInput', 'mcLienInput'].forEach(id => $(id).addEventListener('input', changed));
  $('mcSignature').addEventListener('change', () => {
    signatureTouched = true;
    changed();
  });

  /* Citation du message d'origine, repliée comme dans les messageries courantes. */
  $('mcQuoteToggle').addEventListener('click', () => {
    const body = $('mcQuoteBody');
    body.hidden = !body.hidden;
    $('mcQuoteToggle').textContent = body.hidden ? 'Afficher le message d\'origine' : 'Masquer le message d\'origine';
  });
  $('mcQuoteRemove').addEventListener('click', () => {
    current.citation = '';
    $('mcQuote').hidden = true;
    changed();
  });

  // L'éditeur du navigateur laisse du texte nu et des listes dans des paragraphes : l'email veut des blocs nets.
  const BLOCKS = new Set(['UL', 'OL', 'BLOCKQUOTE']);
  const CONTAINERS = new Set(['P', 'DIV']);

  function serializeBody() {
    const out = document.createElement('div');
    let paragraph = null;
    const flush = () => {
      if (paragraph && (paragraph.textContent.trim() || paragraph.querySelector('a'))) out.appendChild(paragraph);
      paragraph = null;
    };
    const walk = parent => {
      parent.childNodes.forEach(node => {
        if (BLOCKS.has(node.nodeName)) {
          flush();
          out.appendChild(node.cloneNode(true));
        } else if (CONTAINERS.has(node.nodeName)) {
          flush();
          // Paragraphe vide : ligne laissée blanche exprès, elle garde sa place dans l'email.
          if (!node.textContent.trim() && !node.querySelector('a')) {
            out.appendChild(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
            return;
          }
          walk(node);
          flush();
        } else {
          if (!paragraph) paragraph = document.createElement('p');
          paragraph.appendChild(node.cloneNode(true));
        }
      });
    };
    walk(editor);
    flush();
    while (out.lastChild && out.lastChild.nodeName === 'P' && !out.lastChild.textContent.trim()) out.lastChild.remove();
    return out.innerHTML.replace(/(<br\s*\/?>)+<\/p>/g, '</p>').replace(/&nbsp;<\/p>/g, '</p>');
  }

  /* Aperçu et vues. */
  // Vide tant que la galerie charge : le serveur applique alors le design des réglages.
  const selectedDesign = () => (designRoot.querySelector('[name=gabarit]') || {}).value || '';

  function designData() {
    return {
      gabarit: selectedDesign(),
      sujet: $('mcSubject').value,
      corps: serializeBody(),
      citation: current.citation || '',
      titre: $('mcTitleRow').hidden ? '' : $('mcTitre').value,
      bouton: $('mcButtonRow').hidden ? '' : $('mcBoutonInput').value,
      lien: $('mcButtonRow').hidden ? '' : $('mcLienInput').value,
      signature: $('mcSignature').checked ? 'oui' : 'non',
      groupe: current.groupe || '',
    };
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (modal.style.display === 'none' || !designRoot.querySelector('[name=gabarit]')) return;
      gfMailDesign.renderInto($('mcPreview'), designData()).catch(() => {});
    }, PREVIEW_MS);
  }

  document.querySelectorAll('[data-mc-device]').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-mc-device]').forEach(other => other.classList.toggle('is-on', other === button));
      $('mcPreviewWrap').classList.toggle('is-mobile', button.dataset.mcDevice === 'mobile');
    });
  });
  document.querySelectorAll('[data-mc-tab]').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-mc-tab]').forEach(other => {
        other.classList.toggle('is-on', other === button);
        other.setAttribute('aria-selected', String(other === button));
      });
      modal.querySelector('.mc').classList.toggle('show-design', button.dataset.mcTab === 'design');
    });
  });

  /* Brouillon automatique. */
  function changed() {
    if (modal.style.display === 'none' || !current) return;
    dirty = true;
    if (!current.differe) setStatus('');
    schedulePreview();
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => saveDraft().catch(() => setStatus('Brouillon non enregistré')), AUTOSAVE_MS);
  }

  const setStatus = text => { $('mcStatus').textContent = text; };
  const hasContent = () => current.groupe || to.count() || cc.count() || bcc.count() || $('mcSubject').value.trim() || editor.textContent.trim() || files.length;

  function formData() {
    to.flush(); cc.flush(); bcc.flush();
    const data = new FormData();
    const fields = designData();
    Object.entries(fields).forEach(([key, value]) => data.set(key, value));
    data.set('a', to.value());
    data.set('cc', cc.value());
    data.set('cci', bcc.value());
    for (const key of ['mode', 'refDossier', 'refUid', 'repondDossier', 'repondUid', 'inReplyTo', 'references', 'brouillonUid']) {
      if (current[key]) data.set(key, current[key]);
    }
    data.set('piecesGardees', kept.map(piece => piece.index).join(','));
    files.forEach(file => data.append('pieces', file));
    return data;
  }

  // Après un enregistrement, les fichiers vivent dans le brouillon : il devient la référence des pièces.
  async function saveDraft() {
    if (current.differe) return false;
    if (saving) await saving;
    if (!dirty || !hasContent()) return false;
    dirty = false;
    setStatus('Enregistrement…');
    saving = gfMailApi('/admin/mail/brouillon', { method: 'POST', body: formData() }).then(result => {
      current.brouillonUid = result.uid;
      if (result.uid) {
        current.refDossier = result.dossier;
        current.refUid = result.uid;
        kept = result.pieces;
        files = [];
        renderAttachments();
      }
      setStatus(`Enregistré à ${new Date().toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}`);
      document.dispatchEvent(new CustomEvent('gf:mail-changed'));
      return true;
    }).catch(err => {
      dirty = true;
      setStatus('Brouillon non enregistré');
      throw err;
    }).finally(() => { saving = null; });
    return saving;
  }

  function showError(message) {
    $('mcError').textContent = message;
    $('mcError').hidden = !message;
  }

  /* Fenêtre : normale, plein écran ou réduite. */
  const FULL_KEY = 'gf-mail-compose-plein';
  let minimized = false;
  let windowTitle = 'Nouveau message';

  function setButton(button, label, icon) {
    button.setAttribute('aria-label', label);
    button.title = label;
    button.querySelector('use').setAttribute('href', icon);
  }

  function setFull(active) {
    modal.classList.toggle('is-full', active);
    $('mcFull').setAttribute('aria-pressed', String(active));
    setButton($('mcFull'), active ? 'Quitter le plein écran' : 'Plein écran', active ? '#i-minimize-2' : '#i-maximize-2');
    try { localStorage.setItem(FULL_KEY, active ? '1' : '0'); } catch (e) { /* navigation privée */ }
  }

  function minimize() {
    if (minimized) return;
    minimized = true;
    linkBar.hidden = true;
    modal.classList.add('is-min');
    $('mcTitle').textContent = $('mcSubject').value.trim() || windowTitle;
    setButton($('mcMin'), 'Agrandir', '#i-chevron-up');
    gfModal.suspend(modal);
    if (dirty && hasContent()) saveDraft().catch(() => setStatus('Brouillon non enregistré'));
  }

  function restore(focus) {
    if (!minimized) return;
    minimized = false;
    modal.classList.remove('is-min');
    $('mcTitle').textContent = windowTitle;
    setButton($('mcMin'), 'Réduire', '#i-minus');
    gfModal.resume(modal, focus || '#mcBody');
  }

  $('mcMin').addEventListener('click', event => {
    event.stopPropagation();
    if (minimized) restore();
    else minimize();
  });
  $('mcFull').addEventListener('click', event => {
    event.stopPropagation();
    setFull(!modal.classList.contains('is-full'));
    restore();
  });
  modal.querySelector('.mc-head').addEventListener('click', event => {
    if (minimized && !event.target.closest('button')) restore();
  });
  modal.querySelector('.mc-head').addEventListener('dblclick', event => {
    if (!minimized && !event.target.closest('button')) setFull(!modal.classList.contains('is-full'));
  });
  try { if (localStorage.getItem(FULL_KEY) === '1') setFull(true); } catch (e) { /* navigation privée */ }

  // Un message réduit ne doit pas être écrasé : enregistré d'abord, ou rouvert s'il s'agit du même brouillon.
  async function openWindow(values = {}) {
    if (minimized) {
      if (values.brouillonUid && values.brouillonUid === current.brouillonUid) return restore();
      const had = hasContent();
      await saveDraft().catch(() => {});
      if (dirty && had) {
        restore();
        return gfToast('Le message en cours n\'a pas pu être enregistré : le terminer ou le fermer d\'abord.', 'error');
      }
      if (had) gfToast('Le message en cours est enregistré dans Brouillons.', 'info');
    }
    open(values);
  }

  /* Ouverture et fermeture. */
  function open(values = {}) {
    if (minimized) {
      minimized = false;
      modal.classList.remove('is-min');
      setButton($('mcMin'), 'Réduire', '#i-minus');
    }
    // Rouvrir le brouillon d'un envoi en attente, c'est reprendre la main sur cet envoi.
    if (pending && values.brouillonUid && pending.values.brouillonUid === values.brouillonUid) {
      hideUndo();
      gfToast('Envoi annulé : le brouillon est rouvert.', 'info');
    }
    current = { ...values };
    const accountRow = window.gfMailAccount.list().length > 1;
    $('mcFromRow').hidden = !accountRow;
    if (accountRow) $('mcFrom').textContent = window.gfMailAccount.current().adresse;
    files = values.fichiers || [];
    kept = values.pieces || [];
    dirty = false;
    showError('');
    setStatus('');
    windowTitle = values.titreFenetre || (values.groupe ? 'Envoi groupé' : 'Nouveau message');
    $('mcTitle').textContent = windowTitle;
    to.set(values.a);
    cc.set(values.cc);
    bcc.set(values.cci);
    setCopyRows(Boolean(values.cc), Boolean(values.cci));
    $('mcSubject').value = values.sujet || '';
    $('mcSignature').checked = values.signature ? values.signature !== 'non' : window.gfMailPrefs.signature.active;
    $('mcTitre').value = values.titre || '';
    $('mcBoutonInput').value = values.bouton || '';
    $('mcLienInput').value = values.lien || '';
    $('mcButtonRow').hidden = !values.bouton;
    editor.innerHTML = values.corpsHtml || '';
    markNotes();
    linkBar.hidden = true;
    $('mcQuote').hidden = !values.citation;
    $('mcQuoteBody').hidden = true;
    $('mcQuoteBody').textContent = values.citation || '';
    $('mcQuoteToggle').textContent = 'Afficher le message d\'origine';
    renderAttachments();
    modal.querySelector('.mc').classList.remove('show-design');
    document.querySelectorAll('[data-mc-tab]').forEach(tab => {
      tab.classList.toggle('is-on', tab.dataset.mcTab === 'ecrire');
      tab.setAttribute('aria-selected', String(tab.dataset.mcTab === 'ecrire'));
    });
    gfModal.open(modal, { onClose: flushOnClose, focus: values.a ? '#mcBody' : '#mcTo' });
    designTouched = Boolean(values.gabarit);
    signatureTouched = Boolean(values.signature);
    if (designRoot.gfSetDesign) {
      designRoot.gfSetDesign(values.gabarit || window.gfMailPrefs.design, true);
      applyTemplate(designRoot.gfTemplate);
    }
    applyGroupMode();
    refreshSendLabel();
    if (values.differe && values.differe.pieces.length) setStatus(`Pièces jointes conservées : ${values.differe.pieces.map(piece => piece.nom).join(', ')}`);
    if (values.groupe) {
      setGroup(values.groupe).then(() => { dirty = false; clearTimeout(autosaveTimer); });
    }
    if (values.a && !values.sujet) $('mcSubject').focus();
    schedulePreview();
    dirty = false;
    clearTimeout(autosaveTimer);
  }

  let skipFlush = false;
  function flushOnClose() {
    clearTimeout(autosaveTimer);
    clearTimeout(previewTimer);
    if (skipFlush) { skipFlush = false; return; }
    if (current.differe) {
      if (dirty) gfToast('Modifications non enregistrées.', 'warning');
      return;
    }
    if (dirty && hasContent()) {
      saveDraft().then(saved => { if (saved) gfToast('Brouillon enregistré.', 'success'); })
        .catch(() => gfToast('Le brouillon n\'a pas pu être enregistré.', 'error'));
    }
  }

  const closeWithoutSaving = () => {
    skipFlush = true;
    gfModal.close(modal, { force: true });
  };

  $('mcClose').addEventListener('click', async event => {
    event.stopPropagation();
    restore();
    if (current.differe && dirty) {
      const leave = await gfConfirm({ title: 'Abandonner la saisie ?', message: 'Les modifications seront perdues.', confirmLabel: 'Abandonner', cancelLabel: 'Continuer', danger: true });
      if (!leave) return;
      return closeWithoutSaving();
    }
    gfModal.close(modal);
  });

  $('mcDiscard').addEventListener('click', async () => {
    if (hasContent() || current.brouillonUid) {
      const confirmed = await gfConfirm({ title: 'Supprimer ce brouillon ?', message: 'Le message en cours sera perdu.', confirmLabel: 'Supprimer', danger: true });
      if (!confirmed) return;
    }
    clearTimeout(autosaveTimer);
    if (saving) await saving.catch(() => {});
    const uid = current.brouillonUid;
    closeWithoutSaving();
    if (uid) {
      gfMailApi('/admin/mail/brouillon/supprimer', { method: 'POST', json: { uid } })
        .then(() => document.dispatchEvent(new CustomEvent('gf:mail-changed')))
        .catch(err => gfToast(err.message, 'error'));
    }
  });

  function campaignChecks() {
    if (!$('mcSubject').value.trim()) { showError('Ajouter un objet.'); $('mcSubject').focus(); return false; }
    if (!editor.textContent.trim()) { showError('Le message est vide.'); editor.focus(); return false; }
    if (files.length || kept.length) { showError('Un envoi groupé ne prend pas de pièce jointe : ajouter plutôt un lien.'); return false; }
    return true;
  }

  /* Délai d'annulation. */
  let pending = null;

  function snapshot() {
    return {
      ...current,
      a: to.value(), cc: cc.value(), cci: bcc.value(),
      sujet: $('mcSubject').value, corpsHtml: editor.innerHTML,
      gabarit: selectedDesign(),
      titre: $('mcTitre').value, bouton: $('mcBoutonInput').value, lien: $('mcLienInput').value,
      signature: $('mcSignature').checked ? 'oui' : 'non',
      pieces: kept, fichiers: files,
    };
  }

  function hideUndo() {
    clearInterval(pending.timer);
    pending = null;
    $('mcUndo').hidden = true;
  }

  async function deliver(job) {
    try {
      const result = await gfApi(job.url, { method: 'POST', body: job.data });
      job.done(result);
      document.dispatchEvent(new CustomEvent('gf:mail-changed'));
    } catch (err) {
      gfToast(err.message, 'error');
      await reopen(job.values);
      showError(err.message);
    }
  }

  // Une autre rédaction peut être en cours : elle part en brouillon plutôt que d'être écrasée.
  async function reopen(values) {
    if (modal.querySelector('.mc').getClientRects().length) await saveDraft().catch(() => {});
    open(values);
  }

  function flushPending() {
    if (!pending) return;
    const job = pending;
    hideUndo();
    deliver(job);
  }

  // Enregistrer d'abord : c'est ce brouillon qui reste si la page se ferme pendant le délai.
  async function deferSend(url, done) {
    dirty = true;
    await saveDraft().catch(() => {});
    flushPending();
    const job = { url, done, data: formData(), values: snapshot(), left: UNDO_SECONDS };
    closeWithoutSaving();
    document.dispatchEvent(new CustomEvent('gf:mail-sent'));
    pending = job;
    $('mcUndoText').textContent = `Envoi dans ${job.left} s`;
    $('mcUndo').hidden = false;
    job.timer = setInterval(() => {
      job.left -= 1;
      if (job.left <= 0) flushPending();
      else $('mcUndoText').textContent = `Envoi dans ${job.left} s`;
    }, 1000);
  }

  $('mcUndoNow').addEventListener('click', flushPending);
  $('mcUndoCancel').addEventListener('click', async () => {
    if (!pending) return;
    const { values } = pending;
    hideUndo();
    await reopen(values);
    setStatus('Envoi annulé');
  });
  window.addEventListener('beforeunload', event => {
    if (pending) event.preventDefault();
  });

  async function sendGroup() {
    if (!campaignChecks()) return;
    const group = selectedGroup();
    if (!group || !group.total) return showError('Aucun destinataire dans ce groupe.');
    if (group.approbation) {
      clearTimeout(autosaveTimer);
      if (saving) await saving.catch(() => {});
      return gfApi.busy($('mcSend'), async () => {
        try {
          const result = await gfMailApi('/admin/mail/envoi-groupe', { method: 'POST', body: formData() });
          closeWithoutSaving();
          gfToast('Envoi soumis à l\'approbation d\'un autre administrateur.', 'success');
          document.dispatchEvent(new CustomEvent('gf:mail-campaign', { detail: { id: result.id } }));
        } catch (err) {
          showError(err.message);
        }
      });
    }
    const accepted = await gfConfirm({
      title: `Envoyer à ${group.total} personne${group.total > 1 ? 's' : ''} ?`,
      message: `« ${$('mcSubject').value.trim()} », ${group.nom}.`,
      confirmLabel: 'Envoyer',
    });
    if (!accepted) return;
    clearTimeout(autosaveTimer);
    if (saving) await saving.catch(() => {});
    await gfApi.busy($('mcSend'), () => deferSend(gfMailUrl('/admin/mail/envoi-groupe'), result => {
      gfToast(`Envoi lancé : ${result.total} personne${result.total > 1 ? 's' : ''}.`, 'success');
      document.dispatchEvent(new CustomEvent('gf:mail-campaign', { detail: { id: result.id } }));
    }));
  }

  $('mcTest').addEventListener('click', () => {
    showError('');
    if (!campaignChecks()) return;
    gfApi.busy($('mcTest'), async () => {
      try {
        const result = await gfMailApi('/admin/mail/envoi-groupe/test', { method: 'POST', body: formData() });
        setStatus(`Test envoyé à ${result.email}`);
      } catch (err) {
        showError(err.message);
      }
    });
  });

  // Contrôles communs à l'envoi immédiat, différé ou à l'enregistrement d'un message en attente.
  async function readyToSend() {
    showError('');
    to.flush(); cc.flush(); bcc.flush();
    const invalid = [...to.invalid(), ...cc.invalid(), ...bcc.invalid()];
    if (!to.count()) { showError('Ajouter au moins un destinataire.'); $('mcTo').focus(); return false; }
    if (invalid.length) { showError(`Adresse invalide : ${invalid[0]}`); return false; }
    if (!$('mcSubject').value.trim()) { showError('Ajouter un objet.'); $('mcSubject').focus(); return false; }
    if (!editor.textContent.trim() && !current.citation) { showError('Le message est vide.'); editor.focus(); return false; }
    const hasPieces = files.length || kept.length || (current.differe && current.differe.pieces.length);
    if (!hasPieces && ATTACHMENT_WORDS.test(editor.textContent)) {
      const confirmed = await gfConfirm({ title: 'Continuer sans pièce jointe ?', message: 'Le message mentionne une pièce jointe, mais aucune n\'est ajoutée.', confirmLabel: 'Continuer', cancelLabel: 'Revenir au message' });
      if (!confirmed) return false;
    }
    return true;
  }

  async function send() {
    if (current.differe) return saveDiffere();
    if (current.groupe) return sendGroup();
    if (!await readyToSend()) return;
    clearTimeout(autosaveTimer);
    if (saving) await saving.catch(() => {});
    await gfApi.busy($('mcSend'), () => deferSend(gfMailUrl('/admin/mail/envoyer'), result => {
      gfToast(result.copie ? 'Message envoyé.' : 'Message envoyé, mais sans copie dans Envoyés.', result.copie ? 'success' : 'warning');
    }));
  }

  // Le brouillon est enregistré d'abord : ses pièces jointes sont reprises par l'envoi différé, qui le supprime ensuite.
  async function sendLater(mode) {
    if (current.groupe || current.differe || !await readyToSend()) return;
    const choice = await gfMailDiffere.ask({ mode });
    if (!choice) return;
    clearTimeout(autosaveTimer);
    if (saving) await saving.catch(() => {});
    await gfApi.busy($('mcSend'), async () => {
      try {
        dirty = true;
        await saveDraft();
        const data = formData();
        data.set('relecteur', choice.relecteur);
        data.set('note', choice.note);
        data.set('envoyerLe', choice.envoyerLe);
        const result = await gfMailApi('/admin/mail/differes', { method: 'POST', body: data });
        closeWithoutSaving();
        gfToast(mode === 'relecture' ? 'Relecture demandée.' : 'Envoi programmé.', 'success');
        document.dispatchEvent(new CustomEvent('gf:mail-changed'));
        document.dispatchEvent(new CustomEvent('gf:mail-differe', { detail: { id: result.id } }));
      } catch (err) {
        showError(err.message);
      }
    });
  }
  $('mcSchedule').addEventListener('click', () => sendLater('programmer'));
  $('mcReview').addEventListener('click', () => sendLater('relecture'));

  async function saveDiffere() {
    if (!await readyToSend()) return;
    const { id, version } = current.differe;
    const data = formData();
    data.set('version', version);
    data.delete('brouillonUid');
    data.delete('piecesGardees');
    data.delete('pieces');
    await gfApi.busy($('mcSend'), async () => {
      try {
        await gfMailApi(`/admin/mail/differes/${id}/modifier`, { method: 'POST', body: data });
        closeWithoutSaving();
        gfToast('Modifications enregistrées.', 'success');
        document.dispatchEvent(new CustomEvent('gf:mail-differe', { detail: { id } }));
      } catch (err) {
        showError(err.message);
      }
    });
  }
  $('mcSend').addEventListener('click', send);

  // Sur le document : retirer une pastille rend le focus à la page, le raccourci doit rester actif.
  document.addEventListener('keydown', event => {
    if (minimized || modal.style.display === 'none' || !modal.querySelector('.mc').getClientRects().length) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      send();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && document.activeElement === editor) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openLinkBar();
    }
  }, true);

  window.gfMailCompose = { hasPending: () => Boolean(pending), open: openWindow, openGroup: values => openWindow({ groupe: 'newsletter', ...values }) };
})();
