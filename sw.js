/* Service worker: guarda la app para que funcione sin internet.
   Todos los archivos de una versión se guardan juntos y se sirven juntos: nunca se mezcla
   la página de una versión con el código de otra. Al publicar, el flujo de GitHub cambia
   CACHE solo; la app nueva se instala por detrás y la página se recarga con ella. */
const CACHE = 'inventario-v3.8.0';
const FILES = ['index.html', 'styles.css', 'app.js', 'barcode.js', 'scanner.js', 'vendor/zxing.min.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'firebase-config.js', 'vendor/firebase-app.js', 'vendor/firebase-auth.js', 'vendor/firebase-firestore.js'];
const SCOPE = new URL(self.registration.scope);
const key = path => new URL(path, SCOPE).href;
const APP = new Set(FILES.map(key));

self.addEventListener('install', e => {
  // cache: 'reload' para no tomar copias viejas de la caché del navegador
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f =>
    fetch(new Request(key(f), { cache: 'reload' })).then(res => { if (!res.ok) throw new Error(f + ' ' + res.status); return c.put(key(f), res); })
  ))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Fuentes de Google: guardar al usarlas para tenerlas sin internet
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => { c.put(req, res.clone()); return res; }))).catch(() => caches.match(req)));
    return;
  }
  if (url.origin !== location.origin || url.pathname.startsWith('/__/')) return;
  // La página: siempre la de esta versión
  if (req.mode === 'navigate') {
    e.respondWith(caches.open(CACHE).then(c => c.match(key('index.html'))).then(hit => hit || fetch(req)));
    return;
  }
  // Archivos de la app: los de esta versión (todos juntos)
  url.search = '';
  if (APP.has(url.href)) {
    e.respondWith(caches.open(CACHE).then(c => c.match(url.href)).then(hit => hit || fetch(req)));
    return;
  }
  // Lo demás: primero la red, si no hay internet, la copia guardada
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req)));
});
