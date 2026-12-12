// Keeps marqit working offline. The newest version always wins: every file
// is fetched fresh when there is a connection (bypassing the browser's own
// cache), and the stored copy is used only when offline.
const VERSION = "0.7";
const CACHE = `marqit-app-${VERSION}`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  // The reader's language files are big and never change: stored copy first.
  const big = /\/lib\/tesseract\//.test(req.url);
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    if (big) {
      const hit = await cache.match(req);
      if (hit) return hit;
    }
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw new Error("offline");
    }
  }));
});
