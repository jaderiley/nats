/* Nats Lifts service worker — offline shell cache.
   Bump VERSION whenever app files change so phones pick up the update. */
const VERSION = 'v16'; // v16: no workout lost or doubled, right day after midnight, opens on a bad signal, more than 1000 lifts
// prev // v15: a weight typed on one exercise survives logging or ticking another
// prev // v14: an update clears only this app's own old offline copy
// prev // v13: sync reads before it writes; edits from two phones or tabs merge, deletes stay deleted
// prev // v12: device key replaces the client-side PIN; the database now checks it
// prev // v11: sync can no longer fail silently — failed rows quarantined, plain-language warning, backup export
const CACHE = `nats-lifts-${VERSION}`;
const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('nats-lifts-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase + fonts go straight to network
  // network-first so app updates land quickly; cache is the offline fallback
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((m) => m || caches.match('./index.html')))
  );
});
