/* Envois différés de la messagerie : relecture par un autre membre de l'équipe et envoi programmé.
   gfMailDiffere.ask({ mode: 'programmer' | 'relecture' | 'date', envoyerAt }) ouvre la fenêtre de choix et
   renvoie { relecteur, note, envoyerLe } ou null. gfMailDiffere.view(hooks) gère la vue « En attente »
   (hooks : active, closeMessage, reload, list). Les dates se saisissent en heure de Bruxelles. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const size = bytes => (bytes < 1048576 ? `${Math.max(Math.round(bytes / 1024), 1)} Ko` : `${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo`);
  const TZ = 'Europe/Brussels';
  const longDate = iso => new Date(iso).toLocaleString('fr-BE', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const shortDate = iso => new Date(iso).toLocaleString('fr-BE', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  /* Valeur d'un champ datetime-local en heure de Bruxelles, quel que soit le fuseau du navigateur. */
  function brusselsInput(date) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('fr-BE', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }
  // Jour J à heure fixe, en heure de Bruxelles : on part de midi UTC pour rester sur la bonne date.
  function dayAt(offsetDays, hour) {
    const base = new Date(Date.now() + offsetDays * 86400000);
    return `${brusselsInput(base).slice(0, 10)}T${String(hour).padStart(2, '0')}:00`;
  }
  function nextMonday() {
    const weekday = new Date(`${brusselsInput(new Date()).slice(0, 10)}T12:00:00Z`).getUTCDay();
    return (8 - weekday) % 7 || 7;
  }
  const QUICK = () => [
    ['Demain 8 h', dayAt(1, 8)],
    ['Demain 14 h', dayAt(1, 14)],
    ['Lundi 8 h', dayAt(nextMonday(), 8)],
  ];

  /* Fenêtre de choix : programmer, demander une relecture, ou changer la date. */
  const whenModal = $('mdWhenModal');
  let resolveWhen = null;
  let reviewersCache = null;
  let whenMode = 'programmer';

  async function loadReviewers() {
    if (!reviewersCache) reviewersCache = gfMailApi('/admin/mail/api/relecteurs').catch(err => { reviewersCache = null; throw err; });
    return reviewersCache;
  }

  function syncWhen() {
    const review = whenMode === 'relecture';
    $('mdWhenField').hidden = review && !$('mdLater').checked;
    $('mdWhenSave').textContent = review ? 'Demander la relecture' : (whenMode === 'date' ? 'Enregistrer' : 'Programmer');
  }

  async function ask({ mode, envoyerAt } = {}) {
    whenMode = mode || 'programmer';
    const review = whenMode === 'relecture';
    $('mdWhenTitle').textContent = review ? 'Demander une relecture' : (whenMode === 'date' ? 'Changer la date d\'envoi' : 'Programmer l\'envoi');
    $('mdReviewerField').hidden = !review;
    $('mdNoteField').hidden = !review;
    $('mdLaterRow').hidden = !review;
    $('mdLater').checked = false;
    $('mdNote').value = '';
    $('mdWhenError').textContent = '';
    $('mdWhen').value = envoyerAt ? brusselsInput(new Date(envoyerAt)) : dayAt(1, 8);
    $('mdWhen').min = brusselsInput(new Date());
    $('mdQuick').innerHTML = QUICK().map(([label, value]) => `<button type="button" class="btn btn-secondary btn-sm" data-when="${value}">${esc(label)}</button>`).join('');
    $('mdWhenHint').textContent = review
      ? 'Le relecteur peut modifier le message, l\'approuver ou demander des modifications. Approuvé, il part aussitôt, ou à la date prévue.'
      : 'Heure de Bruxelles. Le message part du serveur : le panel peut être fermé.';
    if (review) {
      $('mdReviewer').innerHTML = '<option value="">Chargement</option>';
      loadReviewers().then(list => {
        $('mdReviewer').innerHTML = list.length
          ? list.map(user => `<option value="${user.id}">${esc(user.nom)}</option>`).join('')
          : '<option value="">Aucun autre administrateur</option>';
        $('mdReviewer').disabled = !list.length;
      }).catch(err => { $('mdWhenError').textContent = err.message; });
    }
    syncWhen();
    gfModal.open(whenModal, { focus: review ? '#mdReviewer' : '#mdWhen', onClose: () => { if (resolveWhen) { resolveWhen(null); resolveWhen = null; } } });
    return new Promise(resolve => { resolveWhen = resolve; });
  }

  $('mdLater').addEventListener('change', syncWhen);
  $('mdQuick').addEventListener('click', event => {
    const button = event.target.closest('[data-when]');
    if (button) $('mdWhen').value = button.dataset.when;
  });
  $('mdWhenForm').addEventListener('submit', event => {
    event.preventDefault();
    const review = whenMode === 'relecture';
    const withDate = !review || $('mdLater').checked;
    if (review && !$('mdReviewer').value) { $('mdWhenError').textContent = 'Choisir un relecteur.'; return; }
    if (withDate && !$('mdWhen').value) { $('mdWhenError').textContent = 'Choisir une date d\'envoi.'; return; }
    if (withDate && $('mdWhen').value <= brusselsInput(new Date())) { $('mdWhenError').textContent = 'Choisir une date d\'envoi à venir.'; return; }
    const result = { relecteur: review ? $('mdReviewer').value : '', note: review ? $('mdNote').value.trim() : '', envoyerLe: withDate ? $('mdWhen').value : '' };
    const resolve = resolveWhen;
    resolveWhen = null;
    gfModal.close(whenModal, { force: true });
    resolve(result);
  });

  /* Vue « En attente ». */
  const STATUTS = {
    relecture: ['pending', 'En relecture'],
    modifications: ['danger', 'Modifications demandées'],
    programme: ['neutral', 'Programmé'],
    envoi: ['pending', 'Envoi en cours'],
    echec: ['danger', 'Échec'],
    envoye: ['success', 'Envoyé'],
  };

  function view(hooks) {
    const app = $('mailApp');
    let opened = null;

    function renderNav() {
      const on = hooks.active();
      $('mailLaterRow').classList.toggle('is-on', on);
      if (on) $('mailLaterView').setAttribute('aria-current', 'true');
      else $('mailLaterView').removeAttribute('aria-current');
    }

    async function loadCount() {
      const { count } = await gfMailApi('/admin/mail/api/differes/a-faire');
      const el = $('mailLaterCount');
      el.textContent = count || '';
      el.classList.toggle('is-unread', Boolean(count));
      el.title = count ? `${count} à traiter` : '';
    }

    function when(item) {
      if (item.statut === 'envoye') return item.envoyeAt;
      return item.envoyerAt || item.createdAt;
    }

    function itemHtml(item) {
      const [tone, label] = STATUTS[item.statut] || ['neutral', item.statut];
      return `<li><div role="button" tabindex="0" class="mail-item${item.aFaire ? ' is-unread' : ''}${opened && opened.id === item.id ? ' is-on' : ''}" data-uid="${item.id}">
        <span class="mail-item-top">
          <span class="mail-item-from">${esc(item.destinataires)}</span>
          <span class="mail-item-date">${item.envoyerAt || item.statut === 'envoye' ? esc(shortDate(when(item))) : ''}</span>
        </span>
        <span class="mail-item-subject">${esc(item.sujet)}</span>
        <span class="mail-item-campaign"><span class="badge badge-${tone}">${esc(label)}</span>${esc(item.relecteur ? `Relecture : ${item.relecteur}` : `Par ${item.auteur}`)}</span>
      </div></li>`;
    }

    function noticeOf(item) {
      if (item.statut === 'relecture') {
        if (item.estRelecteur) return `${item.auteur} demande une relecture.${item.note ? ` Note : ${item.note}` : ''}`;
        return `En attente de la relecture de ${item.relecteur}.${item.note ? ` Note : ${item.note}` : ''}`;
      }
      if (item.statut === 'modifications') return `${item.relecteur} demande des modifications : ${item.commentaire}`;
      if (item.statut === 'echec') return item.erreur || 'L\'envoi a échoué.';
      if (item.statut === 'programme') return `Part le ${longDate(item.envoyerAt)}.`;
      if (item.statut === 'envoye') return item.erreur || `Envoyé le ${longDate(item.envoyeAt)}.`;
      return '';
    }

    function render(item) {
      $('mdSubject').textContent = item.sujet;
      const rows = [
        ['À', item.destinataires],
        ['Auteur', item.auteur],
        ['Relecteur', item.relecteur],
        ['Approuvé par', item.approuvePar],
        ['Modifié par', item.modifiePar && item.modifiePar !== item.auteur ? item.modifiePar : ''],
        ['Envoi', item.envoyerAt && item.statut !== 'envoye' ? longDate(item.envoyerAt) : (item.statut === 'relecture' ? 'Dès l\'approbation' : '')],
      ].filter(row => row[1]);
      $('mdMeta').innerHTML = rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('');
      const notice = noticeOf(item);
      $('mdNotice').hidden = !notice;
      $('mdNotice').textContent = notice;
      $('mdPieces').hidden = !item.pieces.length;
      $('mdPieces').innerHTML = item.pieces.map(piece => `<li>${esc(piece.nom)} <span class="text-muted">${size(piece.taille)}</span></li>`).join('');
      $('mdApprove').hidden = !item.peutApprouver;
      $('mdChanges').hidden = !item.peutApprouver;
      $('mdEdit').hidden = !item.peutModifier;
      $('mdSendNow').hidden = !item.peutEnvoyer;
      $('mdDate').hidden = !item.peutAnnuler;
      $('mdMenu').hidden = !item.peutAnnuler;
      $('mdFrame').srcdoc = item.html;
    }

    async function open(id) {
      hooks.closeMessage();
      const item = await gfMailApi(`/admin/mail/api/differes/${id}`);
      opened = item;
      render(item);
      $('mailEmpty').hidden = true;
      $('mailDiffere').hidden = false;
      app.classList.add('is-reading');
      hooks.list();
    }

    function hide() {
      opened = null;
      $('mailDiffere').hidden = true;
    }

    async function after(id, message) {
      gfToast(message, 'success');
      await Promise.all([hooks.reload(), loadCount()]);
      if (id) await open(id);
    }

    const action = (button, path, json, message) => gfApi.busy(button, async () => {
      try {
        await gfMailApi(`/admin/mail/differes/${opened.id}/${path}`, { method: 'POST', json: { version: opened.version, ...json } });
        await after(opened.id, message);
      } catch (err) {
        gfToast(err.message, 'error');
        if (/changé entre-temps/.test(err.message)) await after(opened.id, 'Message rechargé.').catch(() => {});
      }
    });

    $('mdBack').addEventListener('click', () => {
      hooks.closeMessage();
      hooks.list();
    });
    $('mdApprove').addEventListener('click', async () => {
      const confirmed = await gfConfirm({
        title: 'Approuver ce message ?',
        message: opened.envoyerAt && new Date(opened.envoyerAt) > new Date() ? `Il partira le ${longDate(opened.envoyerAt)}.` : `Il part maintenant à ${opened.destinataires}.`,
        confirmLabel: 'Approuver',
      });
      if (confirmed) action($('mdApprove'), 'approuver', {}, 'Message approuvé.');
    });
    $('mdSendNow').addEventListener('click', async () => {
      const confirmed = await gfConfirm({ title: 'Envoyer maintenant ?', message: `Le message part à ${opened.destinataires}.`, confirmLabel: 'Envoyer' });
      if (confirmed) action($('mdSendNow'), 'envoyer', {}, 'Envoi lancé.');
    });
    $('mdDate').addEventListener('click', async () => {
      const choice = await ask({ mode: 'date', envoyerAt: opened.envoyerAt });
      if (choice) action($('mdDate'), 'date', { envoyerLe: choice.envoyerLe }, 'Date d\'envoi enregistrée.');
    });
    $('mdCancel').addEventListener('click', async () => {
      const confirmed = await gfConfirm({ title: 'Annuler l\'envoi ?', message: 'Le message revient dans Brouillons.', confirmLabel: 'Annuler l\'envoi', cancelLabel: 'Garder', danger: true });
      if (!confirmed) return;
      try {
        const result = await gfMailApi(`/admin/mail/differes/${opened.id}/annuler`, { method: 'POST', json: { version: opened.version } });
        hooks.closeMessage();
        await after(null, result.brouillon ? 'Envoi annulé : le message est dans Brouillons.' : 'Envoi annulé.');
        document.dispatchEvent(new CustomEvent('gf:mail-changed'));
      } catch (err) { gfToast(err.message, 'error'); }
    });
    $('mdEdit').addEventListener('click', () => {
      const c = opened.contenu;
      gfMailCompose.open({
        titreFenetre: 'Modifier le message en attente',
        a: c.a, cc: c.cc, cci: c.cci, sujet: c.sujet, corpsHtml: c.corps || '', citation: c.citation, gabarit: c.gabarit,
        titre: c.titre, bouton: c.bouton, lien: c.lien, signature: c.signature, mode: c.mode,
        repondDossier: c.repondDossier, repondUid: c.repondUid, inReplyTo: c.inReplyTo, references: c.references,
        differe: { id: opened.id, version: opened.version, pieces: opened.pieces },
      });
    });

    const changesModal = $('mdChangesModal');
    $('mdChanges').addEventListener('click', () => {
      $('mdComment').value = '';
      $('mdChangesError').textContent = '';
      gfModal.open(changesModal, { focus: '#mdComment', guard: 'Le commentaire sera perdu.' });
    });
    $('mdChangesForm').addEventListener('submit', event => {
      event.preventDefault();
      const commentaire = $('mdComment').value.trim();
      if (!commentaire) { $('mdChangesError').textContent = 'Préciser les modifications demandées.'; return; }
      gfApi.busy($('mdChangesSave'), async () => {
        try {
          await gfMailApi(`/admin/mail/differes/${opened.id}/modifications`, { method: 'POST', json: { version: opened.version, commentaire } });
          gfModal.close(changesModal, { force: true });
          await after(opened.id, 'Message renvoyé à son auteur.');
        } catch (err) { $('mdChangesError').textContent = err.message; }
      });
    });

    return { renderNav, loadCount, itemHtml, open, hide, openedId: () => (opened ? opened.id : null) };
  }

  window.gfMailDiffere = { ask, view };
})();
