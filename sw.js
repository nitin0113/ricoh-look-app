/* Keeps a copy of the whole app on the device, so it opens without a connection.
   tools/build-site.sh replaces "dev" with the commit being published. A new value makes browsers fetch
   every file again in the background, and app.js then switches to it. */
const VERSION = '18686c7', CACHE = 'ricoh-look-' + VERSION;
const FILES = [
  'index.html', 'style.css', 'manifest.webmanifest',
  'js/looks.js', 'js/masks.js', 'js/find.js', 'js/engine.js', 'js/exif.js', 'js/raw.js', 'js/sample.js', 'js/app.js',
  'assets/icon.svg', 'assets/logo-180.png', 'assets/logo-192.png', 'assets/logo-512.png', 'assets/logo-maskable-512.png',
  'assets/fonts/inter.woff2', 'assets/fonts/barlow-600.woff2',
];
/* Large files that hardly ever change are kept from one version to the next. Change the number when they do. */
const KEEP = 'ricoh-look-keep-1', BIG = ['js/subject-model.js', 'js/sky-model.js', 'js/raw-decoder.js'];
const keep = async () => { const c = await caches.open(KEEP); for (const f of BIG) if (!await c.match(f)) await c.add(f); };
self.addEventListener('install', ev => {
  self.skipWaiting();                                     // safe: an open page has already loaded all its scripts
  if (VERSION !== 'dev') ev.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(`${f}?v=${VERSION}`, { cache: 'reload' })))).then(() => keep().catch(() => {})));   // if these fail, they are stored on first use instead
});
self.addEventListener('activate', ev => ev.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ricoh-look-') && k !== CACHE && k !== KEEP) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', ev => {
  const { request: r } = ev;
  if (VERSION === 'dev' || r.method !== 'GET' || !r.url.startsWith(self.registration.scope)) return;
  ev.respondWith((async () => {
    const c = await caches.open(CACHE), any = { ignoreSearch: true };
    const hit = await c.match(r.mode === 'navigate' ? 'index.html' : r, any); if (hit) return hit;
    if (BIG.some(f => r.url.split('?')[0].endsWith(f))) { await keep().catch(() => {}); const big = await (await caches.open(KEEP)).match(r, any); if (big) return big; }
    return fetch(r);
  })());
});
