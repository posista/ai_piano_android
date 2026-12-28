// Hält alle Dateien der App bereit, damit sie ohne Internet startet. FILES und VERSION setzt der Build ein.
const FILES = ["./","assets/index-B6cdl8mv.js","assets/musicxml-Cm9CFgOP.js","assets/vexflow-bravura-CBIz3hIY.js","assets/index-CSQgRZ7j.css","assets/transcribe.worker-BBmdpHJF.js","assets/group1-shard1of1-CnbItfYs.bin","icon-180.png","icon-192.png","icon-512.png","icon.svg","manifest.webmanifest","ode_an_die_freude.mid"];
// Manche Server antworten mit „Vary: Origin“. Ohne diese Angabe gälten gespeicherte Dateien dann als unbekannt.
const LOOSE = { ignoreVary: true };
const CACHE = 'ai-piano-7375daa1d6';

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
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('./', LOOSE)));
  else e.respondWith(caches.match(e.request, LOOSE).then((hit) => hit ?? fetch(e.request)));
});
