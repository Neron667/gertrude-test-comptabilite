/* Choix visuel du design d'un email dans la fenêtre de rédaction.
   <div data-mail-design data-default="festival"></div> reçoit la galerie. Un champ caché name="gabarit" porte
   le choix ; l'événement gf:design-change le signale. gfMailDesign.renderInto(iframe, données) dessine un aperçu.
   Les aperçus restent dans des iframes sans script : le HTML rendu n'accède jamais au panel. */
(function () {
  'use strict';

  let catalog = null;
  const loadCatalog = () => {
    if (!catalog) catalog = gfMailApi('/admin/mail/api/gabarits');
    return catalog;
  };
  const getCatalog = loadCatalog;

  async function mount(root) {
    const templates = await loadCatalog();
    root.classList.add('md');
    root.innerHTML = '<div class="md-gallery" role="radiogroup" aria-label="Mise en page du message"></div><input type="hidden" name="gabarit">';
    const gallery = root.querySelector('.md-gallery');
    const hidden = root.querySelector('[name=gabarit]');

    templates.forEach(template => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'md-card';
      card.setAttribute('role', 'radio');
      card.dataset.id = template.id;
      card.title = template.description;
      card.innerHTML = '<span class="md-thumb"><iframe tabindex="-1" aria-hidden="true" sandbox loading="lazy"></iframe></span><span class="md-name"></span>';
      card.querySelector('iframe').srcdoc = template.apercu;
      card.querySelector('.md-name').textContent = template.nom;
      card.addEventListener('click', () => select(template.id));
      gallery.appendChild(card);
    });

    function select(id, silent) {
      const template = templates.find(t => t.id === id) || templates[0];
      hidden.value = template.id;
      gallery.querySelectorAll('.md-card').forEach(card => {
        const on = card.dataset.id === template.id;
        card.classList.toggle('is-on', on);
        card.setAttribute('aria-checked', String(on));
      });
      root.gfTemplate = template;
      if (!silent) root.dispatchEvent(new CustomEvent('gf:design-change', { bubbles: true, detail: template }));
    }
    root.gfSetDesign = select;
    select(root.dataset.default, true);
  }

  async function renderInto(frame, data) {
    const { html } = await gfMailApi('/admin/mail/apercu', { method: 'POST', json: data });
    frame.setAttribute('sandbox', 'allow-popups');
    frame.srcdoc = html;
  }

  window.gfMailDesign = { renderInto, getCatalog };
  const mountAll = () => document.querySelectorAll('[data-mail-design]').forEach(root => {
    mount(root).catch(err => console.error('Mises en page des messages :', err));
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
  else mountAll();
})();
