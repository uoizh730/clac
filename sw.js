// Ouvre l'app tout de suite depuis le cache, et récupère la nouvelle version pour la prochaine fois.
const CACHE = 'snoop-10';
const FILES = ['./', 'style.css', 'air.js', 'filters.js', 'faces.js', 'editor.js', 'drawing.js', 'voices.js', 'voice-worker.js', 'timeline.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

const LIBRARIES = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@',
  'https://cdn.jsdelivr.net/npm/mediabunny@',
  'https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder@',
  'https://storage.googleapis.com/mediapipe-models/',
];

self.addEventListener('install', (event) => {
  const requests = FILES.map((file) => new Request(file, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  // Remplace tout de suite une ancienne version encore ouverte.
  const old = (await caches.keys()).filter((name) => /^(clac|snoop)/.test(name) && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
  await self.clients.claim();
  if (!old.length) return;
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    client.navigate(client.url).catch(() => {});
  }
})()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Outils visages et montage : version figée, gardée sur le téléphone après le premier chargement.
  if (LIBRARIES.some((url) => request.url.startsWith(url))) {
    event.respondWith(caches.open('libraries').then(async (cache) => {
      const cached = await cache.match(request.url);
      if (cached) return cached;
      const response = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
      if (response.ok) await cache.put(request.url, response.clone());
      return response;
    }));
    return;
  }
  if (!request.url.startsWith(self.registration.scope)) return;

  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(request, { ignoreSearch: true });
    const fresh = fetch(request, { cache: 'no-cache' }).then((response) => {
      if (response.ok) return cache.put(request, response.clone()).then(() => response);
      return response;
    });
    if (!cached) return fresh;
    event.waitUntil(fresh.catch(() => {}));
    return cached;
  }));
});
