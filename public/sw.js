// Only cache the static application. No OAuth responses, API traffic or room URLs.
const version = 'yongzhi-shell-108';
const shell = [
  '/index.html', '/style.css?v=103', '/app.mjs?v=106', '/offline.mjs?v=102', '/local-room.mjs?v=103', '/logo.png',
  '/config.mjs?v=100', '/line-config.mjs?v=100', '/line-login.mjs?v=100', '/player-input.mjs',
  '/queue.mjs', '/sessions.mjs?v=102', '/venues.mjs?v=101', '/auto-pairing.mjs', '/checkin-export.mjs?v=101', '/vendor/qrcode-generator-2.0.4.mjs',
  ...['app','auth','firestore'].map(name => 'https://www.gstatic.com/firebasejs/13.4.0/firebase-' + name + '.js'),
];
const assets = new Set(shell.map(path => new URL(path, self.location.origin).href));
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(version);
  await cache.addAll(shell.map(path => new Request(new URL(path, self.location.origin), {cache:'reload', credentials:'omit'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith('yongzhi-shell-') && key !== version) await caches.delete(key);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const page = request.mode === 'navigate' && url.origin === self.location.origin &&
    ['/', '/index.html'].includes(url.pathname) && !url.searchParams.has('lineLogin');
  if (!page && !assets.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const cached = await cache.match(page ? '/index.html' : request, {ignoreVary:true});
    if (!cached) return fetch(request);
    if (!page) return cached;
    try {
      const response = await fetch(request, {signal:AbortSignal.timeout(4500)});
      return response.ok ? response : cached;
    } catch { return cached; }
  })());
});
