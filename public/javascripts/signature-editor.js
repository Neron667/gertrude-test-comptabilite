/* Panel admin, outil Signatures : placement des encarts sur le PDF, envoi aux
   signataires et actions de suivi. Les positions sont stockées en fractions de
   la page affichée, donc indépendantes de la taille de l'écran de l'admin. */
(function () {
  'use strict';

  const COLORS = ['#00007C', '#ED0980', '#1E9E45', '#C98A00', '#7B2FBE', '#0077A8'];
  const SIZES = { signature: { w: 0.28, ratio: 2.8 }, date: { w: 0.16, ratio: 4.2 } };
  const MIN_W = 0.06;
  const MIN_H = 0.025;
  const MESSAGES = {
    created: ['Document envoyé aux signataires.', 'success'],
    created_failed: ['Document créé, mais des emails ne sont pas partis. Utiliser « Copier le lien » pour les envoyer en message privé.', 'warning'],
    reminded: ['Relance envoyée.', 'success'],
    finalized: ['Document final généré.', 'success'],
    cancelled: ['Envoi annulé.', 'success'],
    deleted: ['Document supprimé.', 'success'],
  };

  gfToast.mascot = null;

  const params = new URLSearchParams(location.search);
  const flash = MESSAGES[params.get('success')];
  if (flash) {
    gfToast(flash[0], flash[1]);
    history.replaceState(null, '', location.pathname);
  }

  const reloadWith = code => { location.href = location.pathname + '?success=' + code; };
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

  const postJson = url => gfApi(url, { method: 'POST' });

  const ACTIONS = {
    remind: {
      confirm: el => `Renvoyer l'invitation à ${el.dataset.email} ?`,
      run: el => postJson(`/admin/signatures/${el.dataset.doc}/signers/${el.dataset.signer}/remind`),
      success: 'reminded',
    },
    finalize: {
      run: el => postJson(`/admin/signatures/${el.dataset.doc}/finalize`),
      success: 'finalized',
    },
    cancel: {
      confirm: () => 'Annuler l\'envoi de ce document ? Les liens de signature ne fonctionneront plus.',
      run: el => postJson(`/admin/signatures/${el.dataset.doc}/cancel`),
      success: 'cancelled',
    },
    delete: {
      confirm: () => 'Supprimer définitivement ce document, ses signatures et ses preuves ?',
      run: el => postJson(`/admin/signatures/${el.dataset.doc}/delete`),
      success: 'deleted',
    },
  };

  async function copyLink(el) {
    const body = await gfApi(`/admin/signatures/${el.dataset.doc}/signers/${el.dataset.signer}/link`);
    try {
      await navigator.clipboard.writeText(body.url);
      gfToast('Lien copié.', 'success');
    } catch {
      await gfConfirm({ title: 'Lien de signature', message: body.url, confirmLabel: 'Fermer', alertOnly: true });
    }
  }

  document.addEventListener('click', async event => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    try {
      if (el.dataset.action === 'copy') return await copyLink(el);
      const action = ACTIONS[el.dataset.action];
      if (action.confirm && !(await gfConfirm({ title: action.confirm(el), message: '', confirmLabel: 'Confirmer', danger: true }))) return;
      el.disabled = true;
      await action.run(el);
      reloadWith(action.success);
    } catch (err) {
      el.disabled = false;
      gfToast(err.message, 'error');
    }
  });

  const panel = document.getElementById('sigEditor');
  const form = document.getElementById('sigForm');
  const fileInput = document.getElementById('sigPdf');
  const pagesEl = document.getElementById('sigPages');
  const hint = document.getElementById('sigHint');
  const listEl = document.getElementById('sigSigners');
  const submitBtn = document.getElementById('sigSubmit');

  let signers = [];
  let activeId = null;
  let nextId = 1;
  let viewer = null;
  let fieldType = 'signature';

  document.getElementById('sigToggle').addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  function addSigner() {
    const signer = { id: nextId++, name: '', email: '', fields: [], color: COLORS[signers.length % COLORS.length] };
    signers.push(signer);
    activeId = signer.id;
    renderSigners();
    listEl.querySelector(`[data-signer-id="${signer.id}"] input`).focus();
  }

  function setActive(id) {
    activeId = id;
    listEl.querySelectorAll('.sig-signer').forEach(row => {
      const isActive = Number(row.dataset.signerId) === id;
      row.classList.toggle('sig-signer--active', isActive);
      row.querySelector('input[type=radio]').checked = isActive;
    });
  }

  document.getElementById('sigTools').addEventListener('click', event => {
    const tool = event.target.closest('.sig-tool');
    if (!tool) return;
    fieldType = tool.dataset.type;
    document.querySelectorAll('.sig-tool').forEach(el => {
      el.setAttribute('aria-pressed', String(el === tool));
    });
  });

  function countLabel(signer) {
    const dates = signer.fields.filter(f => f.type === 'date').length;
    const signatures = signer.fields.length - dates;
    if (!signer.fields.length) return 'Aucun encart';
    return `${signatures} signature${signatures > 1 ? 's' : ''} · ${dates} date${dates > 1 ? 's' : ''}`;
  }

  function renderSigners() {
    listEl.textContent = '';
    for (const signer of signers) {
      const row = document.createElement('div');
      row.className = 'sig-signer';
      row.dataset.signerId = signer.id;
      row.style.setProperty('--signer-color', signer.color);
      row.innerHTML = `
        <label class="sig-signer-pick" title="Placer les encarts de ce signataire">
          <input type="radio" name="activeSigner" aria-label="Placer les encarts de ce signataire">
        </label>
        <div class="sig-signer-inputs">
          <input class="admin-input" type="text" maxlength="120" placeholder="Prénom Nom" aria-label="Nom du signataire">
          <input class="admin-input" type="email" maxlength="254" placeholder="email@exemple.be" aria-label="Email du signataire">
          <span class="sig-signer-count"></span>
        </div>
        <button type="button" class="sig-signer-remove" aria-label="Retirer ce signataire"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>`;
      const [nameInput, emailInput] = row.querySelectorAll('.admin-input');
      nameInput.value = signer.name;
      emailInput.value = signer.email;
      row.querySelector('.sig-signer-count').textContent = countLabel(signer);
      nameInput.addEventListener('input', () => { signer.name = nameInput.value; renderFields(); });
      emailInput.addEventListener('input', () => { signer.email = emailInput.value; });
      row.addEventListener('focusin', () => setActive(signer.id));
      row.querySelector('input[type=radio]').addEventListener('change', () => setActive(signer.id));
      row.querySelector('.sig-signer-remove').addEventListener('click', () => removeSigner(signer.id));
      listEl.appendChild(row);
    }
    setActive(activeId);
    renderFields();
  }

  function removeSigner(id) {
    signers = signers.filter(s => s.id !== id);
    if (activeId === id) activeId = signers.length ? signers[signers.length - 1].id : null;
    if (!signers.length) return addSigner();
    renderSigners();
  }

  function refreshCounts() {
    for (const signer of signers) {
      const row = listEl.querySelector(`[data-signer-id="${signer.id}"] .sig-signer-count`);
      if (row) row.textContent = countLabel(signer);
    }
  }

  function renderFields() {
    if (!viewer) return;
    viewer.pages.forEach(page => { page.overlay.textContent = ''; });
    for (const signer of signers) {
      for (const field of signer.fields) {
        const page = viewer.pages[field.page - 1];
        if (page) page.overlay.appendChild(createBox(signer, field, page));
      }
    }
    refreshCounts();
  }

  function positionBox(box, field) {
    box.style.left = field.x * 100 + '%';
    box.style.top = field.y * 100 + '%';
    box.style.width = field.w * 100 + '%';
    box.style.height = field.h * 100 + '%';
  }

  function createBox(signer, field, page) {
    const box = document.createElement('div');
    box.className = field.type === 'date' ? 'sig-box sig-box--date' : 'sig-box';
    box.style.setProperty('--signer-color', signer.color);
    positionBox(box, field);

    const label = document.createElement('span');
    label.className = 'sig-box-label';
    const owner = signer.name.trim() || 'Signataire';
    label.textContent = field.type === 'date' ? `Date · ${owner}` : owner;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'sig-box-remove';
    remove.setAttribute('aria-label', 'Supprimer cet encart');
    remove.textContent = '✕';
    remove.addEventListener('click', event => {
      event.stopPropagation();
      signer.fields.splice(signer.fields.indexOf(field), 1);
      renderFields();
    });
    const handle = document.createElement('span');
    handle.className = 'sig-box-handle';
    box.append(label, remove, handle);

    box.addEventListener('pointerdown', event => {
      if (event.target === remove) return;
      event.preventDefault();
      setActive(signer.id);
      const resizing = event.target === handle;
      const rect = page.overlay.getBoundingClientRect();
      const start = { px: event.clientX, py: event.clientY, x: field.x, y: field.y, w: field.w, h: field.h };
      box.setPointerCapture(event.pointerId);

      const onMove = move => {
        const dx = (move.clientX - start.px) / rect.width;
        const dy = (move.clientY - start.py) / rect.height;
        if (resizing) {
          field.w = clamp(start.w + dx, MIN_W, 1 - field.x);
          field.h = clamp(start.h + dy, MIN_H, 1 - field.y);
        } else {
          field.x = clamp(start.x + dx, 0, 1 - field.w);
          field.y = clamp(start.y + dy, 0, 1 - field.h);
        }
        positionBox(box, field);
      };
      const onUp = () => {
        box.removeEventListener('pointermove', onMove);
        box.removeEventListener('pointerup', onUp);
        box.removeEventListener('pointercancel', onUp);
      };
      box.addEventListener('pointermove', onMove);
      box.addEventListener('pointerup', onUp);
      box.addEventListener('pointercancel', onUp);
    });
    box.addEventListener('click', event => event.stopPropagation());
    return box;
  }

  function placeField(page, event) {
    const signer = signers.find(s => s.id === activeId);
    if (!signer) return;
    const rect = page.overlay.getBoundingClientRect();
    const { w, ratio } = SIZES[fieldType];
    const h = (w * rect.width / ratio) / rect.height;
    signer.fields.push({
      type: fieldType,
      page: page.number,
      w,
      h,
      x: clamp((event.clientX - rect.left) / rect.width - w / 2, 0, 1 - w),
      y: clamp((event.clientY - rect.top) / rect.height - h / 2, 0, 1 - h),
    });
    renderFields();
  }

  async function loadPdf(file) {
    if (viewer) { viewer.destroy(); viewer = null; }
    signers.forEach(s => { s.fields = []; });
    refreshCounts();
    if (!file) { hint.textContent = 'Ajouter un PDF pour placer les encarts.'; return; }
    hint.textContent = 'Chargement du PDF…';
    try {
      viewer = await gfPdfPages(pagesEl, { data: await file.arrayBuffer() });
      viewer.pages.forEach(page => {
        page.el.classList.add('sig-page');
        page.el.addEventListener('click', event => placeField(page, event));
      });
      hint.textContent = 'Choisir un signataire et un type d\'encart, puis cliquer sur la page. La date se remplit à la signature.';
    } catch (err) {
      console.error(err);
      fileInput.value = '';
      hint.textContent = 'Ajouter un PDF pour placer les encarts.';
      gfToast('PDF illisible. Il est peut-être protégé par mot de passe.', 'error');
    }
  }

  fileInput.addEventListener('change', () => loadPdf(fileInput.files[0]));
  document.getElementById('sigAddSigner').addEventListener('click', addSigner);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!fileInput.files[0]) return gfToast('Aucun fichier PDF.', 'warning');
    const data = new FormData(form);
    data.delete('activeSigner');
    data.set('signers', JSON.stringify(signers.map(({ name, email, fields }) => ({ name, email, fields }))));
    submitBtn.disabled = true;
    try {
      const body = await gfApi('/admin/signatures', { method: 'POST', body: data });
      reloadWith(body.emailsFailed ? 'created_failed' : 'created');
    } catch (err) {
      submitBtn.disabled = false;
      gfToast(err.message, 'error');
    }
  });

  addSigner();
})();
