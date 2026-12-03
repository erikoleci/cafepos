// Service worker i thjeshtë: e bën POS-in të instalueshëm si aplikacion.
// Nuk ruan të dhëna: porositë dhe pagesat shkojnë gjithmonë drejt e në server.
// Vetëm kur s'ka internet, në vend të faqes së bardhë të browser-it shfaqet një njoftim.
const CACHE = 'pos-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll([OFFLINE, '/img/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return; // API, skriptet, fotot: direkt nga rrjeti
  e.respondWith(fetch(e.request).catch(() => caches.match(OFFLINE)));
});
