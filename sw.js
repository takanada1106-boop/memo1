// オフラインで動かすための Service Worker
// 仕組み：一度読み込んだファイルを端末に保存し、次からはそれを使う。
// ネットにつながっている時は裏で新しい版を取りに行き、次回起動時に反映する。
// 写真やデータはここを通らない（IndexedDB に直接保存）し、どこにも送らない。

const VERSION = '2.0.1';
const CACHE = `memo-app-${VERSION}`;
// 画面は './' で保存する（Cloudflare などは /index.html を / へ転送するため）
const ASSETS = [
  './',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/ui.js',
  './js/db.js',
  './js/store.js',
  './js/gacha.js',
  './js/images.js',
  './js/zip.js',
  './js/backup.js',
  './js/viewer.js',
  './js/add.js',
  './js/manage.js',
  './js/settings.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

// 転送（リダイレクト）を経た応答は、画面の表示に使うとエラーになるので作り直す
async function clean(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(ASSETS.map(async (u) => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!res.ok) throw new Error(`${u}: ${res.status}`);
      await cache.put(u, await clean(res));
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('memo-app-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const isPage = req.mode === 'navigate';
    const key = isPage ? self.registration.scope : url.href;
    const cached = await cache.match(key, { ignoreSearch: true });

    const network = fetch(new Request(isPage ? key : url.href, { cache: 'no-cache', credentials: 'same-origin' }))
      .then(async (res) => {
        if (!res || !res.ok || res.type !== 'basic') return res;
        const fresh = await clean(res);
        await cache.put(key, fresh.clone());
        return fresh;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(network); // 裏で更新
      return cached;
    }
    const res = await network;
    if (res) return res;
    return new Response('オフラインです', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
