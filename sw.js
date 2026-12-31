/* Nat's hub service worker — offline shell cache for the launcher page only.
   The lifts/ and study/ apps register their own workers with narrower scopes,
   which take precedence for their pages. Bump VERSION when the hub changes. */
const VERSION = 'v4'; // v4: darker grey text
// prev // v3: today's date and counts after a night in the background, opens on a bad signal
// prev // v2: an update clears only this app's own old offline copy
const CACHE = `nats-hub-${VERSION}`;
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('nats-hub-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // The phone's own copy also steps in when the web host answers with an error page, and
  // when a weak signal gives no answer in 2.5 s; the new version then waits for next time.
  const kept = () => caches.match(e.request, { ignoreSearch: true });
  const net = fetch(e.request).then(async (res) => {
    if (!res.ok) return (await kept()) || res;
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => kept().then((m) => m || caches.match('./index.html')));
  const slow = new Promise((use) => setTimeout(() => kept().then((m) => m && use(m)), 2500));
  e.waitUntil(net);
  e.respondWith(Promise.race([net, slow]));
});
