/* Réglages personnels de la messagerie. Émet gf:mail-prefs sur document après enregistrement. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const modal = $('msModal');
  const form = $('msForm');
  const PREVIEW_MS = 350;
  let previewTimer = null;

  const signatureFields = () => ({
    active: $('msSigActive').checked,
    nom: $('msSigNom').value,
    fonction: $('msSigFonction').value,
    telephone: $('msSigTel').value,
    mention: $('msSigMention').value,
  });

  function refreshPreview() {
    const active = $('msSigActive').checked;
    $('msSigFields').hidden = !active;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      gfMailDesign.renderInto($('msPreview'), {
        gabarit: $('msDesign').value,
        sujet: 'Aperçu',
        titre: 'Aperçu',
        corps: '<p>Bonjour,</p><p>Voici comment se présente la fin de vos messages.</p>',
        signature: active ? 'oui' : 'non',
        signatureApercu: signatureFields(),
      }).catch(() => {});
    }, PREVIEW_MS);
  }

  function fill(prefs) {
    $('msSigActive').checked = prefs.signature.active;
    $('msSigNom').value = prefs.signature.nom;
    $('msSigFonction').value = prefs.signature.fonction;
    $('msSigTel').value = prefs.signature.telephone;
    $('msSigMention').value = prefs.signature.mention;
    $('msDesign').value = prefs.design;
    $('msCiter').checked = prefs.citer;
    $('msImages').checked = prefs.images === 'toujours';
    $('msMarquerLu').checked = prefs.marquerLu;
    $('msParPage').value = String(prefs.parPage);
    $('msLecture').value = prefs.lecture;
    $('msSombre').value = prefs.sombre;
  }

  $('mailSettings').addEventListener('click', () => {
    fill(window.gfMailPrefs);
    $('msError').textContent = '';
    gfModal.open(modal, { focus: '#msSigNom', guard: 'Les modifications seront perdues.' });
    refreshPreview();
  });
  modal.querySelectorAll('[data-ms-close]').forEach(button => {
    button.addEventListener('click', () => gfModal.close(modal));
  });
  form.addEventListener('input', refreshPreview);
  form.addEventListener('change', refreshPreview);

  form.addEventListener('submit', event => {
    event.preventDefault();
    $('msError').textContent = '';
    gfApi.busy($('msSave'), async () => {
      try {
        window.gfMailPrefs = await gfMailApi('/admin/mail/api/preferences', {
          method: 'POST',
          json: {
            signature: signatureFields(),
            design: $('msDesign').value,
            citer: $('msCiter').checked,
            images: $('msImages').checked ? 'toujours' : 'demander',
            marquerLu: $('msMarquerLu').checked,
            parPage: Number($('msParPage').value),
            lecture: $('msLecture').value,
            sombre: $('msSombre').value,
          },
        });
        gfModal.close(modal, { force: true });
        gfToast('Réglages enregistrés.', 'success');
        document.dispatchEvent(new CustomEvent('gf:mail-prefs'));
      } catch (err) {
        $('msError').textContent = err.message;
      }
    });
  });
})();
