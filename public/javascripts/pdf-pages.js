/* Module visionneuse PDF partagé, basé sur pdf.js.
   Usage : const viewer = await gfPdfPages(container, { url } ou { data: ArrayBuffer });
   Retour : { numPages, pages: [{ number, el, overlay }], destroy() }
   Chaque page est un bloc à largeur fluide. `overlay` la recouvre exactement :
   y placer des éléments en pourcentages les garde alignés à toute taille d'écran.
   Le rendu est paresseux pour qu'un long document reste fluide sur téléphone. */
(function () {
  'use strict';

  const ASSETS = '/pdfjs';
  const scriptSrc = document.currentScript && document.currentScript.src;
  const version = scriptSrc ? new URL(scriptSrc).searchParams.get('v') : '';
  const suffix = version ? '?v=' + encodeURIComponent(version) : '';
  const MAX_PIXEL_RATIO = 2;
  let libPromise = null;

  function loadLib() {
    if (!libPromise) {
      libPromise = import(ASSETS + '/legacy/build/pdf.min.mjs' + suffix).then(lib => {
        lib.GlobalWorkerOptions.workerSrc = ASSETS + '/legacy/build/pdf.worker.min.mjs' + suffix;
        return lib;
      });
    }
    return libPromise;
  }

  async function renderPage(page, canvas, cssWidth) {
    const base = page.getViewport({ scale: 1 });
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    const viewport = page.getViewport({ scale: (cssWidth * ratio) / base.width });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
  }

  window.gfPdfPages = async function (container, source) {
    const lib = await loadLib();
    const task = lib.getDocument({
      ...(source.data ? { data: new Uint8Array(source.data.slice(0)) } : { url: source.url }),
      isEvalSupported: false,
      cMapUrl: ASSETS + '/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: ASSETS + '/standard_fonts/',
      wasmUrl: ASSETS + '/wasm/',
      iccUrl: ASSETS + '/iccs/',
    });
    const pdf = await task.promise;
    container.textContent = '';

    const pages = [];
    const rendered = new WeakSet();
    const pending = new Map();

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting || rendered.has(entry.target)) continue;
        rendered.add(entry.target);
        observer.unobserve(entry.target);
        const { page, canvas } = pending.get(entry.target);
        renderPage(page, canvas, entry.target.clientWidth).catch(err => {
          console.error('Rendu PDF :', err);
        });
      }
    }, { rootMargin: '800px 0px' });

    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      const el = document.createElement('div');
      el.className = 'gf-pdf-page';
      el.style.aspectRatio = width + ' / ' + height;
      const canvas = document.createElement('canvas');
      const overlay = document.createElement('div');
      overlay.className = 'gf-pdf-overlay';
      el.append(canvas, overlay);
      container.appendChild(el);
      pending.set(el, { page, canvas });
      observer.observe(el);
      pages.push({ number, el, overlay, width, height });
    }

    return {
      numPages: pdf.numPages,
      pages,
      destroy() {
        observer.disconnect();
        task.destroy();
        container.textContent = '';
      },
    };
  };
})();
