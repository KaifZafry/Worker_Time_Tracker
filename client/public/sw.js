const CACHE = 'wsn-shell-v2';

async function cacheShell(response) {
  const html = await response.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)].map((match) => match[1]);
  const cache = await caches.open(CACHE);
  await cache.addAll(assets);
  await cache.put('/', response.clone());
}
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const response = await fetch('/', { cache: 'no-store' });
    if (!response.ok) throw new Error('Unable to cache application shell');
    await cacheShell(response);
    await (await caches.open(CACHE)).addAll(['/manifest.webmanifest', '/wsn-icon.svg', '/wsn-icon-192.png', '/wsn-icon-512.png']);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(async (response) => {
      if (response.ok) await cacheShell(response).catch(() => {});
      return response;
    }).catch(async () => (await (await caches.open(CACHE)).match('/')) || Response.error()));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  } else if (url.pathname === '/manifest.webmanifest' || /^\/wsn-icon(?:-192|-512)?\.(?:svg|png)$/.test(url.pathname)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  }
});
