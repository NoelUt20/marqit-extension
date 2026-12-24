// The new reader, away from the screen: reading a page takes seconds, and
// done on the page itself it froze the camera and every button meanwhile.
import { readCanvasNew, readPhotoNew } from "./paddle.js";

self.onmessage = async (e) => {
  const { id, bitmap, blob, google } = e.data;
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
