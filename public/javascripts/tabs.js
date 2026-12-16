/* Onglets ARIA : complète le motif sur les [role=tablist] existants sans changer leur bascule.
   Chaque [role=tab] désigne son ou ses panneaux par aria-controls (identifiants séparés par
   des espaces) ou data-tab-panel. Le module pose role=tabpanel et aria-labelledby sur les
   panneaux (sauf s'ils ont déjà un aria-label), un tabindex itinérant (seul l'onglet
   sélectionné entre dans l'ordre de tabulation) et la navigation clavier : flèches
   gauche/droite, Début, Fin. Changer d'onglet au clavier déclenche un click : les handlers
   de la page restent seuls responsables de l'affichage et de aria-selected, que le module
   observe pour suivre le tabindex.
   Auto-init au chargement ; gfTabs(tablist) pour une liste ajoutée plus tard. */
(function () {
  'use strict';

  let uid = 0;
  const idOf = node => node.id || (node.id = 'gf-tab-' + (++uid));
  const tabsOf = list => [...list.querySelectorAll('[role="tab"]')].filter(tab => tab.closest('[role="tablist"]') === list);

  function sync(list) {
    const tabs = tabsOf(list);
    const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true') || tabs[0];
    tabs.forEach(tab => tab.setAttribute('tabindex', tab === selected ? '0' : '-1'));
  }

  function wire(list) {
    if (list.gfTabs) { sync(list); return; }
    list.gfTabs = true;
    const tabs = tabsOf(list);
    tabs.forEach(tab => {
      if (!tab.hasAttribute('aria-selected')) tab.setAttribute('aria-selected', 'false');
      const ids = (tab.getAttribute('aria-controls') || tab.dataset.tabPanel || '').split(/\s+/).filter(Boolean);
      if (!ids.length) return;
      tab.setAttribute('aria-controls', ids.join(' '));
      ids.forEach(id => {
        const panel = document.getElementById(id);
        if (!panel) return;
        panel.setAttribute('role', 'tabpanel');
        if (!panel.hasAttribute('aria-label') && !panel.hasAttribute('aria-labelledby')) {
          panel.setAttribute('aria-labelledby', idOf(tab));
        }
      });
    });
    sync(list);

    new MutationObserver(() => sync(list))
      .observe(list, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });

    list.addEventListener('keydown', event => {
      const current = event.target.closest('[role="tab"]');
      if (!current || current.closest('[role="tablist"]') !== list) return;
      const usable = tabsOf(list).filter(tab => !tab.disabled && tab.getClientRects().length);
      const index = usable.indexOf(current);
      let next = null;
      if (event.key === 'ArrowRight') next = usable[(index + 1) % usable.length];
      else if (event.key === 'ArrowLeft') next = usable[(index - 1 + usable.length) % usable.length];
      else if (event.key === 'Home') next = usable[0];
      else if (event.key === 'End') next = usable[usable.length - 1];
      if (!next) return;
      event.preventDefault();
      next.focus();
      if (next.getAttribute('aria-selected') !== 'true') next.click();
    });
  }

  function gfTabs(root) {
    if (root && root.matches && root.matches('[role="tablist"]')) return wire(root);
    (root || document).querySelectorAll('[role="tablist"]').forEach(wire);
  }

  window.gfTabs = gfTabs;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => gfTabs());
  else gfTabs();
})();
