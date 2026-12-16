/* Affichage d'une conversation : messages empilés, anciens repliés, citations masquées.
   gfMailThread({ images, dark, reply, remove, changed }) ; le corps de chaque message se charge à part.
   refresh() redessine les messages ouverts, par exemple au passage en mode sombre. */
(function () {
  'use strict';

  const COLLAPSE_RUN = 3;
  const SNIPPET_MAX = 120;
  const frameCsp = allowImages => `default-src 'none'; style-src 'unsafe-inline'; img-src data:${allowImages ? ' https: http:' : ''}; font-src data:`;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = name => `<svg class="ic" aria-hidden="true"><use href="#${name}"/></svg>`;
  const person = item => (item && (item.name ? `${item.name} <${item.address}>` : item.address)) || '';
  const people = list => (list || []).map(person).join(', ');
  const size = bytes => (bytes < 1048576 ? `${Math.max(Math.round(bytes / 1024), 1)} Ko` : `${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo`);
  const longDate = iso => new Date(iso).toLocaleString('fr-BE', { dateStyle: 'long', timeStyle: 'short' });
  const shortDate = iso => new Date(iso).toLocaleString('fr-BE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const initials = name => String(name || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('');

  // Formules d'en-tête de citation des messageries courantes, en français et en anglais.
  const QUOTE_LINE = /^\s*(Le\s.{5,160}\sa\sécrit\s?:|On\s.{5,160}\swrote\s?:|-{2,}\s*(Message d.origine|Message transféré|Original Message|Forwarded message)|(De|From)\s?:\s.{1,200}(Envoyé|Sent|Date)\s?:)/is;
  const QUOTE_SELECTOR = 'blockquote[type="cite"], .gmail_quote, .gmail_extra, .yahoo_quoted, .moz-cite-prefix, #divRplyFwdMsg, #appendonsend, [style*="border-left:2px solid #d6d9e0"]';

  function cutFrom(node, body) {
    const quote = document.createElement('div');
    let current = node;
    while (current && current !== body) {
      const parent = current.parentNode;
      const following = [];
      for (let next = current.nextSibling; next; next = next.nextSibling) following.push(next);
      if (current === node) quote.appendChild(current);
      following.forEach(item => quote.appendChild(item));
      current = parent;
    }
    return quote.innerHTML;
  }

  // Analyse sur un document inerte : rien de ce HTML ne s'exécute ni ne se charge ici.
  function splitHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body;
    let start = body.querySelector(QUOTE_SELECTOR);
    if (!start) {
      start = [...body.querySelectorAll('div, p, hr, blockquote')].find(element => {
        const text = element.textContent;
        return text.length < 100000 && QUOTE_LINE.test(text) && element.querySelectorAll('div, p').length < 40;
      });
    }
    if (!start) return { main: html, quote: '' };
    const quote = cutFrom(start, body);
    // Un message qui n'est qu'une citation (transfert sans commentaire) reste affiché tel quel.
    if (!body.textContent.trim() && !body.querySelector('img')) return { main: html, quote: '' };
    return { main: body.innerHTML, quote };
  }

  function splitText(text) {
    const lines = String(text || '').split(/\r?\n/);
    let cut = lines.findIndex((line, index) => QUOTE_LINE.test(`${line} ${lines[index + 1] || ''}`) || /^\s*>/.test(line));
    if (cut <= 0 && !lines.slice(0, Math.max(cut, 0)).join('').trim()) cut = -1;
    if (cut < 0) return { main: String(text || ''), quote: '' };
    return { main: lines.slice(0, cut).join('\n').trimEnd(), quote: lines.slice(cut).join('\n') };
  }

  /* Mode sombre : le message est inversé puis ses images, vidéos et fonds illustrés le sont de nouveau.
     Les deux filtres se compensent exactement, les photos gardent leurs couleurs ; le contraste réduit
     évite le noir pur et le blanc éclatant. */
  const DARK_STYLE = 'html{background:#fff;filter:invert(1) hue-rotate(180deg) contrast(.9)}'
    + 'img,video,picture,[style*="background-image"]{filter:contrast(1.1112) hue-rotate(180deg) invert(1)}';

  const plainHtml = text => `<pre style="white-space:pre-wrap;font:15px/1.5 Arial,sans-serif;margin:0">${esc(text)}</pre>`;

  function bodyParts(body) {
    if (body.html) return splitHtml(body.html);
    const { main, quote } = splitText(body.texte);
    return { main: plainHtml(main), quote: quote ? plainHtml(quote) : '' };
  }

  function snippetOf(body) {
    const { main } = body.html ? splitHtml(body.html) : splitText(body.texte);
    const text = body.html ? new DOMParser().parseFromString(main, 'text/html').body.textContent : main;
    return text.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_MAX);
  }

  window.gfMailThread = function (hooks) {
    const root = document.getElementById('mailThread');
    let conversation = null;
    let request = 0;
    let showAll = false;

    const nameOf = message => (message.expedie ? 'Nous' : (message.de.name || message.de.address || 'Expéditeur inconnu'));
    const keyOf = message => `${message.dossier}:${message.uid}`;
    const byKey = key => conversation.messages.find(message => keyOf(message) === key);

    function cardHtml(message) {
      const open = message.ouvert;
      const body = message.body;
      const folderTag = message.role === 'sent' ? 'Envoyé' : '';
      const rows = body ? [
        ['De', person(body.de)],
        ['À', people(body.a)],
        ['Copie', people(body.cc)],
        ['Copie cachée', people(body.cci)],
        ['Date', longDate(body.date)],
        ['Envoyé par', body.auteur],
      ].filter(row => row[1]) : [];
      const query = encodeURIComponent(message.dossier);
      return `<section class="mt-card${open ? ' is-open' : ''}${message.lu || message.expedie ? '' : ' is-unread'}" data-key="${esc(keyOf(message))}">
        <div class="mt-head" role="button" tabindex="0" aria-expanded="${open ? 'true' : 'false'}" data-mt-toggle>
          <span class="mt-avatar" aria-hidden="true">${esc(initials(nameOf(message)))}</span>
          <span class="mt-who">
            <span class="mt-name">${esc(nameOf(message))}${folderTag ? `<i>${folderTag}</i>` : ''}</span>
            <span class="mt-snippet">${open ? `À ${esc((body ? body.a.map(item => item.name || item.address).join(', ') : message.a) || 'destinataire masqué')}` : esc(message.extrait || '')}</span>
          </span>
          ${message.pieceJointe ? `<span class="mt-clip" title="Pièce jointe">${icon('i-paperclip')}</span>` : ''}
          <span class="mt-date">${esc(shortDate(message.date))}</span>
          <div class="row-menu" data-mt-menu>
            <button type="button" class="admin-icon-btn" data-row-menu aria-haspopup="true" aria-expanded="false" aria-label="Actions du message" title="Actions du message">${icon('i-ellipsis')}</button>
            <div class="row-menu-list" hidden>
              <button type="button" data-mt-reply="repondre">Répondre</button>
              <button type="button" data-mt-reply="tous">Répondre à tous</button>
              <button type="button" data-mt-reply="transferer">Transférer</button>
              <button type="button" class="row-menu-danger" data-mt-remove>Supprimer ce message</button>
            </div>
          </div>
        </div>
        ${open ? `<div class="mt-body">
          ${body ? `
            <details class="mt-details"><summary>Détails</summary><dl class="mail-meta">${rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')}</dl></details>
            ${body.imagesBloquees ? '<p class="mail-notice">Images distantes bloquées. <button type="button" class="btn btn-secondary btn-sm" data-mt-images>Afficher les images</button></p>' : ''}
            ${body.pieces.length ? `<ul class="mail-attachments">${body.pieces.map(piece => `<li><a class="dp-link" href="${esc(gfMailUrl(`/admin/mail/api/messages/${message.uid}/pieces/${piece.index}?dossier=${query}`))}">${esc(piece.nom)}</a> <span class="text-muted">${size(piece.taille)}</span></li>`).join('')}</ul>` : ''}
            <iframe class="mail-frame" title="Contenu du message" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>
            ${bodyParts(body).quote ? `<button type="button" class="mt-quote" data-mt-quote aria-expanded="${message.citation ? 'true' : 'false'}">${message.citation ? 'Masquer le message cité' : 'Afficher le message cité'}</button>` : ''}
          ` : '<p class="mt-loading">Chargement du message</p>'}
        </div>` : ''}
      </section>`;
    }

    // Hauteur du corps et non du document : celui-ci ne rétrécit pas quand la fenêtre s'élargit.
    function fitFrame(frame) {
      try {
        frame.style.height = `${Math.max(frame.contentDocument.body.scrollHeight + 8, 60)}px`;
      } catch { /* La hauteur par défaut reste lisible */ }
    }

    // Plein écran, volets redimensionnés : le texte se répartit autrement, chaque message est réajusté.
    let lastWidth = 0;
    if (window.ResizeObserver) {
      new ResizeObserver(([entry]) => {
        const width = Math.round(entry.contentRect.width);
        if (width === lastWidth) return;
        lastWidth = width;
        requestAnimationFrame(() => root.querySelectorAll('iframe').forEach(fitFrame));
      }).observe(root);
    }

    function fillFrame(message, card) {
      const frame = card.querySelector('iframe');
      if (!frame || !message.body) return;
      const { main, quote } = bodyParts(message.body);
      const html = message.citation ? `${main}<div style="margin-top:14px;padding-left:12px;border-left:2px solid #d6d9e0;color:#555">${quote}</div>` : main;
      const dark = Boolean(hooks.dark && hooks.dark());
      frame.classList.toggle('is-dark', dark);
      frame.style.height = '80px';
      frame.onload = () => fitFrame(frame);
      frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${frameCsp(message.images)}"><base target="_blank">
        <style>body{margin:0;padding:12px;font:15px/1.5 Arial,sans-serif;color:#222;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}${dark ? DARK_STYLE : ''}</style></head><body>${html}</body></html>`;
    }

    function renderCard(message) {
      const current = root.querySelector(`[data-key="${CSS.escape(keyOf(message))}"]`);
      if (!current) return;
      current.outerHTML = cardHtml(message);
      fillFrame(message, root.querySelector(`[data-key="${CSS.escape(keyOf(message))}"]`));
    }

    function render() {
      const messages = conversation.messages;
      const parts = [];
      let index = 0;
      while (index < messages.length) {
        let end = index;
        while (end < messages.length && !messages[end].ouvert) end += 1;
        const run = end - index;
        // Le premier message reste visible : il donne le contexte de la conversation.
        if (!showAll && run >= COLLAPSE_RUN && index === 0) {
          parts.push(cardHtml(messages[0]), `<button type="button" class="mt-more" data-mt-more>${run - 1} messages plus anciens</button>`);
          index = end;
        } else if (!showAll && run >= COLLAPSE_RUN) {
          parts.push(`<button type="button" class="mt-more" data-mt-more>${run} messages plus anciens</button>`);
          index = end;
        } else if (run) {
          messages.slice(index, end).forEach(message => parts.push(cardHtml(message)));
          index = end;
        } else {
          parts.push(cardHtml(messages[index]));
          index += 1;
        }
      }
      root.innerHTML = parts.join('');
      messages.filter(message => message.ouvert).forEach(message => {
        const card = root.querySelector(`[data-key="${CSS.escape(keyOf(message))}"]`);
        if (card) fillFrame(message, card);
      });
    }

    async function loadBody(message) {
      if (message.body && message.corpsImages === message.images) return message.body;
      const query = new URLSearchParams({ dossier: message.dossier, images: message.images ? '1' : '0' });
      const body = await gfMailApi(`/admin/mail/api/messages/${message.uid}?${query}`);
      Object.assign(message, { body, corpsImages: message.images, extrait: snippetOf(body) });
      return body;
    }

    async function loadAll(ticket) {
      const order = [...conversation.messages].sort((a, b) => Number(b.ouvert) - Number(a.ouvert));
      for (const message of order) {
        if (ticket !== request) return;
        try {
          await loadBody(message);
          if (ticket === request) renderCard(message);
        } catch (err) {
          if (message.ouvert) gfToast(err.message, 'error');
        }
      }
    }

    // Une nouvelle réponse arrive ouverte ; ce qui était déjà chargé ou ouvert reste en l'état.
    function open(next, previous) {
      request += 1;
      const known = new Map((previous ? previous.messages : []).map(message => [keyOf(message), message]));
      if (!previous) showAll = false;
      next.messages.forEach((message, position) => {
        const old = known.get(keyOf(message));
        const isLast = position === next.messages.length - 1;
        Object.assign(message, old ? { body: old.body, corpsImages: old.corpsImages, extrait: old.extrait, citation: old.citation, images: old.images, ouvert: old.ouvert || isLast } : {
          images: hooks.images(),
          citation: false,
          ouvert: isLast || (!message.lu && !message.expedie),
        });
      });
      conversation = next;
      render();
      loadAll(request).catch(() => {});
    }

    function close() {
      request += 1;
      conversation = null;
      root.innerHTML = '';
    }

    async function toggle(message) {
      message.ouvert = !message.ouvert;
      renderCard(message);
      if (message.ouvert && !message.body) {
        try {
          await loadBody(message);
          renderCard(message);
        } catch (err) {
          gfToast(err.message, 'error');
        }
      }
    }

    async function full(message) {
      const body = await loadBody(message);
      return { ...body, dossier: message.dossier };
    }

    root.addEventListener('click', async event => {
      if (event.target.closest('[data-mt-more]')) {
        showAll = true;
        return render();
      }
      const card = event.target.closest('[data-key]');
      const message = card && byKey(card.dataset.key);
      if (!message) return;
      const reply = event.target.closest('[data-mt-reply]');
      try {
        if (reply) return hooks.reply(await full(message), reply.dataset.mtReply);
        if (event.target.closest('[data-mt-remove]')) return hooks.remove(message);
        if (event.target.closest('[data-mt-images]')) {
          message.images = true;
          await loadBody(message);
          return renderCard(message);
        }
        if (event.target.closest('[data-mt-quote]')) {
          message.citation = !message.citation;
          return renderCard(message);
        }
        if (event.target.closest('[data-mt-menu]')) return null;
        if (event.target.closest('[data-mt-toggle]')) return toggle(message);
      } catch (err) {
        gfToast(err.message, 'error');
      }
      return null;
    });
    root.addEventListener('keydown', event => {
      const head = event.target.closest('[data-mt-toggle]');
      if (!head || event.target !== head || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      toggle(byKey(head.closest('[data-key]').dataset.key));
    });

    function refresh() {
      if (!conversation) return;
      conversation.messages.filter(message => message.ouvert && message.body).forEach(message => {
        const card = root.querySelector(`[data-key="${CSS.escape(keyOf(message))}"]`);
        if (card) fillFrame(message, card);
      });
    }

    return { open, close, full, refresh, last: () => conversation && conversation.messages[conversation.messages.length - 1] };
  };
})();
