// Service Worker: 一度開いたら電波が無くても遊べるようにファイルを手元に置く。
// 更新のたびに VERSION を上げると古いキャッシュが捨てられる。
const VERSION = 'ten-v37';
const FILES = [
  './', './index.html', './manifest.json',
  './css/style.css',
  './js/main.js', './js/game.js', './js/rules.js', './js/scoring.js', './js/solver.js', './js/render.js', './js/fx.js', './js/audio.js', './js/music.js', './js/melodies.js', './js/vs.js', './js/review.js', './js/quest.js', './js/slot.js', './js/slotview.js', './js/config.js', './js/gambit.js', './js/daily.js',
  './levels/stages.json',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 同一オリジンの GET のみネットワーク優先・失敗時キャッシュ(外部 CDN や Fonts は横取りしない)
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const sameOrigin = new URL(e.request.url).origin === self.location.origin;
  if (!sameOrigin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((m) => m || (e.request.mode === 'navigate' ? caches.match('./index.html') : undefined)))
  );
});
