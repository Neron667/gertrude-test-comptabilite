(function () {
  'use strict';

  const MESSAGES = {
    created: 'Réunion ajoutée.',
    updated: 'Réunion modifiée.',
    deleted: 'Réunion supprimée.',
    rotated: 'Lien remplacé.',
  };

  gfToast.mascot = null;

  const flash = MESSAGES[new URLSearchParams(location.search).get('success')];
  if (flash) {
    gfToast(flash, 'success');
    history.replaceState(null, '', location.pathname);
  }

  const reloadWith = code => { location.href = location.pathname + '?success=' + code; };
  const $ = id => document.getElementById(id);

  const modal = $('agendaModal');
  const form = $('agendaForm');
  const allDay = $('agendaJournee');
  const start = $('agendaDebut');
  const end = $('agendaFin');
  const errorEl = $('agendaError');
  const fields = { titre: $('agendaTitre'), lieu: $('agendaLieu'), lien: $('agendaLien'), description: $('agendaDescription') };
  let editingId = null;

  function setAllDay(checked) {
    allDay.checked = checked;
    const type = checked ? 'date' : 'datetime-local';
    for (const input of [start, end]) {
      const value = input.value;
      input.type = type;
      input.value = checked ? value.slice(0, 10) : value && (value.length === 10 ? value + 'T20:00' : value);
    }
  }

  const pad = n => String(n).padStart(2, '0');
  const toLocalInput = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

  allDay.addEventListener('change', () => setAllDay(allDay.checked));

  // La fin suit le début tant qu'elle ne le dépasse pas : éviter de la ressaisir à chaque changement de date.
  start.addEventListener('change', () => {
    if (!start.value || (end.value && end.value > start.value)) return;
    if (allDay.checked) {
      end.value = start.value;
    } else {
      const next = new Date(start.value);
      next.setHours(next.getHours() + 1);
      end.value = toLocalInput(next);
    }
  });

  function openModal(data) {
    editingId = data ? data.id : null;
    form.reset();
    errorEl.textContent = '';
    setAllDay(data ? data.journee === 'true' : false);
    start.value = data ? data.debut : '';
    end.value = data ? data.fin : '';
    for (const [name, input] of Object.entries(fields)) input.value = data ? data[name] || '' : '';
    $('agendaModalTitle').textContent = data ? 'Modifier la réunion' : 'Nouvelle réunion';
    gfModal.open(modal, { focus: '#agendaTitre', guard: 'Les modifications seront perdues.' });
  }

  $('agendaNew').addEventListener('click', () => openModal(null));
  for (const id of ['agendaModalClose', 'agendaCancel']) {
    $(id).addEventListener('click', () => gfModal.close(modal));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    errorEl.textContent = '';
    const save = $('agendaSave');
    gfApi.busy(save, async () => {
      try {
        await gfApi(editingId ? `/admin/agenda/${editingId}` : '/admin/agenda', {
          method: 'POST',
          json: {
            titre: fields.titre.value,
            journee: allDay.checked,
            debut: start.value,
            fin: end.value,
            lieu: fields.lieu.value,
            lien: fields.lien.value,
            description: fields.description.value,
          },
        });
        gfModal.close(modal, { force: true });
        reloadWith(editingId ? 'updated' : 'created');
      } catch (err) {
        errorEl.textContent = err.message;
      }
    });
  });

  document.addEventListener('click', async event => {
    const editBtn = event.target.closest('[data-agenda-edit]');
    if (editBtn) return openModal(editBtn.dataset);

    const deleteBtn = event.target.closest('[data-agenda-delete]');
    if (!deleteBtn) return;
    const confirmed = await gfConfirm({
      title: 'Supprimer cette réunion ?',
      message: `« ${deleteBtn.dataset.titre} » disparaîtra des agendas abonnés à leur prochaine mise à jour.`,
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await gfApi(`/admin/agenda/${deleteBtn.dataset.id}/delete`, { method: 'POST' });
      reloadWith('deleted');
    } catch (err) {
      gfToast(err.message, 'error');
    }
  });

  $('agendaCopy').addEventListener('click', async () => {
    const input = $('agendaLink');
    try {
      await navigator.clipboard.writeText(input.value);
      gfToast('Lien copié.', 'success');
    } catch {
      input.focus();
      input.select();
    }
  });

  $('agendaRotate').addEventListener('click', async () => {
    const confirmed = await gfConfirm({
      title: 'Remplacer le lien ?',
      message: 'Les abonnements existants cesseront de se mettre à jour. Chaque personne devra s\'abonner au nouveau lien.',
      confirmLabel: 'Remplacer',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await gfApi('/admin/agenda/lien/renouveler', { method: 'POST' });
      reloadWith('rotated');
    } catch (err) {
      gfToast(err.message, 'error');
    }
  });
})();
