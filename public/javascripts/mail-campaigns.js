/* Historique des envois groupés dans la messagerie : liste, approbation, progression et aperçu.
   gfMailCampaigns({ active, closeMessage, reload, list }) */
(function () {
  'use strict';

  const POLL_MS = 4000;
  const LAUNCHED = ['en_cours', 'termine'];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dateOf = iso => new Date(iso).toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short' });
  const progress = item => `${item.envoyes + item.echecs} sur ${item.total}`;
  const people = count => `${count} personne${count > 1 ? 's' : ''}`;

  function badge(item) {
    if (item.statut === 'a_approuver') return ['pending', 'À approuver'];
    if (item.statut === 'refuse') return ['danger', 'Refusé'];
    if (item.statut === 'retire') return ['neutral', 'Retiré'];
    if (item.statut === 'en_cours') return ['pending', 'En cours'];
    return item.echecs ? ['danger', `${item.echecs} échec${item.echecs > 1 ? 's' : ''}`] : ['success', 'Terminé'];
  }

  window.gfMailCampaigns = function (hooks) {
    const $ = id => document.getElementById(id);
    const app = $('mailApp');
    const refuseModal = $('mcpRefuseModal');
    let openedId = null;
    let opened = null;
    let timer = null;

    function renderNav() {
      const principal = gfMailAccount.current().principal;
      $('mailBulk').hidden = !principal;
      $('mailBulkCompose').hidden = !principal;
      const on = hooks.active();
      $('mailBulkRow').classList.toggle('is-on', on);
      if (on) $('mailBulkView').setAttribute('aria-current', 'true');
      else $('mailBulkView').removeAttribute('aria-current');
    }

    async function loadCount() {
      if (!gfMailAccount.current().principal) return;
      const { count } = await gfMailApi('/admin/mail/api/envois/a-approuver');
      const el = $('mailBulkRunning');
      el.textContent = count || '';
      el.classList.toggle('is-unread', Boolean(count));
      el.title = count ? `${count} à approuver` : '';
    }

    function itemHtml(item) {
      const [tone, label] = badge(item);
      return `<li><div role="button" tabindex="0" class="mail-item${item.id === openedId ? ' is-on' : ''}" data-uid="${item.id}">
        <span class="mail-item-top">
          <span class="mail-item-from">${esc(item.groupe)}</span>
          <span class="mail-item-date">${esc(dateOf(item.created_at))}</span>
        </span>
        <span class="mail-item-subject">${esc(item.sujet)}</span>
        <span class="mail-item-campaign">
          <span class="badge badge-${tone}">${esc(label)}</span>
          ${LAUNCHED.includes(item.statut) ? esc(progress(item)) : ''}
        </span>
      </div></li>`;
    }

    // La progression vient de la base, alimentée par la boucle d'envoi : on la relit tant qu'un envoi tourne.
    function track(items) {
      clearTimeout(timer);
      if (hooks.active() && items.some(item => item.statut === 'en_cours')) {
        timer = setTimeout(async () => {
          await hooks.reload().catch(() => {});
          if (openedId) refreshOpened().catch(() => {});
        }, POLL_MS);
      }
    }

    function noticeOf(item) {
      if (item.statut === 'a_approuver') {
        if (item.peutDecider && item.estAuteur) return 'Aucun autre administrateur ne peut approuver : la décision revient à l\'auteur.';
        return item.peutDecider ? `À relire. L'envoi partira à ${people(item.totalActuel)}.` : 'En attente de l\'approbation d\'un autre administrateur.';
      }
      if (item.statut === 'refuse') return `Motif du refus : ${item.refus_motif || ''}`;
      if (item.statut === 'retire') return 'Demande retirée par son auteur.';
      return '';
    }

    function renderOpened(item) {
      const launched = LAUNCHED.includes(item.statut);
      const total = launched ? item.total : item.totalActuel;
      $('mcpSubject').textContent = item.sujet;
      const rows = [
        ['À', `${item.groupe} (${total})`],
        ['Date', dateOf(item.created_at)],
        ['Par', item.created_by],
        [item.statut === 'refuse' ? 'Refusé par' : 'Approuvé par', item.decide_par],
        ['Échecs', item.echecs ? String(item.echecs) : ''],
      ].filter(row => row[1]);
      $('mcpMeta').innerHTML = rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('');
      $('mcpProgressRow').hidden = !launched;
      $('mcpProgress').max = item.total || 1;
      $('mcpProgress').value = item.envoyes + item.echecs;
      $('mcpProgressText').textContent = item.statut === 'en_cours' ? `${progress(item)}, en cours` : `${item.envoyes} envoyés sur ${item.total}`;
      const notice = noticeOf(item);
      $('mcpNotice').hidden = !notice;
      $('mcpNotice').textContent = notice;
      const waiting = item.statut === 'a_approuver';
      $('mcpApprove').hidden = !(waiting && item.peutDecider);
      $('mcpRefuse').hidden = !(waiting && item.peutDecider);
      $('mcpWithdraw').hidden = !(waiting && item.estAuteur);
      $('mcpReuse').hidden = waiting || !item.contenu || !item.segmentActif;
    }

    async function refreshOpened() {
      const item = await gfMailApi(`/admin/mail/api/envois/${openedId}`);
      opened = item;
      renderOpened(item);
    }

    async function open(id) {
      hooks.closeMessage();
      const item = await gfMailApi(`/admin/mail/api/envois/${id}`);
      openedId = id;
      opened = item;
      renderOpened(item);
      $('mcpEmpty').hidden = Boolean(item.html);
      $('mcpFrame').hidden = !item.html;
      if (item.html) $('mcpFrame').srcdoc = item.html;
      $('mailEmpty').hidden = true;
      $('mailCampaign').hidden = false;
      app.classList.add('is-reading');
      hooks.list();
    }

    function hide() {
      openedId = null;
      opened = null;
      $('mailCampaign').hidden = true;
    }

    async function afterDecision(id) {
      await Promise.all([hooks.reload(), loadCount()]);
      await open(id);
    }

    $('mcpBack').addEventListener('click', () => {
      hooks.closeMessage();
      hooks.list();
    });
    $('mcpReuse').addEventListener('click', () => {
      const { contenu, sujet, segment } = opened;
      gfMailCompose.open({
        groupe: segment, sujet, corpsHtml: contenu.corpsHtml, gabarit: contenu.gabarit, titre: contenu.titre,
        bouton: contenu.bouton, lien: contenu.lien, signature: contenu.signature ? 'oui' : 'non',
      });
    });
    $('mcpApprove').addEventListener('click', async () => {
      const { id, sujet, groupe } = opened;
      const fresh = await gfMailApi(`/admin/mail/api/envois/${id}`).catch(err => { gfToast(err.message, 'error'); return null; });
      if (!fresh) return;
      const accepted = await gfConfirm({
        title: `Envoyer à ${people(fresh.totalActuel)} ?`,
        message: `« ${sujet} », ${groupe}. Après approbation, l'envoi part aussitôt et ne peut plus être annulé.`,
        confirmLabel: 'Approuver et envoyer', danger: true,
      });
      if (!accepted) return;
      await gfApi.busy($('mcpApprove'), async () => {
        try {
          const result = await gfMailApi(`/admin/mail/api/envois/${id}/approuver`, { method: 'POST' });
          gfToast(`Envoi lancé : ${people(result.total)}.`, 'success');
        } catch (err) {
          gfToast(err.message, 'error');
        }
        await afterDecision(id).catch(() => {});
      });
    });
    $('mcpRefuse').addEventListener('click', () => {
      $('mcpMotif').value = '';
      $('mcpRefuseError').textContent = '';
      gfModal.open(refuseModal, { focus: '#mcpMotif' });
    });
    $('mcpRefuseForm').addEventListener('submit', event => {
      event.preventDefault();
      const { id } = opened;
      gfApi.busy($('mcpRefuseSave'), async () => {
        try {
          await gfMailApi(`/admin/mail/api/envois/${id}/refuser`, { method: 'POST', json: { motif: $('mcpMotif').value } });
          gfModal.close(refuseModal, { force: true });
          gfToast('Envoi refusé.', 'success');
          await afterDecision(id);
        } catch (err) {
          $('mcpRefuseError').textContent = err.message;
        }
      });
    });
    $('mcpWithdraw').addEventListener('click', async () => {
      const { id } = opened;
      const accepted = await gfConfirm({ title: 'Retirer cette demande ?', message: 'L\'envoi ne partira pas. Son contenu reste disponible pour une nouvelle demande.', confirmLabel: 'Retirer' });
      if (!accepted) return;
      try {
        await gfMailApi(`/admin/mail/api/envois/${id}/retirer`, { method: 'POST' });
        gfToast('Demande retirée.', 'success');
        await afterDecision(id);
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });

    return { renderNav, loadCount, itemHtml, track, open, hide };
  };
})();
