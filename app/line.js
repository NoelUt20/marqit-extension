// Line mode: the phone works like the pen. A bar across the middle of the
// camera; line it up with a line of print and it reads just that line. If
// part of the line is highlighted, only that part is kept.

import { getWorker, colourOf, flatten, paperSat } from "../extension/src/photo.js";

const LINE_H = 72; // the line is scaled so its letters are about this tall in pixels

// The bar's place in the video frame, from where it sits on the screen
// (the video fills the screen, cropped: object-fit cover).
export function barInFrame(video, bar, zoom = 1) {
  const vr = video.getBoundingClientRect(), br = bar.getBoundingClientRect();
  const fw = video.videoWidth, fh = video.videoHeight;
  const s = Math.max(vr.width / fw, vr.height / fh) * zoom;
  const ox = (vr.width - fw * s) / 2, oy = (vr.height - fh * s) / 2;
  const x0 = (br.left - vr.left - ox) / s, x1 = (br.right - vr.left - ox) / s;
  const y0 = (br.top - vr.top - oy) / s, y1 = (br.bottom - vr.top - oy) / s;
  return {
    x: Math.max(0, x0), y: Math.max(0, y0),
    w: Math.min(fw, x1) - Math.max(0, x0), h: Math.min(fh, y1) - Math.max(0, y0),
  };
}

// Read the line in region r of the video. Returns { text, conf, colour }.
export async function readLine(video, r, lang = "swe+eng") {
  // Full resolution crop of the bar.
  const c = document.createElement("canvas");
  c.width = Math.round(r.w); c.height = Math.round(r.h);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  const full = flatten(ctx.getImageData(0, 0, c.width, c.height), c.width, c.height);

  // More than one line in the bar: keep the one nearest its middle. Rows
  // with the most ink are the middles of lines of print.
  const FW = c.width, FH = c.height, fd = full.data;
  const prof = new Float32Array(FH);
  for (let y = 0; y < FH; y++) {
    let n = 0;
    for (let x = 0; x < FW; x += 2) { const i = (y * FW + x) * 4; if (Math.max(fd[i], fd[i + 1], fd[i + 2]) < 140) n++; }
    prof[y] = n;
  }
  const sm = new Float32Array(FH);
  const k = Math.max(1, Math.round(FH / 30));
  for (let y = 0; y < FH; y++) { let a = 0, n = 0; for (let j = Math.max(0, y - k); j <= Math.min(FH - 1, y + k); j++) { a += prof[j]; n++; } sm[y] = a / n; }
  let top = 0, bottom = FH - 1;
  const peak = Math.max(...sm);
  if (peak > 0) {
    // the peak nearest the middle
    let best = -1, bd = Infinity;
    for (let y = 1; y < FH - 1; y++) {
      if (sm[y] >= sm[y - 1] && sm[y] >= sm[y + 1] && sm[y] > peak * 0.35 && Math.abs(y - FH / 2) < bd) { bd = Math.abs(y - FH / 2); best = y; }
    }
    if (best >= 0) {
      // out to the gaps between lines: where the ink is thinnest, or nearly gone
      const low = sm[best] * 0.12;
      top = best; while (top > 0 && sm[top] > low && !(sm[top] < sm[best] * 0.6 && sm[top] <= sm[top - 1])) top--;
      bottom = best; while (bottom < FH - 1 && sm[bottom] > low && !(sm[bottom] < sm[best] * 0.6 && sm[bottom] <= sm[bottom + 1])) bottom++;
      const pad = Math.round((bottom - top) * 0.15);
      top = Math.max(0, top - pad); bottom = Math.min(FH - 1, bottom + pad);
    }
  }
  const H = bottom - top + 1, W = FW;
  const even = new ImageData(W, H);
  even.data.set(fd.subarray(top * FW * 4, (bottom + 1) * FW * 4));
  const minSat = paperSat(even, W, H);
  ctx.putImageData(even, 0, 0);

  // Highlighted columns: if a good share of the line is highlighter, keep
  // only that stretch (with a little margin).
  const d = even.data;
  const cols = new Uint16Array(W);
  const counts = {};
  for (let x = 0; x < W; x += 1) {
    for (let y = 0; y < H; y += 2) {
      const i = (y * W + x) * 4;
      const col = colourOf(d[i], d[i + 1], d[i + 2], Math.max(0.2, minSat));
      if (col) { cols[x]++; counts[col] = (counts[col] || 0) + 1; }
    }
  }
  const need = (H / 2) * 0.3;
  let a = -1, b = -1;
  for (let x = 0; x < W; x++) if (cols[x] > need) { if (a < 0) a = x; b = x; }
  let colour = null;
  if (a >= 0 && b - a > H * 0.8) {
    colour = Object.entries(counts).sort((p, q) => q[1] - p[1])[0][0];
    const m = Math.round(H * 0.3);
    a = Math.max(0, a - m); b = Math.min(W - 1, b + m);
  } else { a = 0; b = W - 1; }

  // Grey from the brightest channel (highlighter turns as light as paper),
  // evened out, scaled to a comfortable letter size.
  const scale = Math.min(3, Math.max(0.5, (LINE_H * 2.2) / H));
  const out = document.createElement("canvas");
  out.width = Math.round((b - a + 1) * scale); out.height = Math.round(H * scale);
  const tmp = new ImageData(W, H);
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.min(255, Math.max(d[i], d[i + 1], d[i + 2]));
    tmp.data[i] = tmp.data[i + 1] = tmp.data[i + 2] = g; tmp.data[i + 3] = 255;
  }
  ctx.putImageData(tmp, 0, 0);
  out.getContext("2d").drawImage(c, a, 0, b - a + 1, H, 0, 0, out.width, out.height);
  const blob = await new Promise((res) => out.toBlob(res, "image/png"));
  if (globalThis.MQDEBUG) globalThis.MQLINE = out.toDataURL();

  const worker = await getWorker(lang);
  await worker.setParameters({ tessedit_pageseg_mode: "7" });
  try {
    const { data } = await worker.recognize(blob);
    const text = (data.text || "")
      .replace(/\s+/g, " ")
      .replace(/[|]/g, "")
      .replace(/\$/g, "§")
      .replace(/^[^\p{L}\p{N}(§]+/u, "")
      .replace(/\s+([,.;:!?)\]»”’])/g, "$1")
      .trim();
    return { text, conf: data.confidence, colour };
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: "3" });
  }
}

// One line onto the row so far: "konsti-" + "tutionella" becomes one word.
export function appendLine(row, line) {
  if (!row) return line;
  if (/[\p{L}]-$/u.test(row) && /^\p{Ll}/u.test(line)) return row.slice(0, -1) + line;
  return `${row} ${line}`;
}
