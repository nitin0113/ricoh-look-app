/* Keeps a copy of the whole app on the device, so it opens without a connection.
   tools/build-site.sh replaces "dev" with the commit being published. A new value makes browsers fetch
   every file again in the background, and app.js then switches to it. */
const VERSION = '1e8b21f', CACHE = 'ricoh-look-' + VERSION;
const FILES = [
  'index.html', 'style.css', 'manifest.webmanifest',
  'js/looks.js', 'js/engine.js', 'js/exif.js', 'js/sample.js', 'js/app.js',
  'assets/icon.svg', 'assets/logo-180.png', 'assets/logo-192.png', 'assets/logo-512.png', 'assets/logo-maskable-512.png',
  'assets/fonts/inter.woff2', 'assets/fonts/barlow-600.woff2',
];
self.addEventListener('install', ev => {
  self.skipWaiting();                                     // safe: an open page has already loaded all its scripts
  if (VERSION !== 'dev') ev.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(`${f}?v=${VERSION}`, { cache: 'reload' })))));
});
self.addEventListener('activate', ev => ev.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ricoh-look-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', ev => {
  const { request: r } = ev;
  if (VERSION === 'dev' || r.method !== 'GET' || !r.url.startsWith(self.registration.scope)) return;
  ev.respondWith((async () => {
    const c = await caches.open(CACHE);
    return await c.match(r.mode === 'navigate' ? 'index.html' : r, { ignoreSearch: true }) || fetch(r);
  })());
});
