/* Simulateur de budget d'une édition, lié au journal.
   Viennent du serveur à chaque ouverture : les comptes de l'édition précédente (par poste), sa fréquentation,
   les dettes de l'ASBL et l'argent disponible. Seules les hypothèses de l'édition simulée sont enregistrées
   (automatiquement, pour toute l'équipe). Rien n'est écrit dans le journal ; « Exporter vers le budget »
   crée une version du budget de l'édition (calculée par le serveur avec le même modèle), verrouillable. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const dataEl = $('cpSimData');
  if (!dataEl) return;
  const D = JSON.parse(dataEl.textContent);
  const clone = o => JSON.parse(JSON.stringify(o));
  const PREV = D.precedent ? D.precedent.annee : D.annee - 1;
  const REF = D.ref;

  // Hypothèses : celles enregistrées, complétées par les valeurs par défaut (tirées du journal)
  let H;
  const charger = etat => {
    const d = D.defaut;
    H = {
      hyp: { ...d.hyp, ...(etat.hyp || {}) },
      postes: { ...d.postes, ...(etat.postes || {}) },
      extras: { recettes: clone((etat.extras || {}).recettes || []), depenses: clone((etat.extras || {}).depenses || []) },
      dettes: { ...(etat.dettes || {}) },
      dettesExtra: clone(etat.dettesExtra || []),
    };
  };
  charger(D.etat);
  const lignesPostes = sens => D.postes.filter(p => p.sens === sens);
  const detteOn = d => (Object.prototype.hasOwnProperty.call(H.dettes, d.key) ? H.dettes[d.key] : d.defautOn);

  const eur = n => (Math.round(n * 100) / 100).toLocaleString('fr-BE', { style: 'currency', currency: 'EUR' });
  const fmtIn = n => String(Math.round((n || 0) * 100) / 100).replace('.', ',');
  const parse = v => { const x = parseFloat(String(v).replace(/[\s  €%]/g, '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };
  const signe = (el, n) => { el.classList.toggle('cp-neg', n < -0.004); el.classList.toggle('cp-pos', n > 0.004); };

  // ── Enregistrement automatique (une seconde après la dernière frappe) ──
  let timer = null;
  const statut = t => { $('simStatut').textContent = t; };
  const save = () => {
    clearTimeout(timer);
    statut('Modifications en cours…');
    timer = setTimeout(async () => {
      try {
        await gfApi('/admin/comptabilite/simulateur', { method: 'POST', json: { edition_id: D.editionId, etat: { v: 2, ...H } } });
        statut('Enregistré.');
        marquerExports();
      } catch (err) {
        statut('');
        gfToast(err.message, 'error');
      }
    }, 900);
  };
  statut(D.enregistre ? 'Hypothèses enregistrées.' : 'Hypothèses par défaut : rien n\'est encore enregistré.');

  const fixes = sens => lignesPostes(sens).reduce((t, p) => t + (H.postes[p.code] ?? p.ref), 0)
    + H.extras[sens === 'recette' ? 'recettes' : 'depenses'].reduce((t, l) => t + l.v, 0);
  function compute(p) {
    // Billetterie sur les billets payés ; bar et nourriture sur les personnes présentes
    const h = H.hyp, payants = Math.max(0, p), personnes = payants * (h.presence ?? 100) / 100 + h.invites;
    // Arrondi au centime par poste, comme les lignes du budget créées à l'export
    const c2 = n => Math.round(n * 100) / 100;
    const rBill = c2(payants * h.prix), rBar = c2(personnes * h.bar), dBar = c2(personnes * h.bar * h.coutBar / 100);
    const rResto = c2(personnes * h.resto), dResto = c2(personnes * h.resto * h.coutResto / 100);
    const rCoti = c2((h.membres ?? 0) * (h.cotisation ?? 0));
    const rFix = fixes('recette') + h.reprises27 + rCoti, dFix = fixes('depense');
    const R = rBill + rBar + rResto + rFix, Dp = dBar + dResto + dFix;
    return { rBill, rBar, dBar, rResto, dResto, rCoti, rFix, dFix, R, D: Dp, res: R - Dp };
  }
  const totalDettes = () => D.dettes.filter(detteOn).reduce((t, d) => t + d.v, 0) + H.dettesExtra.filter(d => d.on).reduce((t, d) => t + d.v, 0);
  const objectif = () => Math.max(0, totalDettes() - Math.max(0, D.tresorerie - H.hyp.reserve));

  const input = (value, label, onInput, cls) => {
    const el = document.createElement('input');
    el.type = 'text'; el.inputMode = 'decimal'; el.className = `admin-input sim-in${cls ? ` ${cls}` : ''}`;
    el.value = value; el.setAttribute('aria-label', label);
    el.addEventListener('input', () => onInput(el.value));
    return el;
  };
  const delBtn = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sim-del'; b.textContent = '×'; b.title = label; b.setAttribute('aria-label', label);
    b.addEventListener('click', onClick);
    return b;
  };
  const cell = (text, cls) => { const td = document.createElement('td'); if (cls) td.className = cls; if (text !== undefined) td.textContent = text; return td; };

  function rowsFixes(tbodyId, sens) {
    const tb = $(tbodyId); tb.textContent = '';
    for (const p of lignesPostes(sens)) {
      const tr = document.createElement('tr');
      const c3 = cell(undefined, 'cp-num');
      c3.appendChild(input(fmtIn(H.postes[p.code] ?? p.ref), `${p.nom} ${D.annee}`, v => { H.postes[p.code] = parse(v); save(); render(); }));
      tr.append(cell(p.nom), cell(eur(p.ref), 'cp-num text-muted'), c3);
      tb.appendChild(tr);
    }
    const extras = H.extras[sens === 'recette' ? 'recettes' : 'depenses'];
    extras.forEach((l, i) => {
      const tr = document.createElement('tr');
      const c1 = cell(); c1.appendChild(input(l.nom, 'Nom de la ligne', v => { l.nom = v; save(); }, 'sim-nom'));
      const c3 = cell(undefined, 'cp-num');
      c3.append(input(fmtIn(l.v), `${l.nom} ${D.annee}`, v => { l.v = parse(v); save(); render(); }),
        delBtn('Retirer cette ligne', () => { extras.splice(i, 1); save(); build(); }));
      tr.append(c1, cell('—', 'cp-num text-muted'), c3);
      tb.appendChild(tr);
    });
  }
  function rowsDettes() {
    const tb = document.querySelector('#simDettesTable tbody'); tb.textContent = '';
    const coche = (checked, label, onChange) => {
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = checked; c.setAttribute('aria-label', label);
      c.addEventListener('change', () => onChange(c.checked));
      const td = cell(); td.appendChild(c); return td;
    };
    for (const d of D.dettes) {
      const tr = document.createElement('tr');
      tr.append(coche(detteOn(d), `Compter ${d.nom}`, on => { H.dettes[d.key] = on; save(); render(); }), cell(d.nom), cell(eur(d.v), 'cp-num'));
      tb.appendChild(tr);
    }
    H.dettesExtra.forEach((d, i) => {
      const tr = document.createElement('tr');
      const c1 = cell(); c1.appendChild(input(d.nom, 'Nom de la dette', v => { d.nom = v; save(); }, 'sim-nom'));
      const c2 = cell(undefined, 'cp-num');
      c2.append(input(fmtIn(d.v), d.nom, v => { d.v = parse(v); save(); render(); }),
        delBtn('Retirer cette dette', () => { H.dettesExtra.splice(i, 1); save(); build(); }));
      tr.append(coche(d.on, `Compter ${d.nom}`, on => { d.on = on; save(); render(); }), c1, c2);
      tb.appendChild(tr);
    });
  }

  function render() {
    const h = H.hyp, c = compute(h.payants), obj = objectif(), n26 = REF.payants || 0;
    ['bill', 'bar', 'resto', 'reprises', 'achats', 'achatsResto'].forEach(k => { $(`ref_${k}`).textContent = eur(REF[k]); });
    const CO = D.cotisations || { montant: 0, membres: 0, recu: 0, periode: '' };
    $('ref_coti').textContent = eur(CO.recu);
    $('rCoti').textContent = eur(c.rCoti);
    $('hMembres').textContent = `Aujourd'hui : ${CO.membres} membres actifs`;
    $('hCoti').textContent = `Actuelle : ${eur(CO.montant)}${CO.periode ? ` · ${CO.periode} : ${eur(CO.recu)} reçus` : ''}${(h.cotisation ?? 0) !== CO.montant ? ` · hausse envisagée : ${(h.cotisation ?? 0) > CO.montant ? '+' : ''}${eur((h.cotisation ?? 0) - CO.montant)}` : ''}`;
    $('rTot26').textContent = eur(REF.bill + REF.bar + REF.resto + REF.reprises + CO.recu + lignesPostes('recette').reduce((t, p) => t + p.ref, 0));
    $('dTot26').textContent = eur(REF.achats + REF.achatsResto + lignesPostes('depense').reduce((t, p) => t + p.ref, 0));
    const p26 = REF.presents || 0;
    $('hPay').textContent = `${PREV} : ${n26} billets payés (fréquentation encodée)`;
    $('hPresence').textContent = n26 ? `${PREV} : ${n26 - (REF.absents || 0)} billets utilisés sur ${n26} (${fmtIn(Math.round((n26 - (REF.absents || 0)) / n26 * 1000) / 10)} %)` : `${PREV} : —`;
    $('hInvites').textContent = `Pas d'entrée payée, mais du bar. ${PREV} : ${REF.invitations || 0}`;
    $('presentsNote').textContent = `Personnes présentes en ${D.annee} : ${Math.round(h.payants * (h.presence ?? 100) / 100 + h.invites)} (${PREV} : ${p26}).`;
    $('hPrix').textContent = n26 ? `${PREV} : ${eur(REF.bill / n26)} (${eur(REF.bill)} ÷ ${n26})` : `${PREV} : —`;
    $('hBar').textContent = p26 ? `${PREV} : ${eur(REF.bar / p26)} (${eur(REF.bar)} ÷ ${p26} présents)` : `${PREV} : —`;
    $('hCout').textContent = REF.bar ? `${PREV} : ${fmtIn(Math.round((REF.achats - REF.reprises) / REF.bar * 1000) / 10)} % ((${eur(REF.achats)} − ${eur(REF.reprises)} repris) ÷ ${eur(REF.bar)})` : `${PREV} : —`;
    $('hResto').textContent = p26 && REF.resto ? `${PREV} : ${eur(REF.resto / p26)} (${eur(REF.resto)} ÷ ${p26} présents)` : `${PREV} : —`;
    $('hCoutResto').textContent = REF.resto ? `${PREV} : ${fmtIn(Math.round(REF.achatsResto / REF.resto * 1000) / 10)} % (${eur(REF.achatsResto)} ÷ ${eur(REF.resto)})` : `${PREV} : —`;
    $('tresorerie').textContent = eur(D.tresorerie);
    $('hTreso').textContent = D.tresorerieDetail.map(x => `${x.nom} ${eur(x.solde)}`).join(' · ');

    $('rBill').textContent = eur(c.rBill); $('rBar').textContent = eur(c.rBar); $('rResto').textContent = eur(c.rResto); $('rTot').textContent = eur(c.R);
    $('dBar').textContent = eur(c.dBar); $('dResto').textContent = eur(c.dResto); $('dTot').textContent = eur(c.D);
    $('objectif').textContent = eur(obj);
    $('sR').textContent = eur(c.R); $('sD').textContent = eur(c.D);
    $('sRes').textContent = eur(c.res); signe($('sRes'), c.res);
    $('sObj').textContent = eur(obj);
    const reste = c.res - obj;
    $('sReste').textContent = eur(reste); signe($('sReste'), reste);
    $('kResultat').textContent = eur(c.res); signe($('kResultat'), c.res);
    $('kResultatN').textContent = `${eur(c.R)} de recettes − ${eur(c.D)} de dépenses`;
    $('kObjectif').textContent = eur(obj);
    $('kEcart').textContent = eur(reste); signe($('kEcart'), reste);
    $('kEcartN').textContent = reste >= 0 ? 'Dette rattrapée' : 'Il manque ce montant';

    // Ce que rapporte une entrée payante : l'entrée, plus la marge sur ce que la personne boit et mange
    const margeBoissons = h.bar * (1 - h.coutBar / 100), margeResto = h.resto * (1 - h.coutResto / 100);
    const margeBar = margeBoissons + margeResto, presence = (h.presence ?? 100) / 100, margePayant = h.prix + margeBar * presence;
    $('margeNote').textContent = `Chaque billet payé rapporte ${eur(margePayant)} net : entrée ${eur(h.prix)} + marge du bar et de la nourriture ${eur(margeBar)} par présent × ${fmtIn(Math.round(presence * 1000) / 10)} % de présence.`;
    const aCouvrir = c.dFix - c.rFix - h.invites * margeBar;
    const besoin = margePayant > 0 ? Math.ceil(Math.max(0, aCouvrir + obj) / margePayant) : null;
    const equilibre = margePayant > 0 ? Math.ceil(Math.max(0, aCouvrir) / margePayant) : null;
    $('kSeuil').textContent = besoin === null ? 'impossible' : String(besoin);
    $('kSeuilN').textContent = equilibre === null ? 'Marge par personne nulle ou négative' : `${equilibre} pour l'équilibre, ${besoin} pour rattraper la dette`;

    const v = $('verdict');
    v.className = `sim-verdict ${reste >= 0 ? 'ok' : 'ko'}`;
    v.textContent = reste >= 0
      ? `Avec ${h.payants} billets payés, l'édition rembourse la dette et laisse ${eur(reste)} de marge.`
      : `Avec ${h.payants} billets payés, il manque ${eur(-reste)} pour rattraper la dette.`;
    $('leviers').textContent = reste < 0 && h.payants > 0
      ? `Pour combler l'écart, au choix : ${besoin === null ? '' : `${besoin} billets payés au lieu de ${h.payants} ; `}un prix moyen d'entrée de ${eur(h.prix + (-reste) / h.payants)} au lieu de ${eur(h.prix)} ; ${eur(-reste)} de sponsoring en plus ; ou autant d'économies sur les dépenses.`
      : '';

    const tb = $('scen'); tb.textContent = '';
    [...new Set([150, 175, 200, 225, 250, 300, h.payants])].sort((a, b) => a - b).forEach(p => {
      const s = compute(p), rr = s.res - obj;
      const tr = document.createElement('tr');
      if (p === h.payants) tr.className = 'sim-cur';
      [String(p), eur(s.R), eur(s.D), eur(s.res), eur(rr)].forEach((t, i) => {
        const td = cell(t, i ? 'cp-num' : '');
        if (i === 3) signe(td, s.res);
        if (i === 4) signe(td, rr);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
  }

  function build() {
    document.querySelectorAll('#cpSim [data-k]').forEach(el => { el.value = fmtIn(H.hyp[el.dataset.k]); });
    $('slPayants').value = H.hyp.payants;
    rowsFixes('recettesFixes', 'recette');
    rowsFixes('depensesFixes', 'depense');
    rowsDettes();
    render();
  }

  document.querySelectorAll('#cpSim [data-k]').forEach(el => el.addEventListener('input', () => {
    const k = el.dataset.k;
    H.hyp[k] = parse(el.value);
    if (k === 'payants' || k === 'invites' || k === 'membres') H.hyp[k] = Math.max(0, Math.round(H.hyp[k]));
    if (k === 'presence') H.hyp[k] = Math.min(100, Math.max(0, H.hyp[k]));
    if (k === 'payants') $('slPayants').value = H.hyp.payants;
    save(); render();
  }));
  $('slPayants').addEventListener('input', e => {
    H.hyp.payants = parseInt(e.target.value, 10) || 0;
    document.querySelector('#cpSim [data-k="payants"]').value = H.hyp.payants;
    save(); render();
  });
  $('simRatios').addEventListener('click', () => {
    const d = D.defaut.hyp;
    Object.assign(H.hyp, { prix: d.prix, presence: d.presence, bar: d.bar, coutBar: d.coutBar, resto: d.resto, coutResto: d.coutResto });
    save(); build();
  });
  $('simAddR').addEventListener('click', () => { H.extras.recettes.push({ nom: 'Nouvelle recette', v: 0 }); save(); build(); });
  $('simAddD').addEventListener('click', () => { H.extras.depenses.push({ nom: 'Nouvelle dépense', v: 0 }); save(); build(); });
  $('simAddDette').addEventListener('click', () => { H.dettesExtra.push({ nom: 'Nouvelle dette', v: 0, on: true }); save(); build(); });
  $('simReset').addEventListener('click', async () => {
    if (!await gfConfirm({ title: 'Repartir des comptes ?', message: `Toutes les hypothèses de ${D.annee} sont remplacées par les chiffres de ${PREV} tirés du journal.`, confirmLabel: 'Repartir des comptes', danger: true })) return;
    charger(D.defaut);
    save(); build();
  });

  // ── Exports dans le budget : la simulation actuelle est-elle encore celle d'un export ? ──
  // Comparaison canonique : valeurs par défaut complétées, clés triées, nombres au centime
  const canon = x => (Array.isArray(x) ? x.map(canon)
    : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => [k, canon(x[k])]))
      : typeof x === 'number' ? Math.round(x * 100) / 100 : x);
  const signature = e => JSON.stringify(canon(e && {
    hyp: { ...D.defaut.hyp, ...(e.hyp || {}) }, postes: { ...D.defaut.postes, ...(e.postes || {}) },
    extras: e.extras || { recettes: [], depenses: [] }, dettes: e.dettes || {}, dettesExtra: e.dettesExtra || [],
  }));
  function marquerExports() {
    const actuelle = signature({ v: 2, ...H });
    (D.exports || []).forEach(x => {
      const el = document.querySelector(`[data-export-diff="${x.id}"]`);
      if (!el) return;
      let e = null; try { e = JSON.parse(x.etat); } catch { /* ancien export */ }
      el.textContent = e && signature(e) === actuelle ? '· identique à la simulation affichée' : '· la simulation a changé depuis';
    });
  }
  const exportModal = $('simExportModal');
  if (exportModal) {
    $('simExport').addEventListener('click', () => {
      const c = compute(H.hyp.payants);
      $('simExportResume').textContent = `${H.hyp.payants} billets payés · recettes ${eur(c.R)} · dépenses ${eur(c.D)} · résultat ${eur(c.res)} · dette à rattraper ${eur(objectif())}.`;
      $('simExportError').textContent = '';
      gfModal.open(exportModal, { focus: '#simExportNom' });
    });
    $('simExportForm').addEventListener('submit', event => {
      event.preventDefault();
      $('simExportError').textContent = '';
      clearTimeout(timer);
      gfApi.busy($('simExportSave'), async () => {
        try {
          const r = await gfApi('/admin/comptabilite/simulateur/exporter', { method: 'POST', json: {
            edition_id: D.editionId, etat: { v: 2, ...H }, nom: $('simExportNom').value,
            reference: $('simExportRef').checked, verrouiller: $('simExportLock').checked,
          } });
          location.href = `/admin/comptabilite/budget?edition=${D.editionId}&version=${r.id}&ok=exporte`;
        } catch (err) { $('simExportError').textContent = err.message; }
      });
    });
  }

  build();
  marquerExports();
})();
