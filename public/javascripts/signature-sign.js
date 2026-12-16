/* Page publique de signature : affiche le document, les encarts réservés et
   recueille la signature. Le serveur reste seul juge : il revalide le lien,
   le consentement et l'image reçue. */
(function () {
  'use strict';

  const page = window.gfSignPage;
  const t = page.strings;
  const INK = '#00007C';
  const MIN_WIDTH = 1.1;
  const MAX_WIDTH = 3.2;
  const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
  const MAX_IMPORT_SIDE = 1200;
  const MAX_ENCODED_LENGTH = 1900000;
  const TYPED_FONT = 'italic 96px "Segoe Script", "Snell Roundhand", "Brush Script MT", "URW Chancery L", cursive';

  gfToast.mascot = null;

  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);
  const statusEl = document.getElementById('signStatus');
  const pagesEl = document.getElementById('signPages');
  const metaEl = document.getElementById('signMeta');

  const metaParts = [
    fill(t.by, { name: metaEl.dataset.by }),
    fill(t.for_signer, { name: metaEl.dataset.signer }),
  ];
  if (metaEl.dataset.showDate === 'true') metaParts.push(fill(t.valid_until, { date: metaEl.dataset.date }));
  metaEl.textContent = metaParts.join(' · ');

  let firstMineEl = null;

  function fieldLabel(field) {
    if (field.type === 'date') return field.dateText || t.date_auto;
    if (field.mine) return field.signed ? t.my_field_done : t.my_field;
    return fill(field.signed ? t.signed_by : t.reserved, { name: field.name });
  }

  function renderField(field, viewer) {
    const target = viewer.pages[field.page - 1];
    if (!target) return;
    const interactive = field.mine && page.canSign && field.type !== 'date';
    const el = document.createElement(interactive ? 'button' : 'div');
    el.className = 'sign-field'
      + (field.mine ? ' sign-field--mine' : '')
      + (field.signed ? ' sign-field--signed' : '')
      + (field.type === 'date' ? ' sign-field--date' : '');
    el.style.left = field.x * 100 + '%';
    el.style.top = field.y * 100 + '%';
    el.style.width = field.w * 100 + '%';
    el.style.height = field.h * 100 + '%';
    el.textContent = fieldLabel(field);
    if (interactive) {
      el.type = 'button';
      el.addEventListener('click', openModal);
      if (!firstMineEl) firstMineEl = el;
    }
    target.overlay.appendChild(el);
  }

  gfPdfPages(pagesEl, { url: page.pdfUrl }).then(viewer => {
    statusEl.hidden = true;
    page.fields.forEach(field => renderField(field, viewer));
    const remaining = document.getElementById('signRemaining');
    if (remaining) {
      remaining.textContent = fill(t.remaining, { n: page.fields.filter(f => f.mine && f.type !== 'date').length });
    }
  }).catch(err => {
    console.error(err);
    statusEl.textContent = t.load_error;
  });

  if (!page.canSign) return;

  const modal = document.getElementById('signModal');
  const pad = document.getElementById('signPad');
  const ctx = pad.getContext('2d');
  const typedInput = document.getElementById('signTyped');
  const typedPreview = document.getElementById('signTypedPreview');
  const consent = document.getElementById('signConsent');
  const submitBtn = document.getElementById('signSubmit');
  const errorEl = document.getElementById('signError');
  const importInput = document.getElementById('signImport');
  const importPreview = document.getElementById('signImportPreview');
  const panes = {
    draw: document.getElementById('signPaneDraw'),
    type: document.getElementById('signPaneType'),
    import: document.getElementById('signPaneImport'),
  };
  let mode = 'draw';
  let hasInk = false;
  let importedSignature = null;
  let logicalWidth = 0;
  let logicalHeight = 0;

  typedPreview.style.fontFamily = TYPED_FONT.split('px ')[1];
  typedInput.value = page.signerName;
  const syncPreview = () => { typedPreview.textContent = typedInput.value; };
  typedInput.addEventListener('input', syncPreview);
  syncPreview();

  // Suréchantillonné : un écran standard donnerait une encre pixelisée une fois sur le PDF.
  function preparePad() {
    const rect = pad.getBoundingClientRect();
    const scale = Math.min(Math.max(window.devicePixelRatio || 1, 3), 4);
    logicalWidth = rect.width;
    logicalHeight = rect.height;
    pad.width = Math.round(rect.width * scale);
    pad.height = Math.round(rect.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = INK;
    hasInk = false;
  }

  function padPoint(event) {
    const rect = pad.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * logicalWidth / rect.width,
      y: (event.clientY - rect.top) * logicalHeight / rect.height,
    };
  }

  function drawSegment(from, control, to, startWidth, endWidth) {
    const length = Math.hypot(control.x - from.x, control.y - from.y) + Math.hypot(to.x - control.x, to.y - control.y);
    const steps = Math.max(Math.ceil(length / 0.3), 1);
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      const x = u * u * from.x + 2 * u * t * control.x + t * t * to.x;
      const y = u * u * from.y + 2 * u * t * control.y + t * t * to.y;
      const radius = (startWidth + (endWidth - startWidth) * t) / 2;
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  // Le trait s'affine quand la main accélère ; un stylet utilise sa pression réelle.
  function targetWidth(event, velocity) {
    if (event.pointerType === 'pen' && event.pressure > 0) {
      return MIN_WIDTH + (MAX_WIDTH - MIN_WIDTH) * event.pressure;
    }
    return MAX_WIDTH - (MAX_WIDTH - MIN_WIDTH) * Math.min(velocity / 2.5, 1);
  }

  let stroke = null;
  pad.addEventListener('pointerdown', event => {
    event.preventDefault();
    pad.setPointerCapture(event.pointerId);
    const point = padPoint(event);
    stroke = { last: point, mid: point, time: event.timeStamp, velocity: 0, width: MAX_WIDTH * 0.75 };
    drawSegment(point, point, point, stroke.width, stroke.width);
    hasInk = true;
  });
  pad.addEventListener('pointermove', event => {
    if (!stroke) return;
    const coalesced = event.getCoalescedEvents ? event.getCoalescedEvents() : [];
    for (const item of coalesced.length ? coalesced : [event]) {
      const point = padPoint(item);
      const distance = Math.hypot(point.x - stroke.last.x, point.y - stroke.last.y);
      if (distance < 0.4) continue;
      const elapsed = Math.max(item.timeStamp - stroke.time, 1);
      stroke.velocity = 0.7 * stroke.velocity + 0.3 * (distance / elapsed);
      const width = 0.75 * stroke.width + 0.25 * targetWidth(item, stroke.velocity);
      const mid = { x: (stroke.last.x + point.x) / 2, y: (stroke.last.y + point.y) / 2 };
      drawSegment(stroke.mid, stroke.last, mid, stroke.width, width);
      Object.assign(stroke, { last: point, mid, time: item.timeStamp, width });
    }
  });
  const endStroke = () => {
    if (!stroke) return;
    drawSegment(stroke.mid, stroke.last, stroke.last, stroke.width, stroke.width * 0.6);
    stroke = null;
  };
  pad.addEventListener('pointerup', endStroke);
  pad.addEventListener('pointercancel', endStroke);

  document.getElementById('signClear').addEventListener('click', preparePad);

  function setMode(next) {
    mode = next;
    document.querySelectorAll('.sign-tab').forEach(tab => {
      tab.setAttribute('aria-selected', String(tab.dataset.mode === next));
    });
    Object.entries(panes).forEach(([name, pane]) => { pane.hidden = name !== next; });
    if (next === 'draw' && !hasInk) preparePad();
  }
  document.querySelectorAll('.sign-tab').forEach(tab => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });

  function openModal() {
    modal.showModal();
    if (mode === 'draw' && !hasInk) preparePad();
  }
  document.getElementById('signOpen').addEventListener('click', openModal);
  document.getElementById('signCancel').addEventListener('click', () => modal.close());
  document.getElementById('signGoToField').addEventListener('click', () => {
    if (firstMineEl) {
      firstMineEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      firstMineEl.focus({ preventScroll: true });
    }
  });

  /* Une <dialog> modale passe au-dessus de tout : un toast resterait caché
     derrière son fond, les erreurs s'affichent donc dans la modale. */
  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  // Recadre sur l'encre pour que la signature occupe tout l'encart.
  function cropToInk(source, minAlpha) {
    const { width, height } = source;
    const pixels = source.getContext('2d').getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] > minAlpha) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    const out = document.createElement('canvas');
    out.width = maxX - minX + 1;
    out.height = maxY - minY + 1;
    out.getContext('2d').drawImage(source, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  // Le point blanc vient des bords de l'image : une photo de papier est rarement blanche pure.
  function removeLightBackground(canvas) {
    const c = canvas.getContext('2d');
    const image = c.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = image;
    let count = 0, transparent = 0, sumMin = 0, sumMax = 0;
    const sample = (x, y) => {
      const i = (y * width + x) * 4;
      count++;
      if (data[i + 3] < 128) { transparent++; return; }
      sumMin += Math.min(data[i], data[i + 1], data[i + 2]);
      sumMax += Math.max(data[i], data[i + 1], data[i + 2]);
    };
    for (let x = 0; x < width; x++) { sample(x, 0); sample(x, height - 1); }
    for (let y = 0; y < height; y++) { sample(0, y); sample(width - 1, y); }
    if (transparent > count / 2) return;

    const opaque = count - transparent;
    const background = sumMin / opaque;
    const isNeutral = sumMax / opaque - background < 40;
    if (background < 150 || !isNeutral) return;

    const opaqueFrom = background - 80;
    const clearFrom = background - 10;
    for (let i = 0; i < data.length; i += 4) {
      const level = Math.min(data[i], data[i + 1], data[i + 2]);
      const keep = Math.min(Math.max((clearFrom - level) / (clearFrom - opaqueFrom), 0), 1);
      data[i + 3] = Math.round(data[i + 3] * keep);
    }
    c.putImageData(image, 0, 0);
  }

  function encodeWithinLimit(canvas) {
    let current = canvas;
    let encoded = current.toDataURL('image/png');
    while (encoded.length > MAX_ENCODED_LENGTH && current.width > 200) {
      const smaller = document.createElement('canvas');
      smaller.width = Math.round(current.width * 0.75);
      smaller.height = Math.round(current.height * 0.75);
      smaller.getContext('2d').drawImage(current, 0, 0, smaller.width, smaller.height);
      current = smaller;
      encoded = current.toDataURL('image/png');
    }
    return encoded;
  }

  async function processImport(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const ratio = Math.min(MAX_IMPORT_SIDE / Math.max(image.naturalWidth, image.naturalHeight), 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(Math.round(image.naturalWidth * ratio), 1);
      canvas.height = Math.max(Math.round(image.naturalHeight * ratio), 1);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      removeLightBackground(canvas);
      const cropped = cropToInk(canvas, 16);
      return cropped ? encodeWithinLimit(cropped) : null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function rejectImport(message) {
    importedSignature = null;
    importPreview.hidden = true;
    gfFileField.clear(importInput);
    showError(message);
  }

  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    errorEl.hidden = true;
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) return rejectImport(t.import_too_big);
    try {
      importedSignature = await processImport(file);
    } catch {
      return rejectImport(t.import_error);
    }
    if (!importedSignature) return rejectImport(t.err_empty);
    importPreview.src = importedSignature;
    importPreview.hidden = false;
  });

  function currentSignature() {
    if (mode === 'import') return importedSignature;
    if (mode === 'type') return typedImage();
    if (!hasInk) return null;
    const cropped = cropToInk(pad, 0);
    return cropped ? encodeWithinLimit(cropped) : null;
  }

  function typedImage() {
    const text = typedInput.value.trim();
    if (!text) return null;
    const out = document.createElement('canvas');
    const measure = out.getContext('2d');
    measure.font = TYPED_FONT;
    const metrics = measure.measureText(text);
    out.width = Math.min(Math.ceil(metrics.width) + 24, 2400);
    out.height = 160;
    const c = out.getContext('2d');
    c.font = TYPED_FONT;
    c.fillStyle = INK;
    c.textBaseline = 'middle';
    c.fillText(text, 12, 80, out.width - 24);
    return out.toDataURL('image/png');
  }

  document.getElementById('signForm').addEventListener('submit', async event => {
    event.preventDefault();
    errorEl.hidden = true;
    const signature = currentSignature();
    if (!signature) return showError(t.err_empty);
    if (!consent.checked) return showError(t.err_consent);

    const label = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = t.sending;
    try {
      const res = await fetch(page.signUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature, method: mode, consent: true }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t.err_server);
      modal.close();
      gfToast(t.signed_ok, 'success');
      setTimeout(() => location.reload(), 1200);
    } catch (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = label;
      showError(err.message);
    }
  });
})();
