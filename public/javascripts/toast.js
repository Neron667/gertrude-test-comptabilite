/* Système de notification partagé — design : pilule verre navy, icône dessinée, son discret.
   Usage : gfToast('Billet supprimé.')
           gfToast('Erreur réseau.', 'error')
           gfToast('Double scan détecté.', 'warning', 8000)
           gfToast('Paiement réussi.', 'success', 0)  → persistant, fermeture manuelle (✕)
           gfToast('Paiement réussi.', 'success', 0, { hero: true })
             → grande carte centrée façon « Apple Pay », icône dessinée en grand.
               C'est la seule notification (pas de pilule après) ; en mouvement
               réduit, on retombe sur la pilule classique avec la durée demandée
   Couper le son : gfToast.sound = false
   Fermer par code : gfToast(...).dismiss()
   Mascotte : gfToast.mascot = '/images/LOGO_ICON.png' → la mascotte surgit puis la
   notification se déroule depuis elle (null = pilule sobre, utilisée par le panel)
   Lecteurs d'écran : le texte part dans deux régions live créées au chargement et toujours
   présentes (une région ajoutée avec son texte est souvent ignorée). Les erreurs vont dans la
   région assertive et restent au moins 8 s ; survol et focus suspendent la disparition. */
(function () {
  'use strict';

  const ICONS = {
    success: '<circle class="gf-toast-outline" cx="12" cy="12" r="10"/><polyline class="gf-toast-mark" points="7 12.5 10.5 16 17 9"/>',
    error:   '<circle class="gf-toast-outline" cx="12" cy="12" r="10"/><path class="gf-toast-mark" d="M15 9l-6 6M9 9l6 6"/>',
    warning: '<path class="gf-toast-outline" d="M10.29 4.2 2.5 17.7a2 2 0 0 0 1.71 3h15.58a2 2 0 0 0 1.71-3L13.71 4.2a2 2 0 0 0-3.42 0z"/><path class="gf-toast-mark" d="M12 9v4m0 4h.01"/>',
    info:    '<circle class="gf-toast-outline" cx="12" cy="12" r="10"/><path class="gf-toast-mark" d="M12 16v-5m0-3h.01"/>'
  };
  const ALIASES = { danger: 'error' };

  /* [fréquence Hz, départ s, durée s] — synthèse Web Audio, pas de fichier */
  const SOUNDS = {
    success: [[660, 0, .18], [880, .09, .22]],
    error:   [[330, 0, .15], [220, .12, .25]],
    warning: [[523, 0, .12], [523, .16, .12]],
    info:    [[660, 0, .2]]
  };

  const ERROR_MIN = 8000;
  const HIDDEN = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;' +
    'clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0';

  let audioCtx = null;
  let regions = null;

  function liveRegions() {
    if (regions || !document.body) return regions;
    regions = {};
    [['polite', 'status'], ['assertive', 'alert']].forEach(([level, role]) => {
      const region = document.createElement('div');
      region.className = 'gf-toast-live';
      region.setAttribute('role', role);
      region.setAttribute('aria-live', level);
      region.setAttribute('aria-atomic', 'true');
      region.style.cssText = HIDDEN;
      document.body.appendChild(region);
      regions[level] = region;
    });
    return regions;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', liveRegions);
  else liveRegions();

  /* Vider puis remplir après un court délai : un message identique au précédent est relu */
  function announce(message, type) {
    const r = liveRegions();
    if (!r) return;
    const region = type === 'error' ? r.assertive : r.polite;
    region.textContent = '';
    clearTimeout(region.gfTimer);
    region.gfTimer = setTimeout(() => {
      region.textContent = message;
      region.gfTimer = setTimeout(() => { region.textContent = ''; }, 10000);
    }, 120);
  }

  function playSound(notes) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      notes.forEach(([freq, start, dur]) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, now + start);
        gain.gain.linearRampToValueAtTime(0.1, now + start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur + 0.05);
      });
    } catch (_) { /* audio indisponible : le toast reste visuel */ }
  }

  function getStack() {
    let stack = document.querySelector('.gf-toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'gf-toast-stack';
      document.body.appendChild(stack);
    }
    return stack;
  }

  function showHero(message, type) {
    const el = document.createElement('div');
    el.className = 'gf-toast-hero gf-toast--' + type;
    el.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[type] + '</svg><span></span>';
    el.querySelector('span').textContent = message;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('gf-toast-hero--show'));
    setTimeout(() => {
      el.classList.add('gf-toast-hero--out');
      setTimeout(() => el.remove(), 450);
    }, 3600);
    el.dismiss = () => {
      el.classList.add('gf-toast-hero--out');
      setTimeout(() => el.remove(), 450);
    };
    return el;
  }

  window.gfToast = function (message, type = 'success', duration = 3500, opts = {}) {
    type = ALIASES[type] || type;
    if (!ICONS[type]) type = 'info';

    if (window.gfToast.sound !== false) playSound(SOUNDS[type]);
    announce(String(message), type);
    if (type === 'error' && duration !== 0 && duration < ERROR_MIN) duration = ERROR_MIN;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (opts.hero && !reduceMotion) {
      return showHero(message, type);
    }
    return buildToast(message, type, duration);
  };

  function holdOnHover(el, duration) {
    let remaining = duration;
    let started = Date.now();
    let timer = setTimeout(el.dismiss, remaining);
    const held = { hover: false, focus: false };
    const set = (key, value) => {
      const before = held.hover || held.focus;
      held[key] = value;
      const after = held.hover || held.focus;
      if (!before && after) { clearTimeout(timer); remaining -= Date.now() - started; }
      if (before && !after) { started = Date.now(); timer = setTimeout(el.dismiss, Math.max(remaining, 1500)); }
    };
    el.addEventListener('mouseenter', () => set('hover', true));
    el.addEventListener('mouseleave', () => set('hover', false));
    el.addEventListener('focusin', () => set('focus', true));
    el.addEventListener('focusout', event => { if (!el.contains(event.relatedTarget)) set('focus', false); });
  }

  function buildToast(message, type, duration) {
    const sticky = duration === 0;
    const mascot = window.gfToast.mascot;
    const el = document.createElement('div');
    el.className = 'gf-toast gf-toast--' + type +
      (sticky ? ' gf-toast--sticky' : '') +
      (mascot ? ' gf-toast--mascot' : '');

    const inner =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[type] + '</svg>' +
      '<span class="gf-toast-msg"></span>';
    el.innerHTML = mascot
      ? '<img class="gf-toast-mascot" src="' + mascot + '" alt="">' +
        '<span class="gf-toast-tail" aria-hidden="true"></span>' +
        '<div class="gf-toast-body">' + inner + '</div>'
      : inner;
    el.querySelector('.gf-toast-msg').textContent = message;

    el.dismiss = () => {
      el.classList.remove('gf-toast--show');
      setTimeout(() => el.remove(), 450);
    };

    if (sticky) {
      const close = document.createElement('button');
      close.className = 'gf-toast-close';
      close.setAttribute('aria-label', 'Fermer');
      close.textContent = '✕';
      close.addEventListener('click', el.dismiss);
      (el.querySelector('.gf-toast-body') || el).appendChild(close);
    }

    getStack().appendChild(el);
    requestAnimationFrame(() => el.classList.add('gf-toast--show'));
    if (mascot) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(() => el.classList.add('gf-toast--unrolled'), reduce ? 0 : 500);
    }
    if (!sticky) holdOnHover(el, duration);
    return el;
  }
})();
