/* Coque commune du panel (views/partials/admin_sidebar.hbs) : menu mobile, thème,
   sélecteur d'édition et menus de ligne « ⋯ » (motif menu ARIA).
   Émet 'gf:theme-change' sur document pour que les graphiques suivent le thème. */
(function () {
  'use strict';

  const MOBILE_MAX = 1024; // même seuil que admin.css
  const sidebar = document.querySelector('.admin-sidebar');
  const overlay = document.getElementById('adminOverlay');
  const hamburger = document.getElementById('adminHamburger');
  const themeToggle = document.getElementById('themeToggle');
  const themeIcon = document.querySelector('#themeIcon use');

  /* Mobile : menu fermé hors de l'ordre de tabulation (inert) ; ouvert, le contenu devient
     inerte et le focus va au premier lien, puis revient au bouton à la fermeture */
  const mobile = window.matchMedia(`(max-width: ${MOBILE_MAX}px)`);
  const main = document.getElementById('adminMain');

  function syncInert() {
    const open = sidebar.classList.contains('open');
    const small = mobile.matches;
    sidebar.inert = small && !open;
    if (main) main.inert = small && open;
  }

  function setSidebar(open) {
    const wasOpen = sidebar.classList.contains('open');
    sidebar.classList.toggle('open', open);
    overlay.classList.toggle('active', open);
    hamburger.classList.toggle('open', open);
    hamburger.setAttribute('aria-expanded', String(open));
    syncInert();
    if (open && !wasOpen && mobile.matches) {
      const first = sidebar.querySelector('a[href],button:not([disabled])');
      if (first) first.focus();
    } else if (!open && wasOpen && sidebar.contains(document.activeElement)) {
      hamburger.focus();
    }
  }

  syncInert();
  mobile.addEventListener('change', () => { if (!mobile.matches) setSidebar(false); syncInert(); });
  hamburger.addEventListener('click', () => setSidebar(!sidebar.classList.contains('open')));
  overlay.addEventListener('click', () => setSidebar(false));
  sidebar.addEventListener('click', event => {
    if (event.target.closest('a') && innerWidth <= MOBILE_MAX) setSidebar(false);
  });

  function applyTheme(dark, persist) {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    themeIcon.setAttribute('href', dark ? '#i-sun' : '#i-moon');
    themeToggle.setAttribute('aria-label', dark ? 'Passer au thème clair' : 'Passer au thème sombre');
    if (persist) {
      try { localStorage.setItem('admin-theme', dark ? 'dark' : 'light'); } catch (e) { /* navigation privée */ }
    }
    document.dispatchEvent(new CustomEvent('gf:theme-change', { detail: { dark } }));
  }
  /* Une page peut imposer son thème (window.gfThemeLock = 'dark' | 'light', posé avant ce script, ex. la messagerie) :
     le bouton bascule alors la page sans toucher au thème mémorisé du panel. */
  const locked = () => window.gfThemeLock === 'dark' || window.gfThemeLock === 'light';
  themeToggle.addEventListener('click', () => applyTheme(document.documentElement.getAttribute('data-theme') !== 'dark', !locked()));
  themeToggle.setAttribute('aria-label', document.documentElement.getAttribute('data-theme') === 'dark' ? 'Passer au thème clair' : 'Passer au thème sombre');
  try {
    if (locked()) applyTheme(window.gfThemeLock === 'dark', false);
    else if (localStorage.getItem('admin-theme') === 'dark') applyTheme(true, false);
  } catch (e) { /* navigation privée */ }
  window.gfTheme = { apply: dark => applyTheme(dark, false) };

  /* Menu masquable sur les pages qui portent un bouton [data-sidebar-toggle]. Choix mémorisé par page
     (data-nav-key de .admin-layout) ; la page l'applique avant le rendu par un script en ligne.
     Délégation : ce script s'exécute dans la barre latérale, avant le contenu de la page. */
  const layout = document.querySelector('.admin-layout');
  const navKey = layout && `admin-nav-hidden:${layout.dataset.navKey || location.pathname}`;

  function syncNavToggles() {
    const hidden = layout.classList.contains('is-nav-hidden');
    const label = hidden ? 'Afficher le menu du panel' : 'Masquer le menu du panel';
    document.querySelectorAll('[data-sidebar-toggle]').forEach(button => {
      button.setAttribute('aria-pressed', String(hidden));
      button.setAttribute('aria-label', label);
      button.title = label;
      const use = button.querySelector('use');
      if (use) use.setAttribute('href', hidden ? '#i-panel-left-open' : '#i-panel-left-close');
    });
  }

  if (layout) {
    document.addEventListener('click', event => {
      if (!event.target.closest('[data-sidebar-toggle]')) return;
      const hidden = layout.classList.toggle('is-nav-hidden');
      syncNavToggles();
      try { localStorage.setItem(navKey, hidden ? '1' : '0'); } catch (e) { /* navigation privée */ }
      document.dispatchEvent(new CustomEvent('gf:nav-change', { detail: { hidden } }));
    });
    document.addEventListener('DOMContentLoaded', syncNavToggles);
  }

  /* Sélecteur d'édition : changer de page dès le change ferait naviguer à chaque flèche du
     clavier. Le change ne soumet qu'après un geste souris ou tactile ; au clavier, Entrée ou
     la sortie du champ valident le choix */
  const editionPicker = document.querySelector('.admin-edition-picker');
  const editionSelect = editionPicker.querySelector('select');
  const initialEdition = editionSelect.value;
  let pointerChoice = false;
  function submitEdition() {
    if (editionSelect.value === initialEdition) return;
    editionPicker.elements.back.value = location.pathname + location.hash;
    editionPicker.submit();
  }
  editionSelect.addEventListener('pointerdown', () => { pointerChoice = true; });
  editionSelect.addEventListener('keydown', event => {
    pointerChoice = false;
    if (event.key === 'Enter') { event.preventDefault(); submitEdition(); }
  });
  editionSelect.addEventListener('change', () => { if (pointerChoice) submitEdition(); });
  editionSelect.addEventListener('blur', submitEdition);

  /* Menus de ligne : positionnés en fixed, car les tables défilent et couperaient une liste absolue.
     Motif menu ARIA : role=menu/menuitem posés à l'ouverture (les listes sont souvent rendues
     en JS), flèches, Début, Fin ; Tab ou un focus sorti du menu le ferment */
  let openMenu = null;
  let menuUid = 0;
  const MENU_ITEMS = 'button:not([disabled]),a[href]';

  function menuItems(list) {
    return [...list.querySelectorAll(MENU_ITEMS)].filter(item => item.getClientRects().length);
  }

  function prepareMenu(trigger, list) {
    if (!list.id) list.id = 'gf-row-menu-' + (++menuUid);
    if (!trigger.id) trigger.id = list.id + '-btn';
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-controls', list.id);
    const items = [...list.querySelectorAll(MENU_ITEMS)];
    if (!items.length) { list.removeAttribute('role'); return; }
    list.setAttribute('role', 'menu');
    list.setAttribute('aria-labelledby', trigger.id);
    items.forEach(item => {
      item.setAttribute('role', 'menuitem');
      item.setAttribute('tabindex', '-1');
      for (let node = item.parentElement; node && node !== list; node = node.parentElement) {
        if (!node.hasAttribute('role')) node.setAttribute('role', 'none');
      }
    });
  }

  function closeMenu(refocus) {
    if (!openMenu) return;
    const { list, trigger } = openMenu;
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    openMenu = null;
    if (refocus) trigger.focus();
  }

  function showMenu(trigger) {
    const list = trigger.nextElementSibling;
    prepareMenu(trigger, list);
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const box = trigger.getBoundingClientRect();
    const height = list.offsetHeight;
    const width = list.offsetWidth;
    list.style.top = (box.bottom + height + 8 > innerHeight ? Math.max(8, box.top - height - 4) : box.bottom + 4) + 'px';
    list.style.left = Math.max(8, box.right - width) + 'px';
    openMenu = { list, trigger };
    const first = menuItems(list)[0] || list.querySelector('button,a');
    if (first) first.focus();
  }

  document.addEventListener('focusin', event => {
    if (!openMenu) return;
    if (!openMenu.list.contains(event.target) && event.target !== openMenu.trigger) closeMenu(false);
  });

  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-row-menu]');
    if (trigger) {
      const wasOpen = openMenu && openMenu.trigger === trigger;
      closeMenu(false);
      if (!wasOpen) showMenu(trigger);
      return;
    }
    if (openMenu) closeMenu(false);
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (openMenu) { event.stopImmediatePropagation(); closeMenu(true); return; }
      if (sidebar.classList.contains('open')) setSidebar(false);
    }
    if (!openMenu) return;
    if (event.key === 'Tab') { closeMenu(true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    if (!openMenu.list.contains(document.activeElement) && document.activeElement !== openMenu.trigger) return;
    const items = menuItems(openMenu.list);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }, true);

  const mailCount = document.getElementById('adminMailCount');
  if (mailCount && !document.getElementById('mailApp') && window.gfApi) {
    gfApi('/admin/mail/api/non-lus').then(({ count }) => {
      mailCount.textContent = count;
      mailCount.hidden = !count;
    }).catch(() => {});
  }

  window.addEventListener('scroll', () => closeMenu(false), { passive: true, capture: true });
  window.addEventListener('resize', () => closeMenu(false));
})();
