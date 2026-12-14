/* ────────────────────────────────────────────────────────────────
   펌프·장비 통합 매뉴얼 — 오프라인 · 홈 화면 설치용 서비스 워커
   · 창고·현장처럼 신호가 약한 곳에서도 마지막으로 본 매뉴얼이 그대로 열립니다.
   · 전략은 Workbox(GoogleChrome/workbox, MIT)의 기본 방식을 그대로 옮겼습니다.
       문서(navigate)      : 네트워크 우선 → 8초 안에 안 되면 저장본
       같은 주소 정적 파일 : 저장본 먼저 → 뒤에서 조용히 새것으로 교체
       다른 주소(Firebase 공용 DB) : 손대지 않고 그대로 통과
   · 매뉴얼 본문은 빌드 산출물이라 건드리지 않습니다. 이 파일과 pmsync.js,
     manifest.webmanifest, 아이콘만 저장소에 따로 둡니다.
   ──────────────────────────────────────────────────────────────── */
'use strict';

/* 파일을 고칠 때 이 번호를 올리면 예전 저장본이 지워집니다. */
const VERSION   = 'pump-manual-2026-12-14-1';
const PRECACHE  = [
  './',
  './index.html',
  './pmsync.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png',
  './apple-touch-icon.png'
];
const NET_TIMEOUT = 8000;   /* 네트워크를 기다려 주는 시간(ms) */

/* 설치 — 핵심 파일을 미리 받아 둔다. 하나 실패해도 설치는 계속한다. */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all(PRECACHE.map(url =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
    ));
    await self.skipWaiting();
  })());
});

/* 활성화 — 예전 버전 저장본을 지우고 바로 화면을 맡는다. */
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/* 문서(주소를 직접 열거나 새로고침) — 네트워크 우선, 실패하면 저장본 */
async function networkFirst(request) {
  const cache = await caches.open(VERSION);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), NET_TIMEOUT);
    const res = await fetch(request, { signal: ctrl.signal });
    clearTimeout(timer);
    if (res && res.ok) {
      cache.put(new Request('./index.html'), res.clone()).catch(() => null);
    }
    return res;
  } catch (e) {
    const hit = (await cache.match('./index.html')) || (await cache.match('./'));
    if (hit) return hit;
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>오프라인</title><body style="font:16px system-ui;padding:24px;line-height:1.6">' +
      '<h1 style="font-size:1.2rem">아직 저장된 매뉴얼이 없습니다</h1>' +
      '<p>신호가 잡힐 때 한 번 열어 두면 그다음부터는 오프라인에서도 열립니다.</p></body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

/* 같은 주소의 정적 파일 — 저장본 먼저 주고, 뒤에서 새것으로 바꿔 둔다 */
async function cacheFirst(request) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(request, { ignoreSearch: true });
  const refresh = fetch(request).then(res => {
    if (res && res.ok) cache.put(request, res.clone()).catch(() => null);
    return res;
  }).catch(() => null);
  if (hit) return hit;
  const net = await refresh;
  return net || new Response('', { status: 504, statusText: 'offline' });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (e) { return; }
  /* 공용 DB(Firebase)·다른 사이트는 그대로 통과 */
  if (url.origin !== self.location.origin) return;
  /* 범위 밖 경로도 그대로 통과 */
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }
  event.respondWith(cacheFirst(request));
});
