/* Disposition de la messagerie : largeur des volets, dossiers masquables, lecture en plein écran.
   Réglages propres à chaque navigateur (localStorage 'gf-mail-layout'), appliqués avant le rendu
   par un script en tête de #mailApp pour les dossiers masqués.
   En lecture « à la place de la liste » (.is-single), seul le volet des dossiers se redimensionne.
   gfMailLayout.readerFull(actif) ; gfMailLayout.isReaderFull() ; gfMailLayout.refresh() après un changement d'affichage. */
(function () {
  'use strict';

  const STORE = 'gf-mail-layout';
  const DESKTOP_MIN = 1025; // en dessous, mail.css empile les volets
  const READER_MIN = 380;
  const STEP = 16;
  const LIMITS = { folders: { min: 180, max: 420 }, list: { min: 260, max: 680 } };

  const $ = id => document.getElementById(id);
  const app = $('mailApp');
  if (!app) return;
  const panes = { folders: $('mailFoldersPane'), list: app.querySelector('.mail-list') };
  const splitters = [...app.querySelectorAll('[data-split]')];
  const fullButtons = [...document.querySelectorAll('[data-mail-fullscreen]')];

  let prefs = {};
  try { prefs = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { prefs = {}; }
  const save = () => {
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch (e) { /* navigation privée */ }
  };

  const isDesktop = () => innerWidth >= DESKTOP_MIN;
  const foldersHidden = () => app.classList.contains('is-folders-hidden');
  const single = () => app.classList.contains('is-single');
  const paneWidth = name => panes[name].getBoundingClientRect().width;

  // Le lecteur garde toujours READER_MIN : la borne haute dépend de la place laissée par l'autre volet.
  function clamp(name, px) {
    const other = name === 'folders' ? (single() ? 0 : paneWidth('list')) : (foldersHidden() ? 0 : paneWidth('folders'));
    const room = app.clientWidth - other - READER_MIN;
    const { min, max } = LIMITS[name];
    return Math.round(Math.max(min, Math.min(max, room, px)));
  }

  function apply() {
    for (const name of Object.keys(LIMITS)) {
      if (prefs[name] && isDesktop()) app.style.setProperty(`--mail-${name}-w`, `${clamp(name, prefs[name])}px`);
      else app.style.removeProperty(`--mail-${name}-w`);
    }
    place();
  }

  // Séparateurs posés sur le bord droit de leur volet : position recalculée à chaque changement de taille.
  function place() {
    const origin = app.getBoundingClientRect().left;
    splitters.forEach(splitter => {
      const pane = panes[splitter.dataset.split];
      const box = pane.getBoundingClientRect();
      splitter.hidden = !isDesktop() || !box.width || (single() && splitter.dataset.split === 'list');
      splitter.style.left = `${box.right - origin}px`;
      splitter.setAttribute('aria-valuenow', String(Math.round(box.width)));
      splitter.setAttribute('aria-valuemin', String(LIMITS[splitter.dataset.split].min));
      splitter.setAttribute('aria-valuemax', String(LIMITS[splitter.dataset.split].max));
    });
  }

  function setWidth(name, px) {
    prefs[name] = clamp(name, px);
    apply();
  }

  function reset(name) {
    delete prefs[name];
    apply();
    save();
  }

  splitters.forEach(splitter => {
    const name = splitter.dataset.split;

    splitter.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = paneWidth(name);
      splitter.setPointerCapture(event.pointerId);
      app.classList.add('is-resizing');
      const move = moveEvent => setWidth(name, startWidth + moveEvent.clientX - startX);
      const end = () => {
        splitter.removeEventListener('pointermove', move);
        splitter.removeEventListener('pointerup', end);
        splitter.removeEventListener('pointercancel', end);
        app.classList.remove('is-resizing');
        save();
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', end);
      splitter.addEventListener('pointercancel', end);
    });

    splitter.addEventListener('dblclick', () => reset(name));

    splitter.addEventListener('keydown', event => {
      const width = paneWidth(name);
      const target = { ArrowLeft: width - STEP, ArrowRight: width + STEP, Home: LIMITS[name].min, End: LIMITS[name].max }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      setWidth(name, target);
      save();
    });
  });

  /* Volet des dossiers. */
  const foldersToggle = $('mailFoldersToggle');

  function setFoldersHidden(hidden) {
    app.classList.toggle('is-folders-hidden', hidden);
    foldersToggle.setAttribute('aria-pressed', String(hidden));
    const label = hidden ? 'Afficher les dossiers' : 'Masquer les dossiers';
    foldersToggle.setAttribute('aria-label', label);
    foldersToggle.title = label;
    if (hidden) prefs.foldersHidden = true;
    else delete prefs.foldersHidden;
    apply();
  }

  foldersToggle.addEventListener('click', () => {
    setFoldersHidden(!foldersHidden());
    save();
  });
  $('mailComposeQuick').addEventListener('click', () => gfMailCompose.open());

  /* Lecture en plein écran. */
  function readerFull(active) {
    active = Boolean(active);
    if (active === app.classList.contains('is-reader-full')) return;
    app.classList.toggle('is-reader-full', active);
    const label = active ? 'Quitter le plein écran' : 'Lire en plein écran';
    fullButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-label', label);
      button.title = `${label}${active ? ' (Échap)' : ''}`;
      button.querySelector('use').setAttribute('href', active ? '#i-minimize-2' : '#i-maximize-2');
    });
    $('mailReader').scrollTop = 0;
  }

  fullButtons.forEach(button => button.addEventListener('click', () => readerFull(!app.classList.contains('is-reader-full'))));

  // Échap appartient d'abord aux modales et confirmations ouvertes.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !app.classList.contains('is-reader-full')) return;
    if (document.documentElement.classList.contains('gf-modal-lock') || document.querySelector('.gf-confirm-backdrop')) return;
    readerFull(false);
  });

  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => place());
    observer.observe(app);
    Object.values(panes).forEach(pane => observer.observe(pane));
  }
  addEventListener('resize', apply);

  setFoldersHidden(foldersHidden());

  window.gfMailLayout = { readerFull, refresh: apply, isReaderFull: () => app.classList.contains('is-reader-full') };
})();
