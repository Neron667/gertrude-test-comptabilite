/* Module champ fichier partagé — zone de dépôt cliquable avec aperçu image.
   Usage : <input type="file" data-filefield="Déposer le logo ici" accept="image/*">
           → upgradé automatiquement au DOMContentLoaded.
   API : gfFileField.setPreview(input, url)  → affiche une image existante (mode édition)
         gfFileField.clear(input)            → vide le champ et l'aperçu */
(function () {
  'use strict';

  const DEFAULT_TEXT = 'Cliquer ou déposer un fichier';

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' o';
    if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' Ko';
    return (bytes / 1048576).toFixed(1) + ' Mo';
  }

  function refresh(input) {
    const zone = input.closest('.gf-filefield');
    if (!zone) return;
    const text = zone.querySelector('.gf-filefield-text');
    const preview = zone.querySelector('.gf-filefield-preview');
    const file = input.files && input.files[0];

    if (file) {
      text.textContent = file.name + ' · ' + fmtSize(file.size);
      zone.classList.add('gf-filefield--filled');
      if (file.type.startsWith('image/')) {
        preview.src = URL.createObjectURL(file);
        preview.hidden = false;
      } else {
        preview.hidden = true;
      }
    } else if (!preview.hidden && preview.dataset.existing) {
      text.textContent = zone.dataset.keepText || 'Image actuelle conservée';
      zone.classList.add('gf-filefield--filled');
    } else {
      text.textContent = input.dataset.filefield || DEFAULT_TEXT;
      zone.classList.remove('gf-filefield--filled');
      preview.hidden = true;
    }
  }

  function upgrade(input) {
    const zone = document.createElement('div');
    zone.className = 'gf-filefield';
    zone.innerHTML =
      '<img class="gf-filefield-preview" alt="" hidden>' +
      '<svg class="gf-filefield-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>' +
      '<polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
      '<span class="gf-filefield-text"></span>';
    input.parentNode.insertBefore(zone, input);
    zone.appendChild(input);

    input.addEventListener('change', () => refresh(input));

    ['dragenter', 'dragover'].forEach(evt =>
      zone.addEventListener(evt, e => { e.preventDefault(); zone.classList.add('gf-filefield--drag'); }));
    ['dragleave', 'drop'].forEach(evt =>
      zone.addEventListener(evt, e => { e.preventDefault(); zone.classList.remove('gf-filefield--drag'); }));
    zone.addEventListener('drop', e => {
      if (e.dataTransfer.files.length) {
        input.files = e.dataTransfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    refresh(input);
  }

  window.gfFileField = {
    setPreview(input, url) {
      const preview = input.closest('.gf-filefield')?.querySelector('.gf-filefield-preview');
      if (!preview) return;
      preview.src = url;
      preview.hidden = !url;
      preview.dataset.existing = url ? '1' : '';
      refresh(input);
    },
    clear(input) {
      const preview = input.closest('.gf-filefield')?.querySelector('.gf-filefield-preview');
      input.value = '';
      if (preview) { preview.hidden = true; preview.dataset.existing = ''; preview.src = ''; }
      refresh(input);
    }
  };

  document.addEventListener('DOMContentLoaded', () =>
    document.querySelectorAll('input[type="file"][data-filefield]').forEach(upgrade));
})();
