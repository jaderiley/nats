/* Nats Study service worker — offline shell cache.
   Bump VERSION whenever app files change so phones pick up the update. */
const VERSION = 'v9'; // v9: a subject tucked away can be brought back (Undo, or Settings)
// prev // v8: a wrong session can be removed (with Undo) and stays removed on every device, darker grey, year on old dates
// prev // v7: two devices or tabs no longer overwrite each other, honest timer after a dead battery, opens on a bad signal
// prev // v6: week strip drawn right on empty days; a slow cloud no longer wipes a name being typed
// prev // v5: an update clears only this app's own old offline copy
// prev // v4: device key lock; the database now checks it
// prev // v3: flush on boot (queued sessions were stranded), sync warning + backup export, last-7-days strip
const CACHE = `nats-study-${VERSION}`;
const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('nats-study-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase + fonts go straight to network
  // network-first so app updates land quickly; cache is the offline fallback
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
