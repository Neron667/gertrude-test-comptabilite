/* Service worker du scanner : garde la page et ses assets pour qu'elle s'ouvre sans réseau.
   Réseau d'abord : hors coupure, l'appareil voit toujours la dernière version. Les appels
   d'API ne sont jamais mis en cache ; la liste hors ligne est gérée par la page elle-même. */
const CACHE = 'gf-scanner-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

const isAsset = url => /^\/(stylesheets|javascripts|html5-qrcode|fonts|images)\//.test(url.pathname);

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  const isPage = request.mode === 'navigate' && url.pathname === '/check';
  if (!isPage && !isAsset(url)) return;

  event.respondWith(
    fetch(request)
      .then(response => {
        // Une page de connexion (redirection) ne doit pas remplacer le scanner en cache
        if (response.ok && !response.redirected) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: isPage }))
  );
});
