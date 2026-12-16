/* Page de vote d'un membre (/vote/<jeton>).
   L'état complet arrive par le flux SSE /vote/<jeton>/flux à chaque changement (résolution
   ouverte ou close, procuration enregistrée par l'équipe) et dans la réponse de chaque action : la page ne sonde jamais
   le serveur, pour qu'une salle entière derrière le même Wi-Fi reste sous les limites.
   Tout le texte vient des locales (window.gfVotePage.strings) et passe par textContent.

   Vérifiabilité : le reçu d'un bulletin n'est donné qu'une fois, dans la réponse du vote. La page
   le garde dans le localStorage de l'appareil, le serveur ne sachant plus à qui il appartient.
   Après la clôture, la page télécharge le registre publié, recalcule son empreinte SHA-256,
   recompte les bulletins et cherche les reçus de l'appareil : tout le contrôle se fait ici, à
   partir du texte même qui a été scellé. */
(function () {
  'use strict';

  const page = window.gfVotePage;
  if (!page) return;
  const t = page.strings;
  const base = '/vote/' + page.token;
  let view = page.view;
  let lastRendered = '';

  const $ = id => document.getElementById(id);
  const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, key) => (key in vars ? vars[key] : match));

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'className') node.className = value;
      else if (key.startsWith('data-') || key.startsWith('aria-') || key === 'role' || key === 'type' || key === 'id' || key === 'for' || key === 'hidden') node.setAttribute(key, value === true ? '' : value);
      else node[key] = value;
    }
    for (const child of [].concat(children || [])) if (child) node.append(child);
    return node;
  }

  /* ── Dialogue de confirmation : l'action tourne dans le dialogue, les erreurs y restent affichées ── */
  const dialog = $('voteDialog');
  const dialogOk = $('voteDialogOk');
  const dialogError = $('voteDialogError');
  let pending = null;

  /* ── Reçus gardés sur l'appareil, par résolution et par voix ── */
  const receiptKey = 'gfVoteRecus:' + page.token;
  function receipts() {
    try { return JSON.parse(localStorage.getItem(receiptKey)) || {}; } catch { return {}; }
  }
  function saveReceipt(resolutionId, membreId, recu, choix) {
    const all = receipts();
    all[resolutionId + ':' + membreId] = { recu, choix };
    try { localStorage.setItem(receiptKey, JSON.stringify(all)); } catch { /* stockage refusé : le reçu reste affiché dans la notification */ }
  }
  const receiptOf = (resolutionId, membreId) => receipts()[resolutionId + ':' + membreId] || null;
  const receiptsFor = resolutionId => Object.entries(receipts())
    .filter(([key]) => key.split(':')[0] === String(resolutionId))
    .map(([, value]) => value);

  function confirmAction({ title, text, okLabel, run, done }) {
    pending = { run, done };
    $('voteDialogTitle').textContent = title;
    $('voteDialogText').textContent = text;
    dialogOk.textContent = okLabel || t.confirm_ok;
    dialogError.hidden = true;
    dialogOk.disabled = false;
    dialog.showModal();
  }

  $('voteDialogCancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { pending = null; });
  dialogOk.addEventListener('click', async () => {
    if (!pending || dialogOk.disabled) return;
    const { run, done } = pending;
    const label = dialogOk.textContent;
    dialogOk.disabled = true;
    dialogOk.textContent = t.sending;
    try {
      const data = await run();
      dialog.close();
      const message = typeof done === 'function' ? done(data) : done;
      if (message) gfToast(message, 'success', typeof done === 'function' ? 12000 : undefined);
    } catch (err) {
      dialogError.textContent = err.message;
      dialogError.hidden = false;
      dialogOk.disabled = false;
    } finally {
      dialogOk.textContent = label;
    }
  });

  async function post(path, body, deferUpdate) {
    let res;
    try {
      res = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body || {}),
      });
    } catch {
      throw new Error(t.err_network);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.error) throw new Error((data && data.error) || t.err_server);
    if (data.view && !deferUpdate) update(data.view);
    return data;
  }

  /* ── Procurations : enregistrées par l'équipe avant l'assemblée, montrées ici pour information ── */
  function renderProxy() {
    const section = $('voteProxy');
    const body = $('voteProxyBody');
    body.replaceChildren();
    if (view.mandataire) {
      body.append(el('p', { text: fill(t.proxy_given, { name: view.mandataire.nom }) }));
    } else if (view.mandants.length) {
      body.append(el('p', { text: t.proxy_held }));
      body.append(el('ul', { className: 'vote-mandants' }, view.mandants.map(m => el('li', { text: m.nom }))));
    }
    section.hidden = !body.childNodes.length;
  }

  /* ── Résolutions ── */
  const CHOICES = ['pour', 'contre', 'abstention'];
  const choiceLabel = choice => t['choice_' + choice];

  function voiceRow(resolution, voice) {
    const label = voice.self ? t.voice_own : fill(t.voice_proxy, { name: voice.nom });
    const row = el('div', { className: 'vote-voice' + (voice.voted ? ' is-done' : '') }, [el('span', { className: 'vote-voice-label', text: label })]);
    if (voice.voted) {
      const parts = [voice.choix ? fill(t.voted_choice, { choice: choiceLabel(voice.choix) }) : t.voted];
      if (voice.votePar) parts.push(fill(t.voted_by, { name: voice.votePar }));
      row.append(el('span', { className: 'vote-voted', text: parts.join(' · ') }));
      const kept = receiptOf(resolution.id, voice.membreId);
      if (kept) {
        row.append(el('span', { className: 'vote-receipt', text: fill(t.receipt, { recu: kept.recu }) }));
        if (resolution.statut === 'ouverte') row.append(el('span', { className: 'vote-hint vote-receipt-note', text: t.receipt_note }));
      }
      return row;
    }
    if (resolution.statut !== 'ouverte' || view.assemblee.closed) {
      if (resolution.statut === 'close') row.append(el('span', { className: 'vote-hint', text: t.not_voted }));
      return row;
    }
    row.append(el('div', { className: 'vote-choices', role: 'group', 'aria-label': label }, CHOICES.map(choice => el('button', {
      type: 'button',
      className: 'vote-choice vote-choice--' + choice,
      text: choiceLabel(choice),
      'data-key': 'choice-' + resolution.id + '-' + voice.membreId + '-' + choice,
      onclick: () => confirmAction({
        title: t.confirm_title,
        text: resolution.titre + ' — ' + fill(t.confirm_text, { voice: label, choice: choiceLabel(choice) }),
        run: async () => {
          const data = await post('/voter', { resolution: resolution.id, membre: voice.membreId, choix: choice }, true);
          if (data.recu) saveReceipt(resolution.id, voice.membreId, data.recu, choice);
          if (data.view) update(data.view, true);
          return data;
        },
        done: data => (data && data.recu ? fill(t.vote_ok_recu, { recu: data.recu }) : t.vote_ok),
      }),
    }))));
    return row;
  }

  function resultBlock(result) {
    const exprimes = result.pour + result.contre + result.abstention;
    const bar = choice => {
      const share = exprimes ? Math.round((result[choice] / exprimes) * 100) : 0;
      return el('li', { className: 'vote-bar vote-bar--' + choice }, [
        el('span', { className: 'vote-bar-label', text: choiceLabel(choice) }),
        el('span', { className: 'vote-bar-track', 'aria-hidden': 'true' }, [el('span', { className: 'vote-bar-fill', style: 'width:' + share + '%' })]),
        el('span', { className: 'vote-bar-value', text: String(result[choice]) }),
      ]);
    };
    return el('div', { className: 'vote-result' }, [
      el('span', { className: 'vote-badge ' + (result.adopted ? 'vote-badge--ok' : 'vote-badge--ko'), text: result.adopted ? t.result_adopted : t.result_rejected }),
      el('ul', { className: 'vote-bars' }, CHOICES.map(bar)),
      el('p', { className: 'vote-hint', text: fill(t.result_turnout, { n: result.votants, total: result.membres }) }),
    ]);
  }

  /* ── Vérification du dépouillement ── */
  async function sha256Hex(text) {
    if (!window.crypto || !crypto.subtle || !window.TextEncoder) return null;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }

  // Lecture du registre publié (format écrit par utils/voteService.js, resolutionRegister).
  function parseRegister(text) {
    const lines = text.split('\n');
    const ballots = [];
    const marks = [];
    let i = lines.findIndex(line => line.startsWith('Bulletins : '));
    if (i < 0) return null;
    const nBallots = Number(lines[i].slice(12));
    for (let k = 1; k <= nBallots; k++) {
      const [recu, choix] = (lines[i + k] || '').split(' ');
      ballots.push({ recu, choix });
    }
    i += nBallots + 1;
    if (!(lines[i] || '').startsWith('Émargement : ')) return null;
    const nMarks = Number(lines[i].slice(13));
    for (let k = 1; k <= nMarks; k++) {
      const parts = (lines[i + k] || '').split(' | ');
      const mode = parts.pop();
      marks.push({ nom: parts[0], choix: parts[1] || null, proxy: mode.startsWith('procuration : ') ? mode.slice(14) : null });
    }
    return { ballots, marks };
  }

  const registerCache = new Map();
  function fetchRegister(url) {
    if (!registerCache.has(url)) {
      registerCache.set(url, fetch(url, { headers: { Accept: 'text/plain' } }).then(res => {
        if (!res.ok) throw new Error(t.verify_error);
        return res.text();
      }).catch(err => { registerCache.delete(url); throw err; }));
    }
    return registerCache.get(url);
  }

  function checkLine(ok, text) {
    return el('li', { className: 'vote-check ' + (ok === null ? '' : ok ? 'is-ok' : 'is-ko'), text });
  }

  async function fillVerification(body, resolution) {
    body.replaceChildren(el('p', { className: 'vote-hint', text: t.verify_loading }));
    let text;
    try { text = await fetchRegister(base + '/registre/' + resolution.id); } catch (err) {
      body.replaceChildren(el('p', { className: 'vote-error', text: err.message || t.verify_error }));
      return;
    }
    const parsed = parseRegister(text);
    const hash = await sha256Hex(text).catch(() => null);
    if (!parsed) {
      body.replaceChildren(el('p', { className: 'vote-error', text: t.verify_error }));
      return;
    }
    const counts = { pour: 0, contre: 0, abstention: 0 };
    parsed.ballots.forEach(b => { counts[b.choix] = (counts[b.choix] || 0) + 1; });
    const r = resolution.result || {};
    const countOk = counts.pour === r.pour && counts.contre === r.contre && counts.abstention === r.abstention;
    const marksOk = parsed.ballots.length === parsed.marks.length;
    const mine = receiptsFor(resolution.id);
    const byRecu = new Map(parsed.ballots.map(b => [b.recu, b.choix]));
    const checks = [
      checkLine(hash === null ? null : hash === resolution.empreinte, hash === null ? t.verify_hash_na : hash === resolution.empreinte ? t.verify_hash_ok : t.verify_hash_ko),
      checkLine(countOk, fill(countOk ? t.verify_count_ok : t.verify_count_ko, counts)),
      checkLine(marksOk, fill(marksOk ? t.verify_marks_ok : t.verify_marks_ko, { n: parsed.ballots.length, m: parsed.marks.length })),
    ];
    if (!mine.length) checks.push(checkLine(null, t.verify_mine_none));
    for (const kept of mine) {
      const found = byRecu.get(kept.recu);
      if (!found) checks.push(checkLine(false, fill(t.verify_mine_missing, { recu: kept.recu })));
      else if (found !== kept.choix) checks.push(checkLine(false, fill(t.verify_mine_changed, { recu: kept.recu, choice: choiceLabel(found), expected: choiceLabel(kept.choix) })));
      else checks.push(checkLine(true, fill(t.verify_mine_ok, { recu: kept.recu, choice: choiceLabel(found) })));
    }
    const ownRecus = new Set(mine.map(k => k.recu));
    const allOk = checks.every(li => !li.classList.contains('is-ko'));
    body.replaceChildren(...[
      el('ul', { className: 'vote-checks' }, checks),
      allOk ? null : el('p', { className: 'vote-error', role: 'alert', text: t.verify_problem }),
      el('p', { className: 'vote-hint vote-hash' }, [
        el('span', { text: t.verify_fingerprint + ' : ' }),
        el('code', { text: resolution.empreinte }),
      ]),
      el('details', { className: 'vote-sub-details' }, [
        el('summary', { text: fill(t.verify_ballots, { n: parsed.ballots.length }) }),
        el('ul', { className: 'vote-ballots' }, parsed.ballots.map(b => el('li', { className: ownRecus.has(b.recu) ? 'is-mine' : '' }, [
          el('code', { text: b.recu }),
          el('span', { text: choiceLabel(b.choix) || b.choix }),
        ]))),
      ]),
      el('details', { className: 'vote-sub-details' }, [
        el('summary', { text: fill(t.verify_marks, { n: parsed.marks.length }) }),
        el('ul', { className: 'vote-marks' }, parsed.marks.map(m => el('li', {
          text: [m.nom, m.choix ? choiceLabel(m.choix) : null, m.proxy ? fill(t.mark_proxy, { name: m.proxy }) : t.mark_in_person].filter(Boolean).join(' · '),
        }))),
      ]),
      el('a', { className: 'vote-link', href: base + '/registre/' + resolution.id, download: 'registre-resolution-' + resolution.id + '.txt', text: t.verify_download }),
    ].filter(Boolean));
  }

  // Les blocs ouverts le restent quand la page est redessinée par le flux.
  const openChecks = new Set();
  function verificationBlock(resolution) {
    const body = el('div', { className: 'vote-verify-body' });
    const details = el('details', { className: 'vote-verify', 'data-verify': String(resolution.id) }, [
      el('summary', { text: t.verify_title }),
      body,
    ]);
    details.addEventListener('toggle', () => {
      if (details.open) { openChecks.add(resolution.id); fillVerification(body, resolution); }
      else openChecks.delete(resolution.id);
    });
    if (openChecks.has(resolution.id)) { details.open = true; fillVerification(body, resolution); }
    return details;
  }

  function renderAssemblyCheck() {
    const section = $('voteVerify');
    const a = view.assemblee;
    if (!a.empreinte) { section.hidden = true; return; }
    section.hidden = false;
    const result = el('p', { className: 'vote-check', role: 'status' });
    const body = $('voteVerifyBody');
    body.replaceChildren(
      el('p', { text: t.assembly_verify_text }),
      el('p', { className: 'vote-hint vote-hash' }, [el('span', { text: t.verify_fingerprint + ' : ' }), el('code', { text: a.empreinte })]),
      el('div', { className: 'vote-verify-actions' }, [
        el('button', {
          type: 'button', className: 'vote-btn vote-btn--ghost', text: t.assembly_verify_btn, 'data-key': 'verify-assembly',
          onclick: async () => {
            result.className = 'vote-check';
            result.textContent = t.verify_loading;
            try {
              const hash = await sha256Hex(await fetchRegister(base + '/registre'));
              const ok = hash === null ? null : hash === a.empreinte;
              result.className = 'vote-check ' + (ok === null ? '' : ok ? 'is-ok' : 'is-ko');
              result.textContent = ok === null ? t.verify_hash_na : ok ? t.verify_hash_ok : t.verify_hash_ko;
            } catch (err) {
              result.className = 'vote-check is-ko';
              result.textContent = err.message || t.verify_error;
            }
          },
        }),
        el('a', { className: 'vote-link', href: base + '/registre', download: 'registre-verification.txt', text: t.verify_download }),
      ]),
      result
    );
  }

  function statusOf(resolution) {
    if (resolution.statut === 'ouverte') return { text: t.status_open, cls: 'vote-badge--open' };
    if (resolution.statut === 'close') return { text: t.status_closed, cls: '' };
    return { text: view.assemblee.closed ? t.status_not_held : t.status_upcoming, cls: '' };
  }

  const label = r => r.numero + (r.numero.includes('.') ? ' ' : '. ') + r.titre;

  function resolutionCard(resolution, sub) {
    const status = statusOf(resolution);
    const card = el('article', { className: 'vote-card vote-res' + (sub ? ' vote-res--sub' : '') + (resolution.statut === 'ouverte' ? ' is-open' : ''), 'data-res': String(resolution.id) }, [
      el('div', { className: 'vote-res-head' }, [
        el(sub ? 'h4' : 'h3', { className: 'vote-res-title', text: label(resolution) }),
        el('span', { className: 'vote-badge ' + status.cls, text: status.text }),
      ]),
    ]);
    if (resolution.description) card.append(el('p', { className: 'vote-res-desc', text: resolution.description }));
    if (resolution.statut !== 'brouillon') {
      card.append(el('p', { className: 'vote-res-rules' }, [
        el('strong', { text: resolution.secret ? t.secret : t.nominal }),
        document.createTextNode(' · ' + (resolution.secret ? t.secret_note : t.nominal_note) + ' ' + t['maj_' + resolution.majorite] + '. ' + t.abstention_note),
      ]));
    }
    if (resolution.statut === 'ouverte' && view.mandataire && !resolution.voices.some(v => v.self)) {
      card.append(el('p', { className: 'vote-hint', text: fill(t.proxy_given, { name: view.mandataire.nom }) }));
    }
    if (resolution.voices.length) card.append(el('div', { className: 'vote-voices' }, resolution.voices.map(voice => voiceRow(resolution, voice))));
    if (resolution.result) card.append(resultBlock(resolution.result));
    if (resolution.result && resolution.empreinte) card.append(verificationBlock(resolution));
    else if (resolution.statut === 'ouverte') card.append(el('p', { className: 'vote-hint', text: t.result_waiting }));
    return card;
  }

  // Un point regroupe des sous-votes votés un à un : son état suit celui de ses sous-votes.
  function pointCard(point) {
    const children = view.resolutions.filter(r => r.parentId === point.id);
    const done = children.filter(r => r.statut === 'close').length;
    let status = statusOf({ statut: 'brouillon' });
    if (children.some(r => r.statut === 'ouverte')) status = statusOf({ statut: 'ouverte' });
    else if (children.length && (done === children.length || (view.assemblee.closed && done))) status = statusOf({ statut: 'close' });
    const card = el('section', { className: 'vote-card vote-point' + (status.cls ? ' is-open' : '') }, [
      el('div', { className: 'vote-res-head' }, [
        el('h3', { className: 'vote-res-title', text: label(point) }),
        el('span', { className: 'vote-badge ' + status.cls, text: status.text }),
      ]),
    ]);
    if (point.description) card.append(el('p', { className: 'vote-res-desc', text: point.description }));
    if (children.length) {
      card.append(el('p', { className: 'vote-hint', text: fill(t.point_progress, { done, total: children.length }) }));
      card.append(el('div', { className: 'vote-subs' }, children.map(r => resolutionCard(r, true))));
    }
    return card;
  }

  function renderResolutions() {
    const list = $('voteResolutions');
    list.replaceChildren();
    const top = view.resolutions.filter(r => !r.parentId);
    if (!top.length) {
      list.append(el('p', { className: 'vote-hint', text: t.no_resolutions }));
      return;
    }
    top.forEach(r => list.append(r.estPoint ? pointCard(r) : resolutionCard(r, false)));
  }

  function renderHead() {
    const a = view.assemblee;
    const date = page.lang === 'en' ? a.dateEn : a.dateFr;
    $('voteTitle').textContent = a.titre;
    $('voteMeta').textContent = [date, a.lieu].filter(Boolean).join(' · ');
    $('voteMe').textContent = fill(t.voting_as, { name: view.me.nom });
    $('voteMessage').textContent = a.message || '';
    $('voteMessage').hidden = !a.message;
    $('voteClosed').hidden = !a.closed;
  }

  // Un nouvel état remplace la page : le focus revient sur l'élément équivalent s'il existe encore.
  // Un vote qui vient de s'ouvrir est amené à l'écran : dans une longue suite de sous-votes,
  // il serait sinon hors de vue sur un téléphone.
  const openIds = state => new Set((state ? state.resolutions : []).filter(r => r.statut === 'ouverte').map(r => r.id));
  let knownOpen = null;

  function update(next, force) {
    const signature = JSON.stringify(next);
    if (signature === lastRendered && !force) return;
    lastRendered = signature;
    view = next;
    const nowOpen = openIds(next);
    const fresh = knownOpen ? [...nowOpen].filter(id => !knownOpen.has(id)) : [];
    knownOpen = nowOpen;
    const active = document.activeElement && document.activeElement.getAttribute('data-key');
    renderHead();
    renderProxy();
    renderResolutions();
    renderAssemblyCheck();
    if (active) {
      const again = document.querySelector('[data-key="' + CSS.escape(active) + '"]');
      if (again) again.focus();
    }
    if (fresh.length && !dialog.open) {
      const card = document.querySelector('[data-res="' + fresh[0] + '"]');
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (card) card.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    }
  }

  /* ── Flux en direct ── */
  const live = $('voteLive');
  function setLive(ok) {
    live.textContent = ok ? t.live : t.offline;
    live.classList.toggle('is-off', !ok);
  }

  update(view);
  if ('EventSource' in window) {
    const source = new EventSource(base + '/flux');
    source.onopen = () => setLive(true);
    source.onmessage = event => {
      try { update(JSON.parse(event.data)); } catch { /* état illisible : le prochain envoi le remplace */ }
    };
    source.onerror = () => setLive(false);
    source.addEventListener('gone', () => { source.close(); location.reload(); });
  }
})();
