/* Comptabilité, deuxième vague : banque, membres, subsides, caisses, échéances, versions de budget,
   fréquentation, reprise des modules et graphiques. Chaque bloc ne s'active que si sa page le contient. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const euro = n => Number(n || 0).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });
  const reload = (code, extra) => {
    const p = new URLSearchParams(location.search);
    p.set('ok', code || 'saved');
    Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
    location.href = `${location.pathname}?${p}`;
  };
  const post = (url, json) => gfApi(url, { method: 'POST', json });
  const formJson = form => {
    const data = Object.fromEntries(new FormData(form));
    form.querySelectorAll('input[type="checkbox"]').forEach(c => { if (c.name) data[c.name] = c.checked; });
    return data;
  };
  // Formulaire en modale : envoi JSON, erreur dans la modale, rechargement si succès
  function modalForm(form, errorEl, saveBtn, target, after) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      errorEl.textContent = '';
      gfApi.busy(saveBtn, async () => {
        try {
          const res = await post(typeof target === 'function' ? target() : target, formJson(form));
          gfModal.close(form.closest('.gf-modal-backdrop'), { force: true });
          if (after) after(res); else reload('saved');
        } catch (err) { errorEl.textContent = err.message; }
      });
    });
  }
  const open = (modal, focus) => gfModal.open(modal, { focus, guard: 'Les modifications seront perdues.' });
  const confirmThen = async (options, fn) => { if (await gfConfirm(options)) { try { await fn(); } catch (err) { gfToast(err.message, 'error'); } } };

  // ── Reprise des autres modules ──
  if ($('cpReprendre')) {
    $('cpReprendre').addEventListener('click', () => gfApi.busy($('cpReprendre'), async () => {
      try {
        const r = await post('/admin/comptabilite/reprendre', {});
        const total = r.notes + r.sponsors + r.demandes;
        gfToast(total ? `${total} pièce${total > 1 ? 's' : ''} reprise${total > 1 ? 's' : ''} dans le journal.` : 'Rien de nouveau à reprendre.', 'success');
        if (r.ignores && r.ignores.length) gfToast(r.ignores.join(' · '), 'warning');
        setTimeout(() => location.reload(), 900);
      } catch (err) { gfToast(err.message, 'error'); }
    }));
  }

  // ── Graphiques ──
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#00007C';
  const chartDefaults = () => {
    if (!window.Chart) return false;
    Chart.defaults.font.family = 'inherit';
    Chart.defaults.color = css('--text-muted');
    return true;
  };
  const moisLabel = m => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-BE', { month: 'short', year: '2-digit', timeZone: 'UTC' });
  if ($('cpChartData') && chartDefaults()) {
    const d = JSON.parse($('cpChartData').textContent);
    if ($('cpChartTreso') && d.tresorerie.length) {
      new Chart($('cpChartTreso'), {
        type: 'line',
        data: { labels: d.tresorerie.map(x => x.jour.split('-').reverse().join('/')), datasets: [{ label: 'Comptes bancaires', data: d.tresorerie.map(x => x.solde), borderColor: css('--accent'), stepped: true, pointRadius: 0, fill: false }] },
        options: { maintainAspectRatio: false, plugins: { title: { display: true, text: 'Solde des comptes bancaires' }, legend: { display: false } }, scales: { x: { ticks: { maxTicksLimit: 8 } } } },
      });
    }
    if ($('cpChartMois') && d.mois.length) {
      new Chart($('cpChartMois'), {
        type: 'bar',
        data: { labels: d.mois.map(x => moisLabel(x.mois)), datasets: [
          { label: 'Recettes', data: d.mois.map(x => x.recettes), backgroundColor: css('--success-tx') },
          { label: 'Dépenses', data: d.mois.map(x => x.depenses), backgroundColor: css('--danger-tx') },
        ] },
        options: { maintainAspectRatio: false, plugins: { title: { display: true, text: 'Recettes et dépenses par mois' } } },
      });
    }
    if ($('cpChartEditions') && d.editions.length) {
      new Chart($('cpChartEditions'), {
        type: 'bar',
        data: { labels: d.editions.map(x => x.nom), datasets: [
          { label: 'Recettes', data: d.editions.map(x => x.recettes), backgroundColor: css('--success-tx') },
          { label: 'Dépenses', data: d.editions.map(x => x.depenses), backgroundColor: css('--danger-tx') },
          { label: 'Résultat', data: d.editions.map(x => x.resultat), backgroundColor: css('--accent') },
        ] },
        options: { maintainAspectRatio: false, plugins: { title: { display: true, text: 'Comparaison des éditions' } } },
      });
    }
  }
  if ($('cpChartEditionData') && chartDefaults()) {
    const d = JSON.parse($('cpChartEditionData').textContent);
    const sets = [
      { label: 'Budget', data: d.postes.map(x => x.budget), backgroundColor: css('--neutral-tx') || '#999' },
      { label: 'Réalisé', data: d.postes.map(x => x.reel), backgroundColor: css('--accent') },
    ];
    if (d.precedentNom) sets.push({ label: d.precedentNom, data: d.postes.map(x => x.precedent), backgroundColor: css('--warn-tx') || '#c80' });
    $('cpChartEditionData').previousElementSibling.style.height = `${Math.max(260, d.postes.length * 34)}px`;
    new Chart($('cpChartEdition'), {
      type: 'bar',
      data: { labels: d.postes.map(x => `${x.sens === 'recette' ? '+ ' : '− '}${x.libelle}`), datasets: sets },
      options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { title: { display: true, text: 'Recettes (+) et dépenses (−) par poste' } } },
    });
  }

  // ── Banque ──
  const banque = $('cpBanque');
  if (banque) {
    const compteId = banque.dataset.compte;
    const goto = document.querySelector('[data-goto-compte]');
    if (goto) goto.addEventListener('change', () => { location.href = `?compte=${goto.value}`; });

    $('cpImport') && $('cpImport').addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpImpSave'), async () => {
        try {
          const r = await gfApi('/admin/comptabilite/banque/import', { method: 'POST', body: new FormData(event.target) });
          gfToast(`${r.nouvelles} nouveau${r.nouvelles > 1 ? 'x' : ''} mouvement${r.nouvelles > 1 ? 's' : ''}${r.doublons ? `, ${r.doublons} déjà connu${r.doublons > 1 ? 's' : ''}` : ''}, ${r.auto} rapproché${r.auto > 1 ? 's' : ''} automatiquement.`, 'success');
          setTimeout(() => location.reload(), 1200);
        } catch (err) { gfToast(err.message, 'error'); }
      });
    });
    $('cpSolde') && $('cpSolde').addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpSoldeSave'), async () => {
        try { await post('/admin/comptabilite/banque/solde', formJson(event.target)); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
      });
    });
    $('cpAuto') && $('cpAuto').addEventListener('click', () => gfApi.busy($('cpAuto'), async () => {
      try {
        const r = await post('/admin/comptabilite/banque/auto', { compte_id: compteId });
        gfToast(`${r.faits} mouvement${r.faits > 1 ? 's' : ''} rapproché${r.faits > 1 ? 's' : ''}.`, 'success');
        setTimeout(() => location.reload(), 900);
      } catch (err) { gfToast(err.message, 'error'); }
    }));
    banque.querySelectorAll('[data-associer]').forEach(btn => btn.addEventListener('click', () => gfApi.busy(btn, async () => {
      try { await post(`/admin/comptabilite/banque/lignes/${btn.dataset.associer}/rapprocher`, { ecritures: [btn.dataset.ecriture] }); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
    })));
    banque.querySelectorAll('[data-defaire]').forEach(btn => btn.addEventListener('click', () => confirmThen(
      { title: 'Défaire ce rapprochement ?', message: 'Le mouvement repasse « à traiter ». Les écritures restent au journal.', confirmLabel: 'Défaire' },
      async () => { await post(`/admin/comptabilite/banque/lignes/${btn.dataset.defaire}/defaire`, {}); location.reload(); }
    )));
    banque.querySelectorAll('[data-ignorer]').forEach(btn => btn.addEventListener('click', async () => {
      const note = window.prompt('Pourquoi ce mouvement n\'a-t-il pas d\'écriture ? (ex. doublon, mouvement à zéro)');
      if (!note) return;
      try { await post(`/admin/comptabilite/banque/lignes/${btn.dataset.ignorer}/ignorer`, { note }); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
    }));

    // Création d'une écriture depuis la ligne
    const creerModal = $('cpCreerModal');
    const creerForm = $('cpCreerForm');
    let ligne = null;
    const syncCreer = () => {
      const type = (creerForm.querySelector('[name="type"]:checked') || {}).value;
      creerForm.querySelectorAll('[data-type]').forEach(el => { el.hidden = el.dataset.type !== type; });
      const sens = ligne && ligne.montant > 0 ? 'recette' : 'depense';
      [...$('cpCrPoste').options].slice(1).forEach(o => { o.hidden = o.dataset.sens !== sens; o.disabled = o.dataset.sens !== sens; });
      creerForm.querySelectorAll('[data-entrant-only]').forEach(el => { el.hidden = !(ligne && ligne.montant > 0); });
    };
    creerForm.querySelectorAll('[name="type"]').forEach(r => r.addEventListener('change', syncCreer));
    banque.querySelectorAll('[data-creer]').forEach(btn => btn.addEventListener('click', () => {
      ligne = JSON.parse(btn.dataset.creer);
      creerForm.reset();
      $('cpCrLibelle').value = ligne.communication || ligne.tiers;
      $('cpCrTiers').value = ligne.tiers;
      $('cpCreerResume').textContent = `${ligne.date.split('-').reverse().join('/')} · ${ligne.tiers || 'Banque'} · ${euro(ligne.montant)}`;
      $('cpCreerError').textContent = '';
      syncCreer();
      open(creerModal, '#cpCrLibelle');
    }));
    modalForm(creerForm, $('cpCreerError'), $('cpCreerSave'), () => `/admin/comptabilite/banque/lignes/${ligne.id}/creer`, () => location.reload());

    // Association à une ou plusieurs écritures
    const plusModal = $('cpPlusModal');
    let plusLigne = null;
    let timer = null;
    const majSomme = () => {
      const choisis = [...$('cpPlusList').querySelectorAll('input:checked')];
      const somme = choisis.reduce((t, c) => t + Number(c.dataset.signe) * Number(c.dataset.montant), 0);
      const ok = Math.round(somme * 100) === Math.round(plusLigne.montant * 100);
      $('cpPlusSum').textContent = `Sélection : ${euro(somme)} sur ${euro(plusLigne.montant)}${ok ? ' ✓' : ''}`;
      $('cpPlusSave').disabled = !ok;
    };
    const charger = async () => {
      const r = await gfApi(`/admin/comptabilite/banque/lignes/${plusLigne.id}/candidats?q=${encodeURIComponent($('cpPlusQ').value)}`);
      const coches = new Set([...$('cpPlusList').querySelectorAll('input:checked')].map(c => c.value));
      $('cpPlusList').innerHTML = '';
      for (const e of r.ecritures) {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox'; box.value = e.id; box.dataset.montant = e.montant; box.dataset.signe = e.signe; box.checked = coches.has(String(e.id));
        box.addEventListener('change', majSomme);
        label.append(box, ` ${e.piece} · ${e.libelle}${e.tiers ? ` · ${e.tiers}` : ''} · ${e.date} · ${e.signe > 0 ? '+' : '−'}${e.montantFmt}`);
        $('cpPlusList').append(label);
      }
      if (!r.ecritures.length) $('cpPlusList').textContent = 'Aucune écriture non rapprochée ne correspond.';
      majSomme();
    };
    banque.querySelectorAll('[data-plusieurs]').forEach(btn => btn.addEventListener('click', async () => {
      plusLigne = JSON.parse(btn.dataset.plusieurs);
      $('cpPlusResume').textContent = `${plusLigne.date.split('-').reverse().join('/')} · ${plusLigne.tiers || 'Banque'} · ${euro(plusLigne.montant)}`;
      $('cpPlusQ').value = '';
      $('cpPlusList').innerHTML = '';
      $('cpPlusError').textContent = '';
      gfModal.open(plusModal, { focus: '#cpPlusQ' });
      try { await charger(); } catch (err) { $('cpPlusError').textContent = err.message; }
    }));
    $('cpPlusQ').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => charger().catch(() => {}), 250); });
    $('cpPlusSave').addEventListener('click', () => gfApi.busy($('cpPlusSave'), async () => {
      try {
        await post(`/admin/comptabilite/banque/lignes/${plusLigne.id}/rapprocher`, { ecritures: [...$('cpPlusList').querySelectorAll('input:checked')].map(c => c.value) });
        location.reload();
      } catch (err) { $('cpPlusError').textContent = err.message; }
    }));
  }

  // ── Membres ──
  if ($('cpMembres')) {
    let membreId = null;
    const mModal = $('cpMembreModal');
    const openMembre = m => {
      membreId = m ? m.id : null;
      $('cpMembreTitle').textContent = m ? `Modifier ${m.nom}` : 'Nouveau membre';
      $('cpMNom').value = m ? m.nom : '';
      $('cpMEmail').value = m && m.email ? m.email : '';
      $('cpMEffectif').checked = m ? m.effectif : true;
      $('cpMActif').checked = m ? m.actif : true;
      $('cpMNote').value = m && m.note ? m.note : '';
      $('cpMActifRow').hidden = !m;
      $('cpMNoteRow').hidden = !m;
      $('cpMembreError').textContent = '';
      open(mModal, '#cpMNom');
    };
    $('cpMembreNew').addEventListener('click', () => openMembre(null));
    document.querySelectorAll('[data-membre-edit]').forEach(b => b.addEventListener('click', () => openMembre(JSON.parse(b.dataset.membreEdit))));
    modalForm($('cpMembreForm'), $('cpMembreError'), $('cpMembreSave'), () => (membreId ? `/admin/comptabilite/membres/${membreId}` : '/admin/comptabilite/membres'));

    let opMembre = null;
    document.querySelectorAll('[data-operation]').forEach(b => b.addEventListener('click', () => {
      opMembre = b.dataset.membre;
      const coti = b.dataset.operation === 'cotisation';
      $('cpOpType').value = b.dataset.operation;
      $('cpOpTitle').textContent = coti ? `Cotisation de ${b.dataset.nom}` : `Rembourser ${b.dataset.nom}`;
      $('cpOpMontant').value = coti ? String(window.cpMontantCotisation || '').replace('.', ',') : Number(b.dataset.du).toFixed(2).replace('.', ',');
      $('cpOpPeriodeRow').hidden = !coti;
      $('cpOpError').textContent = '';
      open($('cpOpModal'), '#cpOpMontant');
    }));
    modalForm($('cpOpForm'), $('cpOpError'), $('cpOpSave'), () => `/admin/comptabilite/membres/${opMembre}/operation`);
  }

  // ── Subsides ──
  if ($('cpSubsides')) {
    const fields = ['organisme', 'objet', 'statut', 'edition_id', 'etiquette', 'montant_demande', 'date_demande', 'montant_accorde', 'date_decision', 'echeance_justification', 'note'];
    const ids = { organisme: 'cpSubOrg', objet: 'cpSubObjet', statut: 'cpSubStatut', edition_id: 'cpSubEdition', etiquette: 'cpSubEtiquette', montant_demande: 'cpSubMD',
      date_demande: 'cpSubDD', montant_accorde: 'cpSubMA', date_decision: 'cpSubDDec', echeance_justification: 'cpSubEch', note: 'cpSubNote' };
    const openSub = s => {
      $('cpSubTitle').textContent = s ? `Modifier : ${s.organisme}` : 'Nouveau subside';
      $('cpSubId').value = s ? s.id : '';
      for (const f of fields) {
        let v = s ? s[f] : '';
        if (s && f === 'date_demande') v = s.demande_iso;
        if (s && f === 'date_decision') v = s.decision_iso;
        if (s && f === 'echeance_justification') v = s.echeance_iso;
        if (v === null || v === undefined) v = f === 'statut' ? 'a_preparer' : '';
        $(ids[f]).value = (f.startsWith('montant') && v !== '') ? String(v).replace('.', ',') : v;
      }
      $('cpSubError').textContent = '';
      open($('cpSubModal'), '#cpSubOrg');
    };
    $('cpSubNew').addEventListener('click', () => openSub(null));
    document.querySelectorAll('[data-subside]').forEach(b => b.addEventListener('click', () => openSub(JSON.parse(b.dataset.subside))));
    modalForm($('cpSubForm'), $('cpSubError'), $('cpSubSave'), '/admin/comptabilite/subsides');
  }

  // ── Échéances ──
  if ($('cpEcheances')) {
    $('cpEchNew').addEventListener('click', () => { $('cpEchError').textContent = ''; open($('cpEchModal'), '#cpEchTitre'); });
    modalForm($('cpEchForm'), $('cpEchError'), $('cpEchSave'), '/admin/comptabilite/echeances');
    document.querySelectorAll('[data-ech]').forEach(b => b.addEventListener('click', () => gfApi.busy(b, async () => {
      try { await post(`/admin/comptabilite/echeances/${b.dataset.ech}`, { action: b.dataset.action }); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
    })));
  }

  // ── Caisses ──
  if ($('cpCaisses')) {
    const kModal = $('cpCaisseModal');
    const map = { id: 'cpKId', nom: 'cpKNom', date_caisse: 'cpKDate', compte_id: 'cpKCompte', poste_ventes_id: 'cpKPoste', fond_initial: 'cpKFond', fond_compte_id: 'cpKFondCompte',
      comptage_final: 'cpKComptage', recette_attendue: 'cpKAttendue', depot_compte_id: 'cpKDepot', date_depot: 'cpKDateDepot', note: 'cpKNote' };
    const openCaisse = k => {
      $('cpCaisseTitle').textContent = k ? `Modifier : ${k.nom}` : 'Nouvelle caisse';
      $('cpCaisseForm').reset();
      if (k) {
        for (const [f, id] of Object.entries(map)) {
          let v = f === 'date_caisse' ? k.date_iso : f === 'date_depot' ? k.depot_iso : k[f];
          if (v === null || v === undefined) v = '';
          $(id).value = ['fond_initial', 'comptage_final', 'recette_attendue'].includes(f) && v !== '' ? String(v).replace('.', ',') : v;
        }
      } else $('cpKId').value = '';
      $('cpCaisseError').textContent = '';
      open(kModal, '#cpKNom');
    };
    $('cpCaisseNew').addEventListener('click', () => openCaisse(null));
    document.querySelectorAll('[data-caisse-edit]').forEach(b => b.addEventListener('click', () => openCaisse(JSON.parse(b.dataset.caisseEdit))));
    modalForm($('cpCaisseForm'), $('cpCaisseError'), $('cpCaisseSave'), '/admin/comptabilite/caisses');
    document.querySelectorAll('[data-paiement-form]').forEach(f => f.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy(f.querySelector('button'), async () => {
        try { await post(`/admin/comptabilite/caisses/${f.dataset.paiementForm}/paiements`, formJson(f)); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
      });
    }));
    document.querySelectorAll('[data-paiement-suppr]').forEach(b => b.addEventListener('click', async () => {
      try { await post(`/admin/comptabilite/caisses/${b.dataset.caisse}/paiements`, { supprimer: b.dataset.paiementSuppr }); location.reload(); } catch (err) { gfToast(err.message, 'error'); }
    }));
    document.querySelectorAll('[data-caisse-cloturer]').forEach(b => b.addEventListener('click', () => confirmThen(
      { title: `Clôturer « ${b.dataset.nom} » ?`, message: 'Le fond, les paiements, les ventes et le dépôt passent au journal. La caisse ne se modifie plus ensuite.', confirmLabel: 'Clôturer' },
      async () => { const r = await post(`/admin/comptabilite/caisses/${b.dataset.caisseCloturer}/cloturer`, {}); gfToast(`Ventes en espèces : ${euro(r.ventes)}.`, 'success'); setTimeout(() => location.reload(), 900); }
    )));
  }

  // ── Édition : versions de budget et fréquentation ──
  if ($('cpVersionForm')) {
    const vf = $('cpVersionForm');
    vf.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpVSave'), async () => {
        try {
          const data = formJson(vf);
          data.edition_id = vf.dataset.edition;
          if (data.mode === 'vide') delete data.source_id;
          const r = await post('/admin/comptabilite/edition/versions', data);
          reload('saved', { edition: vf.dataset.edition, version: r.id });
        } catch (err) { gfToast(err.message, 'error'); }
      });
    });
    document.querySelectorAll('[data-version]').forEach(b => b.addEventListener('click', () => confirmThen(
      { title: b.dataset.action === 'reference' ? 'Faire de cette version la référence ?' : 'Supprimer cette version ?',
        message: b.dataset.action === 'reference' ? 'Les comparaisons et les alertes utiliseront ce budget.' : 'Ses montants seront perdus.', confirmLabel: 'Confirmer', danger: b.dataset.action === 'supprimer' },
      async () => { await post(`/admin/comptabilite/edition/versions/${b.dataset.version}`, { action: b.dataset.action }); reload('saved', { edition: vf.dataset.edition }); }
    )));
    let versionId = null;
    document.querySelectorAll('[data-version-edit]').forEach(b => b.addEventListener('click', () => {
      const v = JSON.parse(b.dataset.versionEdit);
      versionId = v.id;
      $('cpVENom').value = v.nom;
      $('cpVEPart').value = v.participants || '';
      $('cpVersionError').textContent = '';
      open($('cpVersionModal'), '#cpVENom');
    }));
    modalForm($('cpVersionEdit'), $('cpVersionError'), $('cpVESave'), () => `/admin/comptabilite/edition/versions/${versionId}`, () => reload('saved', { edition: vf.dataset.edition }));
  }
  if ($('cpFreqForm')) {
    const ff = $('cpFreqForm');
    ff.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpFreqSave'), async () => {
        try {
          const nombres = Object.fromEntries([...ff.querySelectorAll('input')].map(i => [i.name, i.value]));
          await post('/admin/comptabilite/edition/frequentation', { edition_id: ff.dataset.edition, nombres });
          reload('saved', { edition: ff.dataset.edition });
        } catch (err) { gfToast(err.message, 'error'); }
      });
    });
  }

  // ── Paramètres de gestion ──
  if ($('cpGestionForm')) {
    const gf = $('cpGestionForm');
    gf.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpGSave'), async () => {
        try {
          const data = Object.fromEntries(new FormData(gf));
          data.variables = [...gf.querySelectorAll('[name="variables"]:checked')].map(c => c.value);
          await post('/admin/comptabilite/parametres/gestion', data);
          reload('saved');
        } catch (err) { gfToast(err.message, 'error'); }
      });
    });
  }
})();
