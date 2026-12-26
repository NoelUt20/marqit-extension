// The new reader, away from the screen: reading a page takes seconds, and
// done on the page itself it froze the camera and every button meanwhile.
import { readCanvasNew, readPhotoNew, loadReader } from "./paddle.js";

self.onmessage = async (e) => {
  const { id, bitmap, blob, google, warm } = e.data;
  // Get the reader ready before the first page. threads: it could not start on
  // several cores, so app.js starts a new worker that uses one.
  if (warm) {
    try { await loadReader(); self.postMessage({ warm: true }); } catch (err) { self.postMessage({ warm: true, threads: !!(err && err.threads) }); }
    return;
  }
  const onProgress = (p) => self.postMessage({ id, progress: p });
  try {
    let r;
    if (bitmap) {
      const cv = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = cv.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      r = await readCanvasNew(ctx, cv.width, cv.height, { onProgress, google });
    } else r = await readPhotoNew(blob, { onProgress, google });
    self.postMessage({ id, result: r });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
