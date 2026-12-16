/* Panel : votes des assemblées générales.
   Liste (/admin/votes) : création d'une assemblée.
   Assemblée (/admin/votes/:id) : rendu depuis GET /admin/votes/:id/data, rechargé toutes les
   5 s pendant un vote ou un envoi de liens, toutes les 30 s sinon, jamais en onglet caché. */
(function () {
  'use strict';

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);
  const esc = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const plural = (n, one, many) => n + ' ' + (n > 1 ? many || one + 's' : one);

  /* ── Modale d'assemblée (création et modification) ── */
  const vaModal = $('vaModal');
  const vaForm = $('vaForm');
  let editingAssemblee = null;

  function openAssembleeModal(assemblee) {
    editingAssemblee = assemblee;
    vaForm.reset();
    $('vaError').textContent = '';
    $('vaModalTitle').textContent = assemblee ? 'Modifier l\'assemblée' : 'Nouvelle assemblée';
    $('vaTitre').value = assemblee ? assemblee.titre : '';
    $('vaDate').value = assemblee ? assemblee.dateInput || '' : '';
    $('vaLieu').value = assemblee ? assemblee.lieu || '' : '';
    $('vaMessage').value = assemblee ? assemblee.message || '' : '';
    $('vaMax').value = assemblee ? assemblee.maxProcurations : 1;
    gfModal.open(vaModal, { focus: '#vaTitre', guard: 'Les modifications seront perdues.' });
  }

  document.querySelectorAll('[data-va-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(vaModal)));
  vaForm.addEventListener('submit', event => {
    event.preventDefault();
    $('vaError').textContent = '';
    gfApi.busy($('vaSave'), async () => {
      try {
        const res = await gfApi(editingAssemblee ? '/admin/votes/' + editingAssemblee.id : '/admin/votes', {
          method: 'POST',
          json: {
            titre: $('vaTitre').value,
            date: $('vaDate').value,
            lieu: $('vaLieu').value,
            message: $('vaMessage').value,
            max_procurations: Number($('vaMax').value),
          },
        });
        gfModal.close(vaModal, { force: true });
        if (!editingAssemblee) { location.href = '/admin/votes/' + res.id + '?success=created'; return; }
        gfToast('Assemblée modifiée.', 'success');
        refresh();
      } catch (err) {
        $('vaError').textContent = err.message;
      }
    });
  });

  if ($('vaNew')) $('vaNew').addEventListener('click', () => openAssembleeModal(null));

  const dataEl = $('vaData');
  if (!dataEl) return;

  /* ── Page d'une assemblée ── */
  let data = JSON.parse(dataEl.textContent);
  const base = '/admin/votes/' + data.assemblee.id;
  const CHOIX = { pour: 'Pour', contre: 'Contre', abstention: 'Abstention' };
  const STATUT_BADGE = { brouillon: 'badge-neutral', ouverte: 'badge-success', close: 'badge-neutral' };

  const nomOf = id => (data.membres.find(m => m.id === id) || {}).nom || 'Membre retiré';

  async function refresh(periodic) {
    try {
      data = await gfApi(base + '/data');
      render(periodic === true);
    } catch (err) {
      if (/introuvable/i.test(err.message)) location.href = '/admin/votes';
    }
  }

  async function act(url, success, options) {
    try {
      const res = await gfApi(url, { method: 'POST', ...(options || {}) });
      if (success) gfToast(success, 'success');
      await refresh();
      return res;
    } catch (err) {
      gfToast(err.message, 'error');
      return null;
    }
  }

  function renderHead() {
    const a = data.assemblee;
    $('vaTitle').textContent = a.titre;
    document.title = a.titre + ' | Panel Gertrude Festival';
    $('vaSub').textContent = [a.date, a.lieu, a.closed ? 'Clôturée le ' + a.clotureeLe : null, a.empreinte ? 'Registre scellé ' + a.empreinte.slice(0, 16) + '…' : null].filter(Boolean).join(' · ');
    document.querySelectorAll('[data-open-only]').forEach(node => { node.hidden = a.closed; });
    $('vaEdit').hidden = a.closed;
    $('vaClose').hidden = a.closed;
    $('vaPv').hidden = !a.empreinte;
    const send = $('vaSend');
    send.hidden = a.closed || !data.stats.sansLien;
    send.disabled = data.stats.envoiEnCours;
    send.textContent = data.stats.envoiEnCours ? 'Envoi en cours' : 'Envoyer les liens (' + data.stats.sansLien + ')';
  }

  function renderKpis() {
    const s = data.stats;
    const ouvertes = data.resolutions.filter(r => r.statut === 'ouverte').length;
    const kpi = (label, value, note) => '<div class="kpi"><span class="kpi-label">' + esc(label) + '</span><span class="kpi-value">' + esc(value) + '</span>' + (note ? '<span class="kpi-note">' + esc(note) + '</span>' : '') + '</div>';
    $('vaKpis').innerHTML =
      kpi('Membres', s.membres) +
      kpi('Liens ouverts', s.ouverts, s.membres ? Math.round((s.ouverts / s.membres) * 100) + ' %' : null) +
      kpi('Procurations', s.procurations, data.assemblee.maxProcurations ? 'Au plus ' + data.assemblee.maxProcurations + ' par membre' : 'Désactivées') +
      kpi('Votes ouverts', ouvertes);
  }

  function voterList(resolution, open) {
    const marks = new Map(resolution.emargements.map(e => [e.membreId, e]));
    const rows = data.membres.map(m => {
      const mark = marks.get(m.id);
      let state = '<span class="text-muted">N\'a pas voté</span>';
      if (mark) {
        state = mark.choix ? '<strong>' + esc(CHOIX[mark.choix]) + '</strong>' : 'A voté';
        if (mark.voteParId) state += ' <span class="text-muted">par ' + esc(nomOf(mark.voteParId)) + '</span>';
      }
      return '<li><span>' + esc(m.nom) + '</span><span>' + state + '</span></li>';
    }).join('');
    const label = resolution.statut === 'close' && !resolution.secret ? 'Votes nominatifs' : 'Votants';
    return '<details class="va-voters" data-voters="' + resolution.id + '"' + (open ? ' open' : '') + '><summary>' + label + '</summary><ul>' + rows + '</ul></details>';
  }

  function resultHtml(resolution) {
    const r = resolution.result;
    const total = r.pour + r.contre + r.abstention;
    const bar = choix => {
      const share = total ? Math.round((r[choix] / total) * 100) : 0;
      return '<li class="va-bar va-bar--' + choix + '"><span>' + CHOIX[choix] + '</span><span class="va-bar-track" aria-hidden="true"><span style="width:' + share + '%"></span></span><strong>' + r[choix] + '</strong></li>';
    };
    return '<div class="va-result"><span class="badge ' + (r.adopted ? 'badge-success' : 'badge-danger') + '">' + (r.adopted ? 'Adoptée' : 'Rejetée') + '</span>' +
      '<ul class="va-bars">' + bar('pour') + bar('contre') + bar('abstention') + '</ul>' +
      '<p class="page-sub">Votants : ' + r.votants + ' sur ' + r.membres + '</p>' + sealHtml(resolution) + '</div>';
  }

  // Scellé posé à la clôture : registre identique, autant de bulletins que de votants,
  // décompte égal au recomptage des bulletins.
  function sealHtml(resolution) {
    const c = resolution.controle;
    if (!c || !c.scelle) return '';
    return '<p class="va-seal"><span class="badge ' + (c.conforme ? 'badge-success' : 'badge-danger') + '">' +
      (c.conforme ? 'Registre conforme' : 'Écart dans le registre') + '</span>' +
      '<span class="text-muted">Empreinte <code title="' + esc(c.empreinte) + '">' + esc(c.empreinte.slice(0, 16)) + '…</code></span></p>';
  }

  const label = r => r.numero + (r.numero.includes('.') ? ' ' : '. ') + r.titre;

  const menuHtml = (label, items) => !items ? '' : '<div class="row-menu"><button type="button" class="admin-icon-btn" data-row-menu aria-haspopup="true" aria-expanded="false" aria-label="Plus d\'actions : ' + esc(label) + '" title="Plus d\'actions"><svg class="ic" aria-hidden="true"><use href="#i-ellipsis"/></svg></button>' +
    '<div class="row-menu-list" hidden>' + items + '</div></div>';

  const moveItems = (r, index, count) =>
    (index > 0 ? '<button type="button" data-res-move="' + r.id + '" data-sens="-1">Monter</button>' : '') +
    (index < count - 1 ? '<button type="button" data-res-move="' + r.id + '" data-sens="1">Descendre</button>' : '');

  // Carte d'une résolution, seule ou sous-vote d'un point (siblingOpen : un autre sous-vote du point est ouvert).
  function resolutionCard(r, index, count, opened, siblingOpen) {
    const closed = data.assemblee.closed;
    const badges = '<span class="badge ' + STATUT_BADGE[r.statut] + '">' + esc(closed && r.statut === 'brouillon' ? 'Non soumise' : r.statutLabel) + '</span>' +
      '<span class="badge badge-neutral">' + (r.secret ? 'Secret' : 'Nominatif') + '</span>' +
      '<span class="badge badge-neutral">' + esc(r.majoriteLabel) + '</span>';
    let actions = '';
    if (!closed && r.statut === 'brouillon') {
      actions = (siblingOpen ? '' : '<button type="button" class="btn ' + (r.parentId ? 'btn-secondary' : 'btn-primary') + ' btn-sm" data-res-open="' + r.id + '">Ouvrir le vote</button>') +
        '<button type="button" class="btn btn-secondary btn-sm" data-res-edit="' + r.id + '">Modifier</button>';
    }
    if (r.statut === 'ouverte') {
      actions = '<button type="button" class="btn btn-primary btn-sm" data-res-close="' + r.id + '">Clôturer le vote</button>';
    }
    const items = closed ? '' : moveItems(r, index, count) +
      (r.statut === 'brouillon' ? '<button type="button" class="row-menu-danger" data-res-delete="' + r.id + '">Supprimer</button>' : '');
    let body = '';
    if (r.description) body += '<p class="va-res-desc">' + esc(r.description) + '</p>';
    if (r.statut === 'ouverte') {
      const share = data.stats.membres ? Math.round((r.votants / data.stats.membres) * 100) : 0;
      body += '<div class="va-progress"><span class="va-bar-track" aria-hidden="true"><span style="width:' + share + '%"></span></span><span>' + r.votants + ' votants sur ' + data.stats.membres + '</span></div>';
    }
    if (r.result) body += resultHtml(r);
    if (r.statut !== 'brouillon') body += voterList(r, opened.has(String(r.id)));
    const Heading = r.parentId ? 'h3' : 'h2';
    return '<article class="va-res' + (r.parentId ? ' va-res--sub' : '') + (r.statut === 'ouverte' ? ' is-open' : '') + '">' +
      '<div class="va-res-head"><' + Heading + ' class="va-res-title">' + esc(label(r)) + '</' + Heading + '><div class="va-res-actions">' + actions + menuHtml(r.titre, items) + '</div></div>' +
      '<div class="va-badges">' + badges + (r.ouverteLe ? '<span class="text-muted">Ouvert le ' + esc(r.ouverteLe) + (r.closeLe ? ', clos le ' + esc(r.closeLe) : '') + '</span>' : '') + '</div>' +
      body + '</article>';
  }

  // Un point : ses sous-votes se votent un à un, le bouton du point enchaîne le suivant.
  function pointCard(point, index, count, opened) {
    const closed = data.assemblee.closed;
    const children = data.resolutions.filter(r => r.parentId === point.id);
    const current = children.find(r => r.statut === 'ouverte');
    const next = children.find(r => r.statut === 'brouillon');
    const done = children.filter(r => r.statut === 'close').length;
    let actions = '';
    if (!closed && current) {
      actions = '<button type="button" class="btn btn-primary btn-sm" data-res-close="' + current.id + '">Clôturer le vote ' + esc(current.numero) + '</button>';
    } else if (!closed && next) {
      actions = '<button type="button" class="btn btn-primary btn-sm" data-point-next="' + point.id + '">' + (done ? 'Ouvrir le vote suivant' : 'Ouvrir le premier vote') + ' (' + esc(next.numero) + ')</button>';
    }
    if (!closed) actions += '<button type="button" class="btn btn-secondary btn-sm" data-point-add="' + point.id + '">Ajouter un sous-vote</button>';
    const started = children.some(r => r.statut !== 'brouillon');
    const items = closed ? '' :
      '<button type="button" data-res-edit="' + point.id + '">Modifier</button>' + moveItems(point, index, count) +
      (started ? '' : '<button type="button" class="row-menu-danger" data-res-delete="' + point.id + '">Supprimer</button>');
    const progress = children.length
      ? (done === children.length ? 'Tous les sous-votes sont clos' : done + ' sur ' + plural(children.length, 'sous-vote') + ' clos')
      : 'Aucun sous-vote';
    return '<section class="va-point' + (current ? ' is-open' : '') + '" aria-labelledby="va-point-' + point.id + '">' +
      '<div class="va-res-head"><h2 class="va-res-title" id="va-point-' + point.id + '">' + esc(label(point)) + '</h2><div class="va-res-actions">' + actions + menuHtml(point.titre, items) + '</div></div>' +
      '<div class="va-badges"><span class="badge badge-neutral">Point à sous-votes</span><span class="text-muted">' + esc(progress) + '</span></div>' +
      (point.description ? '<p class="va-res-desc">' + esc(point.description) + '</p>' : '') +
      '<div class="va-subs">' + children.map((r, i) => resolutionCard(r, i, children.length, opened, Boolean(current) && current !== r)).join('') + '</div>' +
      '</section>';
  }

  function renderResolutions() {
    const top = data.resolutions.filter(r => !r.parentId);
    if (!top.length) {
      $('vaResolutions').innerHTML = '<div class="empty-state">Aucune résolution.</div>';
      return;
    }
    const opened = new Set([...document.querySelectorAll('[data-voters][open]')].map(node => node.dataset.voters));
    $('vaResolutions').innerHTML = top.map((r, i) => (r.estPoint ? pointCard(r, i, top.length, opened) : resolutionCard(r, i, top.length, opened, false))).join('');
  }

  function linkState(m) {
    if (m.viewed) return '<span class="badge badge-success">Ouvert</span>';
    if (m.emailSent === true) return '<span class="badge badge-neutral">Envoyé</span>';
    if (m.emailSent === false) return '<span class="badge badge-danger">Échec d\'envoi</span>';
    return '<span class="badge badge-pending">' + (m.email ? 'Non envoyé' : 'Sans email') + '</span>';
  }

  function renderMembres() {
    const closed = data.assemblee.closed;
    if (!data.membres.length) {
      $('vaMembres').innerHTML = '<div class="empty-state">Aucun membre.</div>';
      return;
    }
    const query = $('vaSearch').value.trim().toLowerCase();
    const shown = data.membres.filter(m => !query || (m.nom + ' ' + (m.email || '')).toLowerCase().includes(query));
    const rows = shown.map(m => {
      const held = data.membres.filter(x => x.mandataireId === m.id).map(x => esc(x.nom));
      let proxy = '';
      if (m.mandataireId) proxy = 'Donne procuration à <strong>' + esc(nomOf(m.mandataireId)) + '</strong>' + (m.procurationPar === 'equipe' ? ' <span class="text-muted">(enregistrée par l\'équipe)</span>' : '');
      if (held.length) proxy += (proxy ? '<br>' : '') + 'Porte la procuration de ' + held.join(', ');
      const menu = '<div class="row-menu"><button type="button" class="admin-icon-btn" data-row-menu aria-haspopup="true" aria-expanded="false" aria-label="Plus d\'actions : ' + esc(m.nom) + '" title="Plus d\'actions"><svg class="ic" aria-hidden="true"><use href="#i-ellipsis"/></svg></button>' +
        '<div class="row-menu-list" hidden>' +
        (m.email ? '<button type="button" data-mb-send="' + m.id + '">' + (m.emailSent ? 'Renvoyer le lien' : 'Envoyer le lien') + '</button>' : '') +
        (m.mandataireId ? '<button type="button" data-mb-unproxy="' + m.id + '">Retirer la procuration</button>' : '') +
        '<button type="button" class="row-menu-danger" data-mb-rotate="' + m.id + '">Remplacer le lien</button>' +
        '<button type="button" class="row-menu-danger" data-mb-delete="' + m.id + '">Retirer le membre</button>' +
        '</div></div>';
      return '<tr>' +
        '<td data-label="Membre"><strong>' + esc(m.nom) + '</strong>' + (m.email ? '<br><span class="text-muted">' + esc(m.email) + '</span>' : '') + '</td>' +
        '<td data-label="Lien">' + linkState(m) + '</td>' +
        '<td data-label="Procuration">' + (proxy || '<span class="text-muted">Aucune</span>') + '</td>' +
        '<td class="va-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-mb-copy="' + m.id + '" aria-label="Copier le lien : ' + esc(m.nom) + '">Copier le lien</button>' + (closed ? '' : menu) + '</td>' +
        '</tr>';
    }).join('');
    $('vaMembres').innerHTML = '<div class="admin-table-card"><table class="admin-table admin-table--cards">' +
      '<thead><tr><th scope="col">Membre</th><th scope="col">Lien</th><th scope="col">Procuration</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table>' +
      (shown.length ? '' : '<p class="empty-state">Aucun membre pour cette recherche.</p>') + '</div>';
  }

  // Le rechargement périodique ne remplace pas une zone dont un menu est ouvert ; après une action,
  // tout est redessiné. Les listes de votants dépliées le restent.
  function render(periodic) {
    renderHead();
    renderKpis();
    const busy = zone => periodic && zone.querySelector('[data-row-menu][aria-expanded="true"]');
    if (!busy($('vaResolutions'))) renderResolutions();
    if (!busy($('vaMembres'))) renderMembres();
  }

  /* ── Onglets ── */
  document.querySelectorAll('[data-va-tab]').forEach(tab => tab.addEventListener('click', () => {
    document.querySelectorAll('[data-va-tab]').forEach(other => {
      const on = other === tab;
      other.classList.toggle('is-on', on);
      other.setAttribute('aria-selected', on ? 'true' : 'false');
      $(other.getAttribute('aria-controls')).hidden = !on;
    });
  }));
  $('vaSearch').addEventListener('input', renderMembres);

  /* ── Assemblée ── */
  $('vaEdit').addEventListener('click', () => openAssembleeModal(data.assemblee));

  $('vaSend').addEventListener('click', async () => {
    const n = data.stats.sansLien;
    const ok = await gfConfirm({
      title: 'Envoyer les liens ?',
      message: plural(n, 'membre') + ' ' + (n > 1 ? 'recevront' : 'recevra') + ' son lien de vote personnel par email.',
      confirmLabel: 'Envoyer',
    });
    if (ok) act(base + '/envoyer', 'Envoi lancé.');
  });

  $('vaClose').addEventListener('click', async () => {
    const ouvertes = data.resolutions.filter(r => r.statut === 'ouverte').length;
    const ok = await gfConfirm({
      title: 'Clôturer l\'assemblée ?',
      message: (ouvertes ? 'Les votes ouverts seront clos. ' : '') + 'Plus aucun vote ni procuration ne sera possible. Le registre est scellé et le procès-verbal des votes devient disponible. Les liens montrent les résultats pendant 30 jours.',
      confirmLabel: 'Clôturer',
      danger: true,
    });
    if (ok) act(base + '/cloturer', 'Assemblée clôturée.');
  });

  $('vaDelete').addEventListener('click', async () => {
    const ok = await gfConfirm({
      title: 'Supprimer cette assemblée ?',
      message: 'Membres, procurations, résolutions et résultats seront effacés. Les liens cesseront de fonctionner.',
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    try {
      await gfApi(base + '/delete', { method: 'POST' });
      location.href = '/admin/votes';
    } catch (err) {
      gfToast(err.message, 'error');
    }
  });

  /* ── Résolutions ── */
  const vrModal = $('vrModal');
  let editingRes = null;
  let newKind = null;

  // kind : 'resolution', 'point' ou 'sub' ; un sous-vote reprend le mode et la majorité de son point.
  function openResolutionModal(resolution, kind, parent) {
    editingRes = resolution;
    newKind = resolution ? null : { kind, parent };
    const isPoint = resolution ? resolution.estPoint : kind === 'point';
    const isSub = resolution ? Boolean(resolution.parentId) : kind === 'sub';
    const point = isSub ? (parent || data.resolutions.find(r => r.id === resolution.parentId)) : null;
    const defaults = resolution || point;
    $('vrForm').reset();
    $('vrError').textContent = '';
    $('vrModalTitle').textContent = isPoint
      ? (resolution ? 'Modifier le point' : 'Nouveau point à sous-votes')
      : isSub ? (resolution ? 'Modifier le sous-vote' : 'Nouveau sous-vote') : (resolution ? 'Modifier la résolution' : 'Nouvelle résolution');
    $('vrContext').textContent = isPoint
      ? 'Chaque sous-vote est voté à son tour. Mode et majorité sont repris par défaut dans les sous-votes.'
      : isSub ? 'Point : ' + label(point) : '';
    $('vrContext').hidden = !isPoint && !isSub;
    $('vrDescLabelText').textContent = isPoint ? 'Présentation' : 'Texte soumis au vote';
    $('vrModeLegend').textContent = isPoint ? 'Mode proposé aux sous-votes' : 'Mode de vote';
    $('vrMajLabel').textContent = isPoint ? 'Majorité proposée aux sous-votes' : 'Majorité requise';
    $('vrTitre').value = resolution ? resolution.titre : '';
    $('vrDescription').value = resolution ? resolution.description || '' : '';
    $('vrMajorite').value = defaults ? defaults.majorite : 'simple';
    const secret = defaults ? defaults.secret : true;
    $('vrForm').querySelector('input[name="secret"][value="' + secret + '"]').checked = true;
    gfModal.open(vrModal, { focus: '#vrTitre', guard: 'Les modifications seront perdues.' });
  }

  $('vaNewRes').addEventListener('click', () => openResolutionModal(null, 'resolution'));
  $('vaNewPoint').addEventListener('click', () => openResolutionModal(null, 'point'));
  document.querySelectorAll('[data-vr-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(vrModal)));
  $('vrForm').addEventListener('submit', event => {
    event.preventDefault();
    $('vrError').textContent = '';
    gfApi.busy($('vrSave'), async () => {
      try {
        await gfApi(editingRes ? base + '/resolutions/' + editingRes.id : base + '/resolutions', {
          method: 'POST',
          json: {
            titre: $('vrTitre').value,
            description: $('vrDescription').value,
            secret: $('vrForm').querySelector('input[name="secret"]:checked').value === 'true',
            majorite: $('vrMajorite').value,
            point: Boolean(newKind && newKind.kind === 'point'),
            parent: newKind && newKind.kind === 'sub' ? newKind.parent.id : null,
          },
        });
        gfModal.close(vrModal, { force: true });
        const what = (editingRes ? editingRes.estPoint : newKind.kind === 'point') ? 'Point'
          : (editingRes ? editingRes.parentId : newKind.kind === 'sub') ? 'Sous-vote' : 'Résolution';
        gfToast(what + (editingRes ? ' modifié' : ' ajouté') + (what === 'Résolution' ? 'e.' : '.'), 'success');
        refresh();
      } catch (err) {
        $('vrError').textContent = err.message;
      }
    });
  });

  /* ── Membres ── */
  const vmModal = $('vmModal');
  $('vaAddMembers').addEventListener('click', () => {
    $('vmForm').reset();
    $('vmError').textContent = '';
    gfModal.open(vmModal, { focus: '#vmLignes', guard: 'Les modifications seront perdues.' });
  });
  document.querySelectorAll('[data-vm-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(vmModal)));
  $('vmForm').addEventListener('submit', event => {
    event.preventDefault();
    $('vmError').textContent = '';
    gfApi.busy($('vmSave'), async () => {
      try {
        const res = await gfApi(base + '/membres', { method: 'POST', json: { lignes: $('vmLignes').value } });
        gfModal.close(vmModal, { force: true });
        gfToast(plural(res.count, 'membre ajouté', 'membres ajoutés') + '.', 'success');
        refresh();
      } catch (err) {
        $('vmError').textContent = err.message;
      }
    });
  });

  /* ── Procuration saisie par l'équipe ── */
  const vpModal = $('vpModal');
  $('vaNewProxy').addEventListener('click', () => {
    const holders = new Set(data.membres.map(m => m.mandataireId).filter(Boolean));
    const option = m => '<option value="' + m.id + '">' + esc(m.nom) + '</option>';
    const free = data.membres.filter(m => !m.mandataireId);
    $('vpMandant').innerHTML = '<option value="">Choisir un membre</option>' + free.filter(m => !holders.has(m.id)).map(option).join('');
    $('vpMandataire').innerHTML = '<option value="">Choisir un membre</option>' + free.map(option).join('');
    $('vpError').textContent = '';
    gfModal.open(vpModal, { focus: '#vpMandant' });
  });
  document.querySelectorAll('[data-vp-close]').forEach(btn => btn.addEventListener('click', () => gfModal.close(vpModal)));
  $('vpForm').addEventListener('submit', event => {
    event.preventDefault();
    $('vpError').textContent = '';
    if (!$('vpMandant').value || !$('vpMandataire').value) {
      $('vpError').textContent = 'Choisir le mandant et le mandataire.';
      return;
    }
    gfApi.busy($('vpSave'), async () => {
      try {
        await gfApi(base + '/procurations', { method: 'POST', json: { mandant: Number($('vpMandant').value), mandataire: Number($('vpMandataire').value) } });
        gfModal.close(vpModal, { force: true });
        gfToast('Procuration enregistrée.', 'success');
        refresh();
      } catch (err) {
        $('vpError').textContent = err.message;
      }
    });
  });

  /* ── Actions des listes ── */
  document.addEventListener('click', async event => {
    const target = event.target.closest('[data-point-next],[data-point-add],[data-res-open],[data-res-close],[data-res-edit],[data-res-delete],[data-res-move],[data-mb-copy],[data-mb-send],[data-mb-unproxy],[data-mb-rotate],[data-mb-delete]');
    if (!target) return;
    const d = target.dataset;
    const resolution = id => data.resolutions.find(r => r.id === Number(id));
    const membre = id => data.membres.find(m => m.id === Number(id));

    if (d.resOpen) {
      const r = resolution(d.resOpen);
      const ok = await gfConfirm({
        title: 'Ouvrir le vote ?',
        message: '« ' + r.titre + ' » : vote ' + (r.secret ? 'secret' : 'nominatif') + ', ' + r.majoriteLabel.toLowerCase() + '. Une fois ouvert, le vote ne se modifie plus.',
        confirmLabel: 'Ouvrir le vote',
      });
      if (ok) gfApi.busy(target, () => act(base + '/resolutions/' + r.id + '/ouvrir', 'Vote ouvert.'));
    } else if (d.resClose) {
      const r = resolution(d.resClose);
      const ok = await gfConfirm({
        title: 'Clôturer le vote ?',
        message: r.votants + ' votants sur ' + data.stats.membres + '. Les voix restantes ne pourront plus voter sur « ' + r.titre + ' ».',
        confirmLabel: 'Clôturer le vote',
        danger: true,
      });
      if (ok) gfApi.busy(target, () => act(base + '/resolutions/' + r.id + '/cloturer', 'Vote clos.'));
    } else if (d.pointNext) {
      const res = await gfApi.busy(target, () => act(base + '/resolutions/' + d.pointNext + '/suivant', null));
      if (res) gfToast('Vote ouvert : ' + res.titre, 'success');
    } else if (d.pointAdd) {
      openResolutionModal(null, 'sub', resolution(d.pointAdd));
    } else if (d.resEdit) {
      openResolutionModal(resolution(d.resEdit));
    } else if (d.resMove) {
      act(base + '/resolutions/' + d.resMove + '/deplacer', null, { json: { sens: Number(d.sens) } });
    } else if (d.resDelete) {
      const r = resolution(d.resDelete);
      const ok = await gfConfirm({
        title: r.estPoint ? 'Supprimer ce point ?' : 'Supprimer cette résolution ?',
        message: '« ' + r.titre + ' »' + (r.estPoint ? ' et ses sous-votes.' : ''),
        confirmLabel: 'Supprimer',
        danger: true,
      });
      if (ok) act(base + '/resolutions/' + r.id + '/delete', r.estPoint ? 'Point supprimé.' : 'Résolution supprimée.');
    } else if (d.mbCopy) {
      try {
        const { url } = await gfApi(base + '/membres/' + d.mbCopy + '/lien');
        try {
          await navigator.clipboard.writeText(url);
          gfToast('Lien copié.', 'success');
        } catch {
          await gfConfirm({ title: 'Lien de vote', message: url, alertOnly: true, confirmLabel: 'Fermer' });
        }
      } catch (err) {
        gfToast(err.message, 'error');
      }
    } else if (d.mbSend) {
      gfApi.busy(target, () => act(base + '/membres/' + d.mbSend + '/envoyer', 'Lien envoyé.'));
    } else if (d.mbUnproxy) {
      const m = membre(d.mbUnproxy);
      const ok = await gfConfirm({
        title: 'Retirer la procuration ?',
        message: m.nom + ' retrouve sa voix pour les résolutions pas encore votées. ' + nomOf(m.mandataireId) + ' ne vote plus pour cette personne.',
        confirmLabel: 'Retirer',
        danger: true,
      });
      if (ok) act(base + '/procurations/' + m.id + '/delete', 'Procuration retirée.');
    } else if (d.mbRotate) {
      const m = membre(d.mbRotate);
      const ok = await gfConfirm({
        title: 'Remplacer le lien ?',
        message: 'L\'ancien lien de ' + m.nom + ' cessera de fonctionner. Le nouveau lien sera à envoyer ou à copier.',
        confirmLabel: 'Remplacer',
        danger: true,
      });
      if (ok) act(base + '/membres/' + m.id + '/nouveau-lien', 'Lien remplacé.');
    } else if (d.mbDelete) {
      const m = membre(d.mbDelete);
      const ok = await gfConfirm({
        title: 'Retirer ce membre ?',
        message: m.nom + ' ne pourra plus voter. Les procurations qui le concernent sont annulées.',
        confirmLabel: 'Retirer',
        danger: true,
      });
      if (ok) act(base + '/membres/' + m.id + '/delete', 'Membre retiré.');
    }
  });

  /* ── Rechargement ── */
  function schedule() {
    const live = data.resolutions.some(r => r.statut === 'ouverte') || data.stats.envoiEnCours;
    setTimeout(async () => {
      if (!document.hidden) await refresh(true);
      schedule();
    }, live ? 5000 : 30000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });

  const flash = { created: 'Assemblée créée.' }[new URLSearchParams(location.search).get('success')];
  if (flash) {
    gfToast(flash, 'success');
    history.replaceState(null, '', location.pathname);
  }
  render();
  schedule();
})();
