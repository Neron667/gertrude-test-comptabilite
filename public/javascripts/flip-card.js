// Animation FLIP des cartes artistes (recto/verso) — partagée accueil + lineup.
// Au clic : la carte d'origine est masquée et un clone fixed est animé entre
// sa position dans la grille et le centre de l'écran, avec rotation simultanée.
function gfFlipCard({
  cardSelector,
  innerSelector,
  backdropClass,
  cloneClass,
  ratio  = 4 / 3, // hauteur du clone = largeur × ratio (doit suivre l'aspect-ratio des cartes)
  moveMs = 600,   // déplacement/échelle du clone
  flipMs = 750    // rotation, légèrement plus longue pour un effet feuilleté
}) {
  const backdrop = document.createElement('div');
  backdrop.className = backdropClass;
  document.body.appendChild(backdrop);

  // Sortie douce et longue (easeOutQuint) : démarrage vif, atterrissage très progressif
  const EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
  let activeCard  = null;
  let activeClone = null;

  function expandCard(card) {
    const first = card.getBoundingClientRect();

    let targetW = Math.min(window.innerWidth * 0.85, 480);
    let targetH = targetW * ratio;
    // La carte agrandie doit tenir dans l'écran (petits écrans, paysage)
    const maxH = window.innerHeight * 0.85;
    if (targetH > maxH) {
      targetH = maxH;
      targetW = targetH / ratio;
    }

    const clone = card.cloneNode(true);
    clone.classList.add(cloneClass);
    clone.style.position = 'fixed';
    // Centrage en % : sur mobile, la barre d'URL se rétracte pendant
    // l'interaction et change la hauteur du viewport — un top figé en px
    // laisserait la carte au-dessus du centre réel
    clone.style.top      = `calc(50% - ${targetH / 2}px)`;
    clone.style.left     = `calc(50% - ${targetW / 2}px)`;
    clone.style.width    = targetW + 'px';
    clone.style.height   = targetH + 'px';
    clone.style.margin   = '0';
    clone.style.zIndex   = '900';
    clone.style.transition = 'none';

    document.body.appendChild(clone);

    // FLIP invert : le clone paraît à la position d'origine
    // (destination mesurée après insertion, fiable quel que soit le viewport)
    const target = clone.getBoundingClientRect();
    const dx = (first.left + first.width  / 2) - (target.left + target.width  / 2);
    const dy = (first.top  + first.height / 2) - (target.top  + target.height / 2);
    const sx = first.width  / target.width;
    const sy = first.height / target.height;
    clone.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
    // Compense la disparition de la barre de scroll — évite le saut de mise en page
    const scrollbarW = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (scrollbarW > 0) document.body.style.paddingRight = scrollbarW + 'px';
    card.style.visibility = 'hidden';
    activeCard  = card;
    activeClone = clone;
    backdrop.classList.add('active'); // fondu CSS

    // Force reflow avant de jouer l'animation
    clone.getBoundingClientRect();

    const inner = clone.querySelector(innerSelector);
    inner.style.transition = `transform ${flipMs}ms ${EASING}`;
    inner.classList.add('flipped');
    clone.style.transition = `transform ${moveMs}ms ${EASING}`;
    clone.style.transform  = 'none';

    clone.addEventListener('click', (e) => {
      if (e.target.closest('form')) return; // boutons admin — pas de fermeture
      collapseCard();
    });
    clone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); collapseCard(); }
    });
    clone.focus({ preventScroll: true });
  }

  function collapseCard() {
    if (!activeCard || !activeClone) return;
    const card  = activeCard;
    const clone = activeClone;
    activeCard  = null;
    activeClone = null;

    const last      = card.getBoundingClientRect();
    const cloneRect = clone.getBoundingClientRect();

    const dx = (last.left + last.width  / 2) - (cloneRect.left + cloneRect.width  / 2);
    const dy = (last.top  + last.height / 2) - (cloneRect.top  + cloneRect.height / 2);
    const sx = last.width  / cloneRect.width;
    const sy = last.height / cloneRect.height;

    const inner = clone.querySelector(innerSelector);
    inner.style.transition = `transform ${moveMs}ms ${EASING}`;
    inner.classList.remove('flipped');
    clone.style.transition = `transform ${moveMs}ms ${EASING}`;
    clone.style.transform  = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;

    // Le backdrop s'estompe pendant que la carte revient (pas après)
    backdrop.classList.remove('active');

    // Fallback : si transitionend ne tire pas (onglet caché…), on nettoie
    // quand même pour ne pas laisser la page bloquée en overflow:hidden
    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      clone.remove();
      card.style.visibility = '';
      document.body.style.overflow = '';
      document.body.style.paddingRight = '';
      card.focus({ preventScroll: true });
    }
    clone.addEventListener('transitionend', function onEnd(e) {
      if (e.target !== clone || e.propertyName !== 'transform') return;
      clone.removeEventListener('transitionend', onEnd);
      cleanup();
    });
    setTimeout(cleanup, moveMs + 200);
  }

  document.querySelectorAll(cardSelector).forEach(card => {
    card.addEventListener('click', function (e) {
      if (e.target.closest('form')) return; // boutons admin (suppression) — pas d'animation
      e.stopPropagation();
      if (activeClone) collapseCard();
      else expandCard(this);
    });
    card.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (activeClone) collapseCard();
      else expandCard(this);
    });
  });

  backdrop.addEventListener('click', collapseCard);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && activeClone) collapseCard(); });
}
