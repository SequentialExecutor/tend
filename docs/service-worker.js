const cacheName = 'tend-pwa-legal-pages-20261214';
const files = ["privacy.html","terms.html","Tend.html","_expo/static/js/web/AppEntry-6fd7f8569fa9cbfaff74db393bb11efe.js","icons/tend-192.png","icons/tend-512.png","index.html","manifest.webmanifest"];
const scope = self.registration.scope;
const appUrl = new URL('Tend.html', scope).href;
const assets = new Set(files.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(files.map(file => new Request(new URL(file, scope), { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('tend-pwa-') && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (event.request.mode === 'navigate' &&
      (url.href.split('?')[0] === appUrl || url.href.split('?')[0] === scope)) {
    event.respondWith(caches.open(cacheName).then(async cache =>
      (await cache.match(appUrl)) || fetch(event.request)));
  } else if (assets.has(url.href)) {
    event.respondWith(caches.open(cacheName).then(async cache =>
      (await cache.match(event.request)) || fetch(event.request)));
  }
});
