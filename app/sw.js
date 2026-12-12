// Keeps marqit working offline and quick to open: the app and the reader's
// files are kept on the phone after the first visit, and refreshed in the
// background when there is a newer version.
const CACHE = "marqit-app-v2";
const CORE = [
  "./", "index.html", "app.css", "app.js", "camera.js", "notes.js", "manifest.webmanifest", "icons/icon-180.png",
  "../extension/src/photo.js", "../extension/src/bands.js", "../extension/src/style.js",
  "../extension/src/format.js", "../extension/src/citation.js",
  "../extension/lib/tesseract/tesseract.esm.min.js", "../extension/lib/tesseract/worker.min.js",
  "../extension/lib/tesseract/tesseract-core-simd-lstm.wasm.js", "../extension/fonts/inter.woff2",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Answer from the phone at once, and fetch a fresh copy for next time.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(req, { ignoreSearch: true });
    const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || fresh;
  }));
});
