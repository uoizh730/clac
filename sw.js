// Ouvre l'app tout de suite depuis le cache. Une nouvelle version est téléchargée d'un bloc, pour la
// prochaine ouverture : jamais de mélange entre deux versions, ni de rechargement pendant qu'on filme.
const CACHE = 'snoop-19';
const FILES = ['./', 'style.css', 'vision.js', 'tracker.js', 'follow.js', 'steady.js', 'air.js', 'filters.js', 'armor.js', 'faces.js', 'editor.js', 'drawing.js', 'voices.js', 'voice-worker.js', 'voiceover.js', 'timeline.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

const LIBRARIES = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@',
  'https://cdn.jsdelivr.net/npm/mediabunny@',
  'https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder@',
  'https://storage.googleapis.com/mediapipe-models/',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(FILES.map(async (file) => {
      // L'adresse change à chaque version : on ne reçoit pas une copie périmée du serveur.
      const response = await fetch(`${file}?${CACHE}`, { cache: 'reload' });
      if (!response.ok) throw new Error(file);
      await cache.put(file, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const old = (await caches.keys()).filter((name) => /^(clac|snoop)/.test(name) && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
  await self.clients.claim();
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

  event.respondWith(caches.open(CACHE)
    .then((cache) => cache.match(request, { ignoreSearch: true }))
    .then((cached) => cached ?? fetch(request)));
});
