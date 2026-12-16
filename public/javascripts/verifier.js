(function () {
  'use strict';

  const t = window.gfVerifyStrings;
  const input = document.getElementById('verifyFile');
  const result = document.getElementById('verifyResult');
  const MAX_BYTES = 100 * 1024 * 1024;

  function show(kind, title, lines) {
    result.className = 'verify-result verify-result--' + kind;
    result.textContent = '';
    const heading = document.createElement('strong');
    heading.textContent = title;
    result.appendChild(heading);
    (lines || []).forEach(line => {
      const p = document.createElement('p');
      p.textContent = line;
      result.appendChild(p);
    });
    result.hidden = false;
  }

  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);

  async function hashFile(file) {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > MAX_BYTES || !window.crypto || !crypto.subtle) return show('error', t.err_read);
    show('pending', t.checking);
    try {
      const sha256 = await hashFile(file);
      const res = await fetch('/verifier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha256 }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || t.err_server);
      if (!body.found) return show('error', t.not_found_title, [t.not_found_text]);
      show('ok', t.found_title, [
        fill(t.found_doc, { title: body.titre }),
        fill(t.found_date, { date: body.completedAt }),
        ...body.signers.map(s => fill(t.found_signer, { name: s.name, date: s.signedAt })),
        ...(body.archive ? [t.found_archive] : []),
      ]);
    } catch (err) {
      show('error', err.message);
    }
  });
})();
