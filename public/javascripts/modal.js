/* Modales du panel : focus piégé puis rendu, Échap, clic extérieur, scroll bloqué.
   gfModal.open(el, { display, activeClass, overlay, guard, focus, onClose })
     display      valeur CSS d'affichage (défaut flex) ; activeClass la remplace pour les modales à classe
     overlay      fond séparé de la modale, le cas échéant
     guard        message de confirmation si la saisie a changé au moment de fermer
     focus        sélecteur du champ à focaliser à l'ouverture
   gfModal.close(el, { force })  force ignore le garde (après un enregistrement réussi)
   gfModal.suspend(el) / gfModal.resume(el, focus)  fenêtre réduite : toujours affichée, mais focus,
     Échap et défilement rendus à la page jusqu'à resume
   await gfConfirm({ title, message, confirmLabel, cancelLabel, danger, alertOnly }) → true/false
   Nom accessible : le premier h1, h2 ou h3 de la fenêtre est relié par aria-labelledby (id généré
   au besoin), un élément [data-modal-description] ou .gf-confirm-message par aria-describedby. */
(function () {
  'use strict';

  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const stack = [];
  const suspended = new Map();

  let uid = 0;
  const entryOf = el => stack.find(entry => entry.el === el);
  const idOf = node => node.id || (node.id = 'gf-modal-' + (++uid));

  const DIALOG = ':scope > [role="dialog"], :scope > [role="alertdialog"]';
  const dialogOf = el => (el.hasAttribute('role') ? el : el.querySelector(DIALOG)) || el;

  function label(el) {
    /* Fond qui contient déjà sa fenêtre [role=dialog] : la sémantique reste sur la fenêtre */
    if (!el.hasAttribute('role') && el.querySelector(DIALOG)) { el.querySelector(DIALOG).setAttribute('aria-modal', 'true'); return; }
    if (!el.hasAttribute('role')) el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    if (!el.hasAttribute('aria-labelledby') && !el.hasAttribute('aria-label')) {
      const heading = el.querySelector('h1,h2,h3');
      if (heading) el.setAttribute('aria-labelledby', idOf(heading));
    }
    if (!el.hasAttribute('aria-describedby')) {
      const description = el.querySelector('[data-modal-description],.gf-confirm-message');
      if (description && description.textContent.trim()) el.setAttribute('aria-describedby', idOf(description));
    }
  }
  const isVisible = el => el.getClientRects().length > 0;

  function snapshot(root) {
    return [...root.querySelectorAll('input,select,textarea')]
      .map(f => (f.type === 'file' ? f.files.length : f.type === 'checkbox' || f.type === 'radio' ? f.checked : f.value))
      .join('\u0001');
  }

  function setShown(entry, shown) {
    const { el, options } = entry;
    if (options.activeClass) {
      el.classList.toggle(options.activeClass, shown);
      if (options.overlay) options.overlay.classList.toggle(options.activeClass, shown);
    } else {
      el.style.display = shown ? options.display || 'flex' : 'none';
      if (options.overlay) options.overlay.style.display = shown ? 'block' : 'none';
    }
  }

  function open(el, options) {
    if (suspended.has(el)) return resume(el, options && options.focus);
    if (entryOf(el)) return;
    const entry = { el, options: options || {}, returnFocus: document.activeElement };
    stack.push(entry);
    setShown(entry, true);
    label(el);
    document.documentElement.classList.add('gf-modal-lock');

    const wanted = entry.options.focus && el.querySelector(entry.options.focus);
    const first = wanted || [...el.querySelectorAll(FOCUSABLE)].find(f => isVisible(f) && !f.classList.contains('gf-modal-close'));
    if (first) first.focus();
    else { el.setAttribute('tabindex', '-1'); el.focus(); }
    entry.baseline = snapshot(el);
  }

  function finish(entry) {
    stack.splice(stack.indexOf(entry), 1);
    setShown(entry, false);
    if (!stack.length) document.documentElement.classList.remove('gf-modal-lock');
    if (entry.options.onClose) entry.options.onClose();
    if (entry.returnFocus && entry.returnFocus.isConnected) entry.returnFocus.focus();
  }

  function suspend(el) {
    const entry = entryOf(el);
    if (!entry) return;
    stack.splice(stack.indexOf(entry), 1);
    suspended.set(el, entry);
    dialogOf(el).setAttribute('aria-modal', 'false');
    if (!stack.length) document.documentElement.classList.remove('gf-modal-lock');
    if (el.contains(document.activeElement)) {
      if (entry.returnFocus && entry.returnFocus.isConnected) entry.returnFocus.focus();
      else document.activeElement.blur();
    }
  }

  function resume(el, focus) {
    const entry = suspended.get(el);
    if (!entry) return;
    suspended.delete(el);
    dialogOf(el).setAttribute('aria-modal', 'true');
    entry.returnFocus = document.activeElement;
    stack.push(entry);
    document.documentElement.classList.add('gf-modal-lock');
    const target = (focus && el.querySelector(focus)) || [...el.querySelectorAll(FOCUSABLE)].find(isVisible);
    if (target) target.focus();
  }

  async function close(el, opts) {
    if (suspended.has(el)) resume(el);
    const entry = entryOf(el);
    if (!entry || entry.closing) return;
    const force = opts && opts.force;
    if (!force && entry.options.guard && snapshot(el) !== entry.baseline) {
      entry.closing = true;
      const leave = await gfConfirm({ title: 'Abandonner la saisie ?', message: entry.options.guard, confirmLabel: 'Abandonner', cancelLabel: 'Continuer', danger: true });
      entry.closing = false;
      if (!leave) return;
    }
    finish(entry);
  }

  document.addEventListener('keydown', event => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(top.el);
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...top.el.querySelectorAll(FOCUSABLE)].filter(isVisible);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (!top.el.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });

  // mousedown : un glisser de sélection commencé dans un champ et relâché dehors ne ferme rien
  document.addEventListener('mousedown', event => {
    const top = stack[stack.length - 1];
    if (!top) return;
    const onBackdrop = event.target === top.el && top.el.classList.contains('gf-modal-backdrop');
    if (onBackdrop || event.target === top.options.overlay) close(top.el);
  });

  function gfConfirm(config) {
    const { title, message, confirmLabel = 'Confirmer', cancelLabel = 'Annuler', danger = false, alertOnly = false } = config;
    return new Promise(resolve => {
      const backdrop = document.createElement('div');
      backdrop.className = 'gf-modal-backdrop gf-confirm-backdrop';
      backdrop.setAttribute('role', danger || alertOnly ? 'alertdialog' : 'dialog');

      const card = document.createElement('div');
      card.className = 'gf-confirm';
      const heading = document.createElement('h3');
      heading.className = 'gf-confirm-title';
      heading.textContent = title;
      const body = document.createElement('p');
      body.className = 'gf-confirm-message';
      body.textContent = message || '';
      const actions = document.createElement('div');
      actions.className = 'gf-confirm-actions';

      let answer = false;
      const button = (label, cls, value) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'gf-confirm-btn ' + cls;
        b.textContent = label;
        b.addEventListener('click', () => { answer = value; close(backdrop, { force: true }); });
        return b;
      };
      if (!alertOnly) actions.appendChild(button(cancelLabel, 'gf-confirm-btn--cancel', false));
      const ok = button(confirmLabel, danger ? 'gf-confirm-btn--danger' : 'gf-confirm-btn--primary', true);
      actions.appendChild(ok);

      card.append(heading, body, actions);
      backdrop.appendChild(card);
      document.body.appendChild(backdrop);

      open(backdrop, {
        // Action destructive : Entrée ne doit pas la valider par réflexe, le focus va sur Annuler
        focus: danger ? '.gf-confirm-btn--cancel' : '.gf-confirm-btn--primary',
        onClose() { backdrop.remove(); resolve(answer); }
      });
    });
  }

  window.gfModal = { open, close, suspend, resume, isOpen: el => !!entryOf(el) || suspended.has(el) };
  window.gfConfirm = gfConfirm;
})();
