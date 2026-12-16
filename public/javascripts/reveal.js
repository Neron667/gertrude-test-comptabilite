// Module d'apparition au scroll — partagé accueil + billets + galerie + info.
// Observe les éléments .reveal / .reveal-left et leur ajoute .visible une fois
// à l'écran (puis cesse de les observer). API globale : gfReveal(opts).
//
// Options : selector, threshold, rootMargin, stagger (ms entre chaque élément
// d'un même lot ; sinon le délai vient de la variable CSS --delay).
//
// Auto-init au chargement sur .reveal / .reveal-left. Un élément marqué
// data-reveal-manual est ignoré par l'auto-init et doit être révélé par un
// appel gfReveal() dédié (cas de la galerie, qui veut une cascade).
(function () {
  function gfReveal(opts) {
    const options    = opts || {};
    const selector   = options.selector || '.reveal:not([data-reveal-manual]), .reveal-left:not([data-reveal-manual])';
    const threshold  = options.threshold != null ? options.threshold : 0.15;
    const rootMargin = options.rootMargin || '0px';
    const stagger    = options.stagger || 0;
    const els        = document.querySelectorAll(selector);
    if (!els.length) return;

    // Sans IntersectionObserver (très vieux navigateurs) : on révèle tout.
    if (!('IntersectionObserver' in window)) {
      els.forEach(el => el.classList.add('visible'));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      let i = 0;
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        if (stagger) {
          el.style.transitionDelay = (i++ * stagger) + 'ms';
        } else {
          const delay = el.style.getPropertyValue('--delay');
          if (delay) el.style.transitionDelay = delay;
        }
        el.classList.add('visible');
        observer.unobserve(el);
      });
    }, { threshold, rootMargin });

    els.forEach(el => observer.observe(el));
  }

  // Auto-init : révèle les éléments présents au chargement de la page.
  document.addEventListener('DOMContentLoaded', () => gfReveal());

  window.gfReveal = gfReveal;
})();
