// Auto Aim Cam — service worker: menyimpan file app di HP supaya bisa dibuka tanpa internet.
// File app: ambil versi terbaru dari internet dulu, kalau offline pakai simpanan.
// File AI (besar): pakai simpanan dulu, unduh hanya kalau belum ada.
const APP_CACHE = 'aac-app-v1';
const AI_CACHE = 'aac-ai-v1';
const CORE = [
  './', './index.html', './css/app.css', './js/app.js', './js/vision.js', './js/detector.js', './js/editor.js',
  './manifest.webmanifest', './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png', './icons/favicon-64.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(CORE);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('aac-') && k !== APP_CACHE && k !== AI_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isAI = (url) => url.pathname.includes('/vendor/') || url.pathname.includes('/models/');

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isAI(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(AI_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(APP_CACHE);
    try {
      const res = await fetch(req);
      if (res.ok && res.status === 200) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const page = await cache.match('./index.html');
        if (page) return page;
      }
      throw err;
    }
  })());
});
