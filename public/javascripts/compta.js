/* Comptabilité du panel : sélection d'exercice, saisie et filtres du journal, fiche d'écriture,
   budget et paramètres. Chaque page n'active que les blocs qu'elle contient. */
(function () {
  'use strict';

  const MESSAGES = {
    created: 'Écriture enregistrée.',
    updated: 'Écriture modifiée.',
    settled: 'Règlement enregistré.',
    cancelled: 'Écriture annulée.',
    budget: 'Budget enregistré.',
    settledMatched: 'Règlement enregistré et rapproché du mouvement de l\'extrait bancaire.',
    saved: 'Paramètres enregistrés.',
    patrimoine: 'Patrimoine mis à jour.',
    exporte: 'Simulation exportée dans le budget.',
    verrouillee: 'Version verrouillée.',
    deverrouillee: 'Version déverrouillée : ses montants se modifient de nouveau.',
    closed: 'Exercice clôturé.',
    reopened: 'Exercice rouvert.',
  };

  gfToast.mascot = null;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);

  const flash = MESSAGES[params.get('ok')];
  if (flash) {
    gfToast(flash, 'success');
    params.delete('ok');
    history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
  }
  const reloadWith = (code, extra) => { location.href = `${location.pathname}?ok=${code}${extra || ''}`; };

  // Montants affichés et saisis à la belge : « 1 234,56 »
  const parse = value => {
    let v = String(value || '').trim().replace(/[\s  €]/g, '');
    if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(v)) v = v.replace(/\./g, '');
    const n = Number(v.replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  };
  const euro = n => n.toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });

  document.querySelectorAll('[data-cp-close]').forEach(btn => {
    btn.addEventListener('click', () => gfModal.close(btn.closest('.gf-modal-backdrop')));
  });

  // ── Exercice consulté ──
  const picker = $('cpExercice');
  if (picker) {
    picker.form.querySelector('[name="back"]').value = location.pathname.startsWith('/admin/comptabilite/ecritures') ? '/admin/comptabilite/journal' : location.pathname;
    picker.addEventListener('change', () => picker.form.submit());
  }

  // ── Formulaire d'écriture (journal et fiche) ──
  const form = $('cpForm');
  const modal = $('cpModal');
  let syncForm = () => {};
  if (form) {
    const posteSelect = $('cpPoste');
    const allPostes = [...posteSelect.options].slice(1);
    const sens = () => form.dataset.sens || (form.querySelector('[name="sens"]:checked') || {}).value;

    syncForm = () => {
      const current = sens();
      const regle = current === 'virement' || $('cpRegle').checked;
      form.querySelectorAll('[data-cp-only]').forEach(el => { el.hidden = !el.dataset.cpOnly.split(' ').includes(current); });
      form.querySelectorAll('[data-cp-regle]').forEach(el => {
        el.hidden = current === 'virement' || (el.dataset.cpRegle === 'oui') !== regle;
      });
      // Seuls les postes du bon type restent proposés
      const chosen = posteSelect.value;
      allPostes.forEach(option => { option.hidden = option.dataset.sens !== current; option.disabled = option.dataset.sens !== current; });
      if (chosen && posteSelect.selectedOptions[0] && posteSelect.selectedOptions[0].disabled) posteSelect.value = '';
    };
    form.querySelectorAll('[name="sens"]').forEach(radio => radio.addEventListener('change', syncForm));
    $('cpRegle').addEventListener('change', syncForm);
    syncForm();

    const opener = $('cpNew') || $('cpEdit');
    const openForm = () => {
      $('cpError').textContent = '';
      gfModal.open(modal, { focus: '#cpLibelle', guard: 'Les modifications seront perdues.' });
    };
    if (opener) opener.addEventListener('click', openForm);
    if ($('cpNew') && params.get('nouvelle')) {
      params.delete('nouvelle');
      history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : ''));
      openForm();
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      $('cpError').textContent = '';
      gfApi.busy($('cpSave'), async () => {
        try {
          let result = await gfApi(form.dataset.action, { method: 'POST', body: new FormData(form) });
          if (result && result.confirmer) {
            const go = await gfConfirm({ title: 'Mouvement introuvable sur l\'extrait', message: result.confirmer, confirmLabel: 'Enregistrer quand même', cancelLabel: 'Revenir' });
            if (!go) return;
            const again = new FormData(form);
            again.set('confirmer', '1');
            result = await gfApi(form.dataset.action, { method: 'POST', body: again });
          }
          gfModal.close(modal, { force: true });
          if (!$('cpNew')) return reloadWith('updated');
          if ($('cpAgain') && $('cpAgain').checked) return reloadWith('created', '&nouvelle=1');
          location.href = `/admin/comptabilite/ecritures/${result.id}?ok=created`;
        } catch (err) {
          $('cpError').textContent = err.message;
        }
      });
    });
  }

  // ── Journal : filtres et totaux ──
  const rows = [...document.querySelectorAll('#cpRows tr')];
  if ($('cpSearch')) {
    const preset = params.get('filtre');
    if (preset && [...$('cpFStatut').options].some(o => o.value === preset)) $('cpFStatut').value = preset;

    const apply = () => {
      const term = $('cpSearch').value.trim().toLowerCase();
      const fSens = $('cpFSens').value;
      const fStatut = $('cpFStatut').value;
      const fPoste = $('cpFPoste').value;
      const fMois = $('cpFMois').value;
      const fEdition = $('cpFEdition') ? $('cpFEdition').value : '';
      let visible = 0;
      let recettes = 0;
      let depenses = 0;
      for (const row of rows) {
        const d = row.dataset;
        const statutOk = !fStatut
          || (fStatut === 'sans_justificatif' ? d.sens === 'depense' && !d.justif && d.statut !== 'annulee' : d.statut === fStatut);
        const shown = (!term || d.recherche.includes(term)) && (!fSens || d.sens === fSens) && statutOk
          && (!fPoste || d.poste === fPoste) && (!fMois || d.mois === fMois)
          && (!fEdition || (fEdition === 'aucune' ? !d.edition : d.edition === fEdition))
          // Les annulées ne s'affichent que sur demande : elles brouillent la lecture du journal
          && (fStatut === 'annulee' || d.statut !== 'annulee' || term);
        row.hidden = !shown;
        if (!shown) continue;
        visible++;
        if (d.statut === 'annulee') continue;
        if (d.sens === 'recette') recettes += Number(d.montant) || 0;
        if (d.sens === 'depense') depenses += Number(d.montant) || 0;
      }
      if ($('cpNoMatch')) $('cpNoMatch').hidden = visible > 0;
      if ($('cpTotals')) {
        $('cpTotals').textContent = `${visible} écriture${visible > 1 ? 's' : ''} affichée${visible > 1 ? 's' : ''} · recettes ${euro(recettes)} · dépenses ${euro(depenses)} · solde ${euro(recettes - depenses)}`;
      }
    };
    ['cpSearch', 'cpFSens', 'cpFStatut', 'cpFPoste', 'cpFMois', 'cpFEdition'].filter($).forEach(id => $(id).addEventListener(id === 'cpSearch' ? 'input' : 'change', apply));
    apply();
  }

  // ── Fiche d'écriture ──
  const page = $('cpPage');
  if (page) {
    const base = `/admin/comptabilite/ecritures/${page.dataset.id}`;
    const version = page.dataset.version;

    const periodeForm = $('cpPeriodeForm');
    if (periodeForm) {
      periodeForm.addEventListener('submit', event => {
        event.preventDefault();
        gfApi.busy($('cpPeriodeSave'), async () => {
          try {
            await gfApi(`${base}/periode`, { method: 'POST', json: { periode: $('cpPeriode').value, version } });
            reloadWith('updated');
          } catch (err) { gfToast(err.message, 'error'); }
        });
      });
    }

    const payForm = $('cpPayForm');
    if (payForm) {
      payForm.addEventListener('submit', event => {
        event.preventDefault();
        gfApi.busy($('cpPaySave'), async () => {
          try {
            const data = { ...Object.fromEntries(new FormData(payForm)), version };
            if (!data.compte_id) throw new Error('Choisir le compte qui a payé.');
            let r = await gfApi(`${base}/regler`, { method: 'POST', json: data });
            if (r && r.confirmer) {
              const go = await gfConfirm({ title: 'Mouvement introuvable sur l\'extrait', message: r.confirmer, confirmLabel: 'Enregistrer quand même', cancelLabel: 'Revenir' });
              if (!go) return;
              r = await gfApi(`${base}/regler`, { method: 'POST', json: { ...data, confirmer: true } });
            }
            reloadWith(r && r.rapprochee ? 'settledMatched' : 'settled');
          } catch (err) {
            gfToast(err.message, 'error');
          }
        });
      });
    }

    const cancelModal = $('cpCancelModal');
    if ($('cpCancel')) {
      $('cpCancel').addEventListener('click', () => {
        $('cpCancelError').textContent = '';
        gfModal.open(cancelModal, { focus: '#cpMotif', guard: 'Le motif saisi sera perdu.' });
      });
      $('cpCancelForm').addEventListener('submit', event => {
        event.preventDefault();
        gfApi.busy($('cpCancelSave'), async () => {
          try {
            await gfApi(`${base}/annuler`, { method: 'POST', json: { motif: $('cpMotif').value, version } });
            gfModal.close(cancelModal, { force: true });
            reloadWith('cancelled');
          } catch (err) {
            $('cpCancelError').textContent = err.message;
          }
        });
      });
    }
  }

  // ── Budget d'une édition (version affichée) ──
  function budgetForm(form, url, payload) {
    const inputs = [...form.querySelectorAll('.cp-amount')];
    const ppInputs = [...form.querySelectorAll('.cp-pp-input')];
    const part = $('cpBPart');
    const auto = $('cpBAuto');
    const totals = () => {
      const sum = s => inputs.filter(i => i.dataset.sens === s).reduce((t, i) => t + parse(i.value), 0);
      const r = sum('recette');
      const d = sum('depense');
      $('cpBTotalR').textContent = euro(r);
      $('cpBTotalD').textContent = euro(d);
      $('cpBResult').textContent = euro(r - d);
      $('cpBResult').classList.toggle('cp-neg', r - d < 0);
    };
    // Postes variables : participants × montant par participant (saisi, sinon celui de l'édition précédente)
    const calcule = () => {
      const on = !auto || auto.checked;
      const n = part ? parseInt(part.value, 10) || 0 : 0;
      form.querySelectorAll('[data-pp-row]').forEach(row => { row.hidden = !on; });
      inputs.filter(i => i.dataset.variable).forEach(i => {
        const pp = form.querySelector(`[data-pp="${i.dataset.variable}"]`);
        const brut = pp && pp.value.trim() !== '' ? pp.value : i.dataset.taux;
        const actif = on && n > 0 && brut !== undefined && String(brut).trim() !== '';
        i.readOnly = actif;
        if (actif) i.value = (Math.round(parse(brut) * n * 100) / 100).toFixed(2).replace('.', ',');
      });
      totals();
    };
    // Version verrouillée : lecture seule, montants affichés tels quels
    if (form.dataset.locked) {
      inputs.concat(ppInputs).forEach(i => { i.readOnly = true; });
      form.querySelectorAll('[data-pp-row]').forEach(row => { row.hidden = true; });
      totals();
      form.addEventListener('submit', event => event.preventDefault());
      return;
    }
    inputs.forEach(i => i.addEventListener('input', totals));
    ppInputs.forEach(i => i.addEventListener('input', calcule));
    if (part) part.addEventListener('input', calcule);
    if (auto) auto.addEventListener('change', calcule);
    calcule();
    form.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpBudgetSave'), async () => {
        try {
          const montants = Object.fromEntries(inputs.map(i => [i.name, i.value]));
          const extra = {};
          if (part) extra.participants = part.value;
          if (auto) extra.auto_variables = auto.checked;
          if (ppInputs.length) extra.par_personne = Object.fromEntries(ppInputs.map(i => [i.dataset.pp, i.value]));
          await gfApi(url, { method: 'POST', json: { ...payload, ...extra, montants } });
          reloadWith('budget', `&edition=${form.dataset.edition}${form.dataset.version ? `&version=${form.dataset.version}` : ''}`);
        } catch (err) {
          gfToast(err.message, 'error');
        }
      });
    });
  }
  if ($('cpEditionBudget')) budgetForm($('cpEditionBudget'), '/admin/comptabilite/edition/budget', { edition_id: $('cpEditionBudget').dataset.edition, version_id: $('cpEditionBudget').dataset.version || null });

  // Montants hors journal d'une édition
  const horsJournal = $('cpHorsJournal');
  if (horsJournal) {
    horsJournal.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpHJSave'), async () => {
        try {
          const montants = Object.fromEntries([...horsJournal.querySelectorAll('.cp-hj')].map(i => [i.name, i.value]));
          await gfApi('/admin/comptabilite/edition/hors-journal', { method: 'POST', json: { edition_id: horsJournal.dataset.edition, note: $('cpHJNote').value, montants } });
          reloadWith('saved', `&edition=${horsJournal.dataset.edition}`);
        } catch (err) {
          gfToast(err.message, 'error');
        }
      });
    });
  }

  // Choix de l'édition consultée
  document.querySelectorAll('[data-autosubmit]').forEach(select => select.addEventListener('change', () => select.form.submit()));

  // ── Paramètres ──
  if (!$('cpSettings')) return;
  const post = (url, json) => gfApi(`/admin/comptabilite/parametres${url}`, { method: 'POST', json });

  // Formulaire d'une modale : envoi JSON, message d'erreur dans la modale, rechargement si succès
  function modalForm(formId, errorId, saveId, target) {
    const f = $(formId);
    f.addEventListener('submit', event => {
      event.preventDefault();
      $(errorId).textContent = '';
      gfApi.busy($(saveId), async () => {
        try {
          const data = Object.fromEntries(new FormData(f));
          f.querySelectorAll('input[type="checkbox"]').forEach(c => { data[c.name] = c.checked; });
          await post(target(), data);
          gfModal.close(f.closest('.gf-modal-backdrop'), { force: true });
          reloadWith('saved');
        } catch (err) {
          $(errorId).textContent = err.message;
        }
      });
    });
  }

  // Exercices
  let exerciceId = null;
  document.querySelectorAll('[data-cp-exercice]').forEach(btn => btn.addEventListener('click', () => {
    const ex = JSON.parse(btn.dataset.cpExercice);
    exerciceId = ex.id;
    $('cpXLibelle').value = ex.libelle;
    $('cpXDebut').value = ex.debut;
    $('cpXFin').value = ex.fin;
    $('cpExerciceError').textContent = '';
    gfModal.open($('cpExerciceModal'), { focus: '#cpXLibelle', guard: 'Les modifications seront perdues.' });
  }));
  modalForm('cpExerciceForm', 'cpExerciceError', 'cpExerciceSave', () => `/exercices/${exerciceId}`);

  $('cpNewExercice').addEventListener('submit', event => {
    event.preventDefault();
    gfApi.busy($('cpNxSave'), async () => {
      try {
        await post('/exercices', Object.fromEntries(new FormData(event.target)));
        reloadWith('saved');
      } catch (err) {
        gfToast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-cp-close-ex]').forEach(btn => btn.addEventListener('click', async () => {
    const ok = await gfConfirm({
      title: `Clôturer ${btn.dataset.libelle} ?`,
      message: 'Toutes les écritures de l\'exercice seront verrouillées : plus de saisie, de modification ni d\'annulation. Vérifier d\'abord le journal, les justificatifs et la trésorerie. Seule l\'administration pourra rouvrir l\'exercice.',
      confirmLabel: 'Clôturer l\'exercice',
      danger: true,
    });
    if (!ok) return;
    try {
      await post(`/exercices/${btn.dataset.cpCloseEx}/cloturer`, {});
      reloadWith('closed');
    } catch (err) {
      gfToast(err.message, 'error');
    }
  }));

  document.querySelectorAll('[data-cp-reopen]').forEach(btn => btn.addEventListener('click', async () => {
    const ok = await gfConfirm({
      title: `Rouvrir ${btn.dataset.libelle} ?`,
      message: 'Les écritures redeviendront modifiables. À réserver à une correction décidée en conseil, avant l\'approbation des comptes.',
      confirmLabel: 'Rouvrir',
      danger: true,
    });
    if (!ok) return;
    try {
      await post(`/exercices/${btn.dataset.cpReopen}/rouvrir`, {});
      reloadWith('reopened');
    } catch (err) {
      gfToast(err.message, 'error');
    }
  }));

  // Soldes d'ouverture
  const soldes = $('cpSoldesForm');
  if (soldes && $('cpSoldesSave')) {
    soldes.addEventListener('submit', event => {
      event.preventDefault();
      gfApi.busy($('cpSoldesSave'), async () => {
        try {
          const montants = Object.fromEntries([...soldes.querySelectorAll('input')].map(i => [i.name, i.value]));
          await post('/soldes', { exercice_id: soldes.dataset.exercice, montants });
          reloadWith('saved');
        } catch (err) {
          gfToast(err.message, 'error');
        }
      });
    });
    if ($('cpSoldesReprendre')) {
      $('cpSoldesReprendre').addEventListener('click', async () => {
        const ok = await gfConfirm({
          title: 'Reprendre les soldes de clôture ?',
          message: `Les soldes de fin de ${$('cpSoldesReprendre').dataset.precedent} remplacent les soldes d'ouverture saisis pour chaque compte.`,
          confirmLabel: 'Reprendre',
        });
        if (!ok) return;
        try {
          await post('/soldes', { exercice_id: soldes.dataset.exercice, reprendre: true });
          reloadWith('saved');
        } catch (err) {
          gfToast(err.message, 'error');
        }
      });
    }
  }

  // Comptes
  let compteId = null;
  const openCompte = compte => {
    compteId = compte ? compte.id : null;
    $('cpCompteTitle').textContent = compte ? 'Modifier le compte' : 'Nouveau compte';
    $('cpCNom').value = compte ? compte.nom : '';
    $('cpCType').value = compte ? compte.type : 'banque';
    $('cpCIban').value = compte && compte.ibanFmt ? compte.ibanFmt : '';
    $('cpCActif').checked = compte ? compte.actif : true;
    $('cpCActifRow').hidden = !compte;
    $('cpCompteError').textContent = '';
    gfModal.open($('cpCompteModal'), { focus: '#cpCNom', guard: 'Les modifications seront perdues.' });
  };
  document.querySelectorAll('[data-cp-compte]').forEach(btn => btn.addEventListener('click', () => openCompte(JSON.parse(btn.dataset.cpCompte))));
  $('cpAddCompte').addEventListener('click', () => openCompte(null));
  modalForm('cpCompteForm', 'cpCompteError', 'cpCompteSave', () => (compteId ? `/comptes/${compteId}` : '/comptes'));

  // Postes
  let posteId = null;
  const rubriques = [...$('cpPRubrique').options];
  const openPoste = (poste, sens) => {
    posteId = poste ? poste.id : null;
    const s = poste ? poste.sens : sens;
    $('cpPosteTitle').textContent = poste ? 'Modifier le poste' : (s === 'recette' ? 'Nouveau poste de recette' : 'Nouveau poste de dépense');
    $('cpPSens').value = s;
    $('cpPLibelle').value = poste ? poste.libelle : '';
    rubriques.forEach(o => { o.hidden = o.dataset.sens !== s; o.disabled = o.dataset.sens !== s; });
    $('cpPRubrique').value = poste ? poste.rubrique : (s === 'recette' ? 'autres_recettes' : 'biens_services');
    $('cpPActif').checked = poste ? poste.actif : true;
    $('cpPActifRow').hidden = !poste;
    $('cpPosteError').textContent = '';
    gfModal.open($('cpPosteModal'), { focus: '#cpPLibelle', guard: 'Les modifications seront perdues.' });
  };
  document.querySelectorAll('[data-cp-poste]').forEach(btn => btn.addEventListener('click', () => openPoste(JSON.parse(btn.dataset.cpPoste))));
  document.querySelectorAll('[data-cp-add-poste]').forEach(btn => btn.addEventListener('click', () => openPoste(null, btn.dataset.cpAddPoste)));
  modalForm('cpPosteForm', 'cpPosteError', 'cpPosteSave', () => (posteId ? `/postes/${posteId}` : '/postes'));
})();
