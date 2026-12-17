/* 仅缓存同源公开静态资源；不拦截 AI 请求或用户数据。 */
const CACHE = "content-workbench-871e350c827a7b0e";
const PREFIX = "content-workbench:" + self.registration.scope + ":";
const SCOPED_CACHE = PREFIX + CACHE;
const ASSETS = ["./", "./app.dfb395049c2e.js", "./article-renderer.79fbd0b1d9fb.js", "./bg_amber.9adeb827f9a6.jpg", "./bg_blue.a188ec175610.jpg", "./bg_green.1370496690f1.jpg", "./bg_pink.2ace6787fee3.jpg", "./bg_purple.fb99f372ed9a.jpg", "./cloud.51ba93864065.js", "./connect.html", "./icon-192.png", "./icon-512.png", "./icon.svg", "./index.html", "./local-api.5a102998a747.js", "./manifest.webmanifest", "./runtime-config.b4405fa456f9.js", "./storage.91f135a628ce.js", "./style.58cdfaadc0b5.css", "./sync.1d82faae4a18.js", "./vendor/README.md", "./vendor/fflate-LICENSE", "./vendor/fflate.c3b34f2e9f5e.js", "./vendor/jsQR-LICENSE", "./vendor/jsQR.min.a07c909282f1.js", "./vendor/markdown-it-LICENSE", "./vendor/markdown-it.min.38c70a1e7ca9.js"];
const urls = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));
self.addEventListener("install", event => {
  event.waitUntil(caches.open(SCOPED_CACHE).then(cache => cache.addAll(ASSETS)));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // 缓存以 scope 区分，防止同一域名下其他工作台目录相互清除。
    await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== SCOPED_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("message", event => { if (event.data === "ACTIVATE_UPDATE") self.skipWaiting(); });
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  if (event.request.mode === "navigate" && [self.registration.scope, new URL("index.html", self.registration.scope).href].includes(url.origin + url.pathname)) {
    event.respondWith((async () => {
      // HTML 与脚本使用同一次完整安装的缓存，避免弱网等待和新旧版本混用。
      const cached = await (await caches.open(SCOPED_CACHE)).match(new URL("index.html", self.registration.scope));
      return cached || fetch(event.request);
    })());
  } else if (urls.has(url.href)) {
    event.respondWith(caches.open(SCOPED_CACHE).then(async cache => (await cache.match(event.request)) || fetch(event.request)));
  }
});
