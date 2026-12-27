// Hält alle Dateien der App bereit, damit sie ohne Internet startet. FILES und VERSION setzt der Build ein.
const FILES = __FILES__;
const CACHE = 'ai-piano-__VERSION__';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ai-piano-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Die Seite selbst zuerst aus dem Netz (neue Version), alles andere trägt eine Prüfsumme im Namen.
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('./')));
  else e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request)));
});
