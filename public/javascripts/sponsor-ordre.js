(function () {
  'use strict';

  gfToast.mascot = null;
  const grid = document.getElementById('soGrid');
  if (!grid) return;
  const cards = () => [...grid.querySelectorAll('.admin-sponsor-card')];

  async function saveOrder() {
    try {
      await gfApi('/admin/sponsors/ordre', { method: 'POST', json: { ids: cards().map(card => Number(card.dataset.id)) } });
    } catch (err) {
      gfToast(err.message, 'error');
    }
  }

  grid.addEventListener('click', event => {
    const button = event.target.closest('[data-move]');
    if (!button) return;
    const card = button.closest('.admin-sponsor-card');
    const step = Number(button.dataset.move);
    const sibling = step < 0 ? card.previousElementSibling : card.nextElementSibling;
    if (!sibling) return;
    if (step < 0) sibling.before(card); else sibling.after(card);
    button.focus();
    saveOrder();
  });

  let dragged = null;
  const clearOver = () => cards().forEach(card => card.classList.remove('drag-over'));
  grid.addEventListener('dragstart', event => {
    dragged = event.target.closest('.admin-sponsor-card');
    if (!dragged) return;
    event.dataTransfer.effectAllowed = 'move';
    setTimeout(() => dragged && dragged.classList.add('dragging'), 0);
  });
  grid.addEventListener('dragend', () => {
    if (dragged) dragged.classList.remove('dragging');
    dragged = null;
    clearOver();
  });
  grid.addEventListener('dragover', event => {
    const card = event.target.closest('.admin-sponsor-card');
    if (!card || !dragged) return;
    event.preventDefault();
    clearOver();
    if (card !== dragged) card.classList.add('drag-over');
  });
  grid.addEventListener('drop', event => {
    const card = event.target.closest('.admin-sponsor-card');
    if (!card || !dragged || card === dragged) return;
    event.preventDefault();
    const list = cards();
    if (list.indexOf(dragged) < list.indexOf(card)) card.after(dragged); else card.before(dragged);
    clearOver();
    saveOrder();
  });
})();
