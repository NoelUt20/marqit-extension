// Keeps marqit working offline. The newest version always wins: every file
// is fetched fresh when there is a connection (bypassing the browser's own
// cache), and the stored copy is used only when offline.
const VERSION = "0.12.0";
const CACHE = `marqit-app-${VERSION}`;
// The readers' big files (language data, the new reader's models and engine)
// never change under the same name: kept across versions, stored copy first.
const MODELS = "marqit-models-1";

// With these two headers the browser lets the reader use several processor
// cores (GitHub Pages can't send them itself). The workers' own files need
// them too, so every answer gets them.
function isolated(res) {
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return new Response([101, 204, 205, 304].includes(res.status) ? null : res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== MODELS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  // The reader's language files are big and never change: stored copy first.
  const big = /\/lib\/tesseract\/|\/app\/lib\/ort\/|\/app\/models\//.test(req.url);
  e.respondWith(caches.open(big ? MODELS : CACHE).then(async (cache) => {
    if (big) {
      const hit = await cache.match(req);
      if (hit) return isolated(hit);
    }
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) cache.put(req, res.clone());
      return isolated(res);
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return isolated(hit);
      throw new Error("offline");
    }
  }));
});
