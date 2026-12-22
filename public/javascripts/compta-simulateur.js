/* Simulateur de budget d'une édition : affluence, prix, recettes, dépenses et dettes réglables.
   L'état part des comptes de l'édition précédente (calculés par le serveur) et s'enregistre
   automatiquement pour toute l'équipe. Rien n'est écrit dans le journal ni dans les budgets. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const dataEl = $('cpSimData');
  if (!dataEl) return;
  const DATA = JSON.parse(dataEl.textContent);
  const clone = o => JSON.parse(JSON.stringify(o));
  const PREV = DATA.precedent ? DATA.precedent.annee : DATA.annee - 1;

  let S = clone(DATA.etat);
  const complete = () => {
    const d = DATA.defaut;
    ['payants', 'invites', 'prix', 'bar', 'coutBar', 'resto', 'coutResto', 'reprises27', 'tresorerie', 'reserve'].forEach(k => { if (typeof S[k] !== 'number') S[k] = d[k] || 0; });
    S.ref26 = { ...d.ref26, ...(S.ref26 || {}) };
    ['recettes', 'depenses', 'dettes'].forEach(k => { if (!Array.isArray(S[k])) S[k] = clone(d[k]); });
  };
  complete();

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
        await gfApi('/admin/comptabilite/simulateur', { method: 'POST', json: { edition_id: DATA.editionId, etat: S } });
        statut('Enregistré.');
      } catch (err) {
        statut('');
        gfToast(err.message, 'error');
      }
    }, 900);
  };
  statut(DATA.enregistre ? 'Simulation enregistrée.' : 'Nouvelle simulation : rien n\'est encore enregistré.');

  function compute(p) {
    const payants = Math.max(0, p), personnes = payants + S.invites;
    const rBill = payants * S.prix, rBar = personnes * S.bar, dBar = rBar * S.coutBar / 100;
    const rResto = personnes * S.resto, dResto = rResto * S.coutResto / 100;
    const rFix = S.recettes.reduce((t, l) => t + l.v, 0) + S.reprises27, dFix = S.depenses.reduce((t, l) => t + l.v, 0);
    const R = rBill + rBar + rResto + rFix, D = dBar + dResto + dFix;
    return { rBill, rBar, dBar, rResto, dResto, rFix, dFix, R, D, res: R - D };
  }
  const objectif = () => {
    const dettes = S.dettes.filter(d => d.on).reduce((t, d) => t + d.v, 0);
    return Math.max(0, dettes - Math.max(0, S.tresorerie - S.reserve));
  };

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

  function rowsFixes(tbodyId, list) {
    const tb = $(tbodyId); tb.textContent = '';
    list.forEach((l, i) => {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td');
      td1.appendChild(input(l.nom, 'Nom du poste', v => { l.nom = v; save(); }, 'sim-nom'));
      const td2 = document.createElement('td'); td2.className = 'cp-num';
      td2.appendChild(input(fmtIn(l.ref), `${l.nom} ${PREV}`, v => { l.ref = parse(v); save(); render(); }));
      const td3 = document.createElement('td'); td3.className = 'cp-num';
      td3.append(input(fmtIn(l.v), `${l.nom} ${DATA.annee}`, v => { l.v = parse(v); save(); render(); }),
        delBtn('Retirer ce poste', () => { list.splice(i, 1); save(); build(); }));
      tr.append(td1, td2, td3); tb.appendChild(tr);
    });
  }
  function rowsDettes() {
    const tb = document.querySelector('#simDettesTable tbody'); tb.textContent = '';
    S.dettes.forEach((d, i) => {
      const tr = document.createElement('tr');
      const td0 = document.createElement('td');
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = d.on; c.setAttribute('aria-label', `Compter ${d.nom}`);
      c.addEventListener('change', () => { d.on = c.checked; save(); render(); });
      td0.appendChild(c);
      const td1 = document.createElement('td');
      td1.appendChild(input(d.nom, 'Nom de la dette', v => { d.nom = v; save(); }, 'sim-nom'));
      const td2 = document.createElement('td'); td2.className = 'cp-num';
      td2.append(input(fmtIn(d.v), d.nom, v => { d.v = parse(v); save(); render(); }),
        delBtn('Retirer cette dette', () => { S.dettes.splice(i, 1); save(); build(); }));
      tr.append(td0, td1, td2); tb.appendChild(tr);
    });
  }

  function render() {
    const c = compute(S.payants), obj = objectif(), r = S.ref26, n26 = r.payants || 0;
    $('rTot26').textContent = eur(r.bill + r.bar + r.resto + r.reprises + S.recettes.reduce((t, l) => t + (l.ref || 0), 0));
    $('dTot26').textContent = eur(r.achats + r.achatsResto + S.depenses.reduce((t, l) => t + (l.ref || 0), 0));
    $('hPay').textContent = `${PREV} : ${n26}`;
    $('hPrix').textContent = n26 ? `${PREV} : ${eur(r.bill / n26)} (${eur(r.bill)} ÷ ${n26})` : `${PREV} : —`;
    $('hBar').textContent = n26 ? `${PREV} : ${eur(r.bar / n26)} (${eur(r.bar)} ÷ ${n26})` : `${PREV} : —`;
    $('hCout').textContent = r.bar ? `${PREV} : ${fmtIn(Math.round((r.achats - r.reprises) / r.bar * 1000) / 10)} % ((${eur(r.achats)} − ${eur(r.reprises)} repris) ÷ ${eur(r.bar)})` : `${PREV} : —`;
    $('hResto').textContent = n26 && r.resto ? `${PREV} : ${eur(r.resto / n26)} (${eur(r.resto)} ÷ ${n26})` : `${PREV} : —`;
    $('hCoutResto').textContent = r.resto ? `${PREV} : ${fmtIn(Math.round(r.achatsResto / r.resto * 1000) / 10)} % (${eur(r.achatsResto)} ÷ ${eur(r.resto)})` : `${PREV} : —`;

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
    const margeBoissons = S.bar * (1 - S.coutBar / 100), margeResto = S.resto * (1 - S.coutResto / 100);
    const margeBar = margeBoissons + margeResto, margePayant = S.prix + margeBar;
    $('margeNote').textContent = `Chaque entrée payante rapporte ${eur(margePayant)} net : entrée ${eur(S.prix)} + marge des boissons ${eur(margeBoissons)} + marge de la nourriture ${eur(margeResto)}.`;
    const fixes = c.dFix - c.rFix - S.invites * margeBar;
    const besoin = margePayant > 0 ? Math.ceil(Math.max(0, fixes + obj) / margePayant) : null;
    const equilibre = margePayant > 0 ? Math.ceil(Math.max(0, fixes) / margePayant) : null;
    $('kSeuil').textContent = besoin === null ? 'impossible' : String(besoin);
    $('kSeuilN').textContent = equilibre === null ? 'Marge par personne nulle ou négative' : `${equilibre} pour l'équilibre, ${besoin} pour rattraper la dette`;

    const v = $('verdict');
    v.className = `sim-verdict ${reste >= 0 ? 'ok' : 'ko'}`;
    v.textContent = reste >= 0
      ? `Avec ${S.payants} entrées payantes, l'édition rembourse la dette et laisse ${eur(reste)} de marge.`
      : `Avec ${S.payants} entrées payantes, il manque ${eur(-reste)} pour rattraper la dette.`;
    $('leviers').textContent = reste < 0 && S.payants > 0
      ? `Pour combler l'écart, au choix : ${besoin === null ? '' : `${besoin} entrées payantes au lieu de ${S.payants} ; `}un prix moyen d'entrée de ${eur(S.prix + (-reste) / S.payants)} au lieu de ${eur(S.prix)} ; ${eur(-reste)} de sponsoring en plus ; ou autant d'économies sur les dépenses.`
      : '';

    const tb = $('scen'); tb.textContent = '';
    [...new Set([150, 175, 200, 225, 250, 300, S.payants])].sort((a, b) => a - b).forEach(p => {
      const s = compute(p), rr = s.res - obj;
      const tr = document.createElement('tr');
      if (p === S.payants) tr.className = 'sim-cur';
      [String(p), eur(s.R), eur(s.D), eur(s.res), eur(rr)].forEach((t, i) => {
        const td = document.createElement('td'); td.textContent = t;
        if (i) td.className = 'cp-num';
        if (i === 3) signe(td, s.res);
        if (i === 4) signe(td, rr);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
  }

  function build() {
    document.querySelectorAll('#cpSim [data-k]').forEach(el => { el.value = fmtIn(S[el.dataset.k]); });
    document.querySelectorAll('#cpSim [data-r]').forEach(el => { el.value = fmtIn(S.ref26[el.dataset.r]); });
    $('slPayants').value = S.payants;
    rowsFixes('recettesFixes', S.recettes);
    rowsFixes('depensesFixes', S.depenses);
    rowsDettes();
    render();
  }

  document.querySelectorAll('#cpSim [data-k]').forEach(el => el.addEventListener('input', () => {
    const k = el.dataset.k;
    S[k] = parse(el.value);
    if (k === 'payants' || k === 'invites') S[k] = Math.max(0, Math.round(S[k]));
    if (k === 'payants') $('slPayants').value = S.payants;
    save(); render();
  }));
  document.querySelectorAll('#cpSim [data-r]').forEach(el => el.addEventListener('input', () => {
    S.ref26[el.dataset.r] = el.dataset.r === 'payants' ? Math.max(0, Math.round(parse(el.value))) : parse(el.value);
    save(); render();
  }));
  $('slPayants').addEventListener('input', e => {
    S.payants = parseInt(e.target.value, 10) || 0;
    document.querySelector('#cpSim [data-k="payants"]').value = S.payants;
    save(); render();
  });
  $('simRatios').addEventListener('click', () => {
    const r = S.ref26;
    if (r.payants) { S.prix = Math.round(r.bill / r.payants * 100) / 100; S.bar = Math.round(r.bar / r.payants * 100) / 100; S.resto = Math.round(r.resto / r.payants * 100) / 100; }
    if (r.bar) S.coutBar = Math.round((r.achats - r.reprises) / r.bar * 1000) / 10;
    if (r.resto) S.coutResto = Math.round(r.achatsResto / r.resto * 1000) / 10;
    save(); build();
  });
  $('simAddR').addEventListener('click', () => { S.recettes.push({ nom: 'Nouvelle recette', ref: 0, v: 0 }); save(); build(); });
  $('simAddD').addEventListener('click', () => { S.depenses.push({ nom: 'Nouvelle dépense', ref: 0, v: 0 }); save(); build(); });
  $('simAddDette').addEventListener('click', () => { S.dettes.push({ nom: 'Nouvelle dette', v: 0, on: true }); save(); build(); });
  $('simDettes').addEventListener('click', async () => {
    if (!await gfConfirm({ title: 'Reprendre les dettes et la banque ?', message: 'La liste des dettes et l\'argent disponible sont remplacés par ceux de la comptabilité aujourd\'hui. Le reste de la simulation ne change pas.', confirmLabel: 'Reprendre' })) return;
    S.dettes = clone(DATA.defaut.dettes);
    S.tresorerie = DATA.defaut.tresorerie;
    save(); build();
  });
  $('simReset').addEventListener('click', async () => {
    if (!await gfConfirm({ title: 'Repartir des comptes ?', message: `Toute la simulation est remplacée par les comptes de ${PREV}, les dettes et la banque d'aujourd'hui.`, confirmLabel: 'Repartir des comptes', danger: true })) return;
    S = clone(DATA.defaut);
    complete();
    save(); build();
  });

  build();
})();
