// Reads one pen stroke: several small, overlapping pictures of one highlighted
// line, taken close up and at an angle by the camera behind the nib.
//
//   1. In each picture, find the highlighter band: its top and bottom edge are
//      fitted as two straight lines (the band is a long strip of colour).
//   2. Straighten the band: tilt, rotation and the keystone of an angled
//      camera are undone, so the band becomes a level strip of fixed height.
//   3. Join the strips: each one is slid along the previous one to where the
//      letters match best, and the two are joined there. Where the nib's
//      shadow covers part of a picture, the other picture is used.
//   4. Even out the light, then read the joined strip as one line of text.
//
// Everything runs on this computer.

import { colourOf } from "./photo.js";
import { getWorker } from "./photo.js";

const BAND = 56;                 // straightened band height in pixels
const PAD = Math.round(BAND * 0.28);
const OUT_H = BAND + 2 * PAD;
const MIN_MATCH = 0.25;          // below this, two pictures don't overlap: a new stroke starts

async function load(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const scale = Math.min(1, 900 / bmp.width);
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { img: ctx.getImageData(0, 0, w, h), w, h };
}

// Least-squares line y = a + b*x, refitted twice without the worst points.
function fitLine(pts) {
  let use = pts;
  let a = 0, b = 0;
  for (let round = 0; round < 3; round++) {
    const n = use.length;
    if (n < 6) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of use) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const d = n * sxx - sx * sx;
    b = d ? (n * sxy - sx * sy) / d : 0;
    a = (sy - b * sx) / n;
    const res = use.map(([x, y]) => Math.abs(y - (a + b * x)));
    const sorted = [...res].sort((p, q) => p - q);
    const mad = sorted[Math.floor(sorted.length / 2)] || 1;
    use = use.filter((_, i) => res[i] <= Math.max(2, 2.5 * mad));
  }
  return { a, b, n: use.length };
}

// The highlighter band in one picture: { top, bottom, colour } as lines, or null.
// The pen's nib sits in the middle of the picture, so the band is the one of
// that colour nearest the middle; other highlights above or below are ignored.
function findBand({ img, w, h }) {
  const d = img.data;
  const mid = h / 2;
  // Pass 1: which colour is nearest the middle row, by vote over columns.
  const cols = [];
  const vote = {};
  for (let x = 0; x < w; x += 2) {
    const ys = {};
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      const c = colourOf(d[i], d[i + 1], d[i + 2], 0.14);
      if (c) (ys[c] ||= []).push(y);
    }
    cols.push({ x, ys });
    let best = null, bd = Infinity;
    for (const [c, list] of Object.entries(ys)) {
      if (list.length < 3) continue;
      for (const y of list) { const dd = Math.abs(y - mid); if (dd < bd) { bd = dd; best = c; } }
    }
    if (best && bd < h * 0.3) vote[best] = (vote[best] || 0) + 1;
  }
  const colour = Object.entries(vote).sort((p, q) => q[1] - p[1])[0]?.[0];
  if (!colour) return null;
  const amounts = cols.map((c) => (c.ys[colour] || []).length).filter((n) => n > 3).sort((p, q) => p - q);
  if (amounts.length < cols.length * 0.2) return null;
  const est = amounts[Math.floor(amounts.length * 0.75)];
  // Letters punch dark holes in the colour; bare paper between two lines does
  // not. So a band continues over ink and over a few paper pixels (blurred
  // edges), but stops at a real strip of paper.
  const paperGap = Math.max(2, Math.round(est * 0.08));
  const tops = [], bottoms = [];
  const isCol = new Uint8Array(h);
  for (const { x, ys: all } of cols) {
    const ys = all[colour];
    if (!ys || ys.length < 3) continue;
    isCol.fill(0);
    for (const y of ys) isCol[y] = 1;
    const bright = [];
    for (let y = 0; y < h; y += 2) { const i = (y * w + x) * 4; bright.push(Math.max(d[i], d[i + 1], d[i + 2])); }
    bright.sort((p, q) => p - q);
    const paperV = bright[Math.floor(bright.length * 0.95)] * 0.72;
    const segs = [];
    let seg = null, paperRun = 0;
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      const v = Math.max(d[i], d[i + 1], d[i + 2]);
      const other = !isCol[y] && colourOf(d[i], d[i + 1], d[i + 2], 0.14);
      const paper = !isCol[y] && (other || v >= paperV);
      if (!paper) {
        if (!seg) seg = { t: -1, b: -1, n: 0 };
        if (isCol[y]) { if (seg.t < 0) seg.t = y; seg.b = y; seg.n++; }
        paperRun = 0;
      } else if (seg) {
        paperRun++;
        if (other || paperRun > paperGap) { if (seg.n >= 3) segs.push(seg); seg = null; paperRun = 0; }
      }
    }
    if (seg && seg.n >= 3) segs.push(seg);
    if (!segs.length) continue;
    const dist = (A) => (A.t <= mid && A.b >= mid ? 0 : Math.min(Math.abs(A.t - mid), Math.abs(A.b - mid)));
    segs.sort((A, B) => dist(A) - dist(B));
    const { t, b } = segs[0];
    if (b - t < est * 0.5) continue;
    tops.push([x, t]); bottoms.push([x, b]);
  }
  const top = fitLine(tops), bottom = fitLine(bottoms);
  if (!top || !bottom) return null;
  const xs = tops.map((p) => p[0]);
  return { top, bottom, colour, x0: Math.min(...xs), x1: Math.max(...xs) };
}

const sample = (d, w, h, x, y) => {
  // bilinear sample of brightness (brightest channel, so highlighter = paper)
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 255;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const v = (xx, yy) => { const i = (yy * w + xx) * 4; return Math.max(d[i], d[i + 1], d[i + 2]); };
  return (v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx) * (1 - fy) + (v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx) * fy;
};

// Straighten the band into a level strip OUT_H high. Returns { px: Float32Array, w }.
function straighten(frame, band) {
  const { img, w, h } = frame, d = img.data;
  const yt = (x) => band.top.a + band.top.b * x;
  const yb = (x) => band.bottom.a + band.bottom.b * x;
  const slope = (band.top.b + band.bottom.b) / 2;
  // Walk along the band; each source step becomes BAND / bandHeight output steps.
  const xs = [];
  for (let x = band.x0; x <= band.x1; ) {
    xs.push(x);
    const hb = Math.max(8, yb(x) - yt(x));
    x += hb / BAND; // one output column
  }
  const ow = xs.length;
  const px = new Float32Array(ow * OUT_H);
  const hl = new Float32Array(ow);
  for (let u = 0; u < ow; u++) {
    const x = xs[u];
    const top = yt(x), hb = yb(x) - top;
    for (let v = 0; v < OUT_H; v++) {
      const t = (v - PAD) / BAND;
      const sy = top + t * hb;
      const sx = x - slope * (sy - (top + hb / 2)); // across the band, not straight down
      px[v * ow + u] = sample(d, w, h, sx, sy);
      if (v >= PAD && v < PAD + BAND && (v & 1) === 0) {
        const xi = Math.round(sx), yi = Math.round(sy);
        if (xi >= 0 && yi >= 0 && xi < w && yi < h) {
          const i = (yi * w + xi) * 4;
          if (colourOf(d[i], d[i + 1], d[i + 2], 0.1) === band.colour) hl[u] += 2 / BAND;
        }
      }
    }
  }
  // Even out the light: each column scaled so its paper is white.
  for (let u = 0; u < ow; u++) {
    const col = [];
    for (let v = 0; v < OUT_H; v++) col.push(px[v * ow + u]);
    col.sort((p, q) => p - q);
    const paper = Math.max(60, col[Math.floor(OUT_H * 0.85)]);
    for (let v = 0; v < OUT_H; v++) px[v * ow + u] = Math.min(255, (px[v * ow + u] / paper) * 255);
  }
  return { px, w: ow, hl, mask: shadowMask(px, ow), xs, sc: 1 };
}

// The nib's shadow: a big solid dark blob. Letters are thin, so the average
// brightness around a letter pixel stays high; inside the shadow it doesn't.
function shadowMask(px, w) {
  const H = OUT_H, k = Math.round(BAND * 0.16);
  const ii = new Float64Array((w + 1) * (H + 1));
  for (let v = 0; v < H; v++) {
    let row = 0;
    for (let u = 0; u < w; u++) { row += px[v * w + u]; ii[(v + 1) * (w + 1) + u + 1] = ii[v * (w + 1) + u + 1] + row; }
  }
  const mask = new Uint8Array(w * H);
  for (let v = 0; v < H; v++) {
    const v0 = Math.max(0, v - k), v1 = Math.min(H, v + k + 1);
    for (let u = 0; u < w; u++) {
      const u0 = Math.max(0, u - k), u1 = Math.min(w, u + k + 1);
      const sum = ii[v1 * (w + 1) + u1] - ii[v0 * (w + 1) + u1] - ii[v1 * (w + 1) + u0] + ii[v0 * (w + 1) + u0];
      if (sum / ((v1 - v0) * (u1 - u0)) < 95) mask[v * w + u] = 1;
    }
  }
  // grow it a little so its soft edge goes too
  const out = mask.slice();
  const g = Math.round(k * 0.7);
  for (let v = 0; v < H; v++) for (let u = 0; u < w; u++) {
    if (!mask[v * w + u]) continue;
    for (let dv = -g; dv <= g; dv++) for (let du = -g; du <= g; du += g || 1) {
      const vv = v + dv, uu = u + du;
      if (vv >= 0 && vv < H && uu >= 0 && uu < w) out[vv * w + uu] = 1;
    }
  }
  return out;
}

// How well strip B fits onto strip A shifted by dx, dy (normalised correlation).
function match(A, B, dx, dy, step = 2) {
  const x0 = Math.max(0, dx), x1 = Math.min(A.w, dx + B.w);
  if (x1 - x0 < 24) return -1;
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let v = PAD / 2; v < OUT_H - PAD / 2; v += step) {
    const vb = v - dy;
    if (vb < 0 || vb >= OUT_H) continue;
    for (let x = x0; x < x1; x += step) {
      const ia = v * A.w + x, ib = vb * B.w + (x - dx);
      if (A.mask[ia] || B.mask[ib]) continue;
      const a = A.px[ia], b = B.px[ib];
      n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
  }
  if (n < 50) return -1;
  const cov = sab / n - (sa / n) * (sb / n);
  const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  match.n = n * step * step; // pixels compared, for the caller
  return va > 1 && vb > 1 ? cov / Math.sqrt(va * vb) : -1;
}

// Small grey copy of a whole picture, for working out how far the pen moved.
function thumb({ img, w, h }, k = 4) {
  const tw = Math.floor(w / k), th = Math.floor(h / k), d = img.data;
  const g = new Float32Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    let sum = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const q = ((y * k + j) * w + x * k + i) * 4;
      sum += d[q] * 0.3 + d[q + 1] * 0.55 + d[q + 2] * 0.15;
    }
    g[y * tw + x] = sum / (k * k);
  }
  // Keep the detail (letters), drop the slow changes in light.
  const r = 4, out = new Float32Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, y - r); j <= Math.min(th - 1, y + r); j++)
      for (let i = Math.max(0, x - r); i <= Math.min(tw - 1, x + r); i++) { sum += g[j * tw + i]; n++; }
    out[y * tw + x] = g[y * tw + x] - sum / n;
  }
  return { g: out, w: tw, h: th, k };
}

function nccShift(A, B, tx, ty) {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let y = Math.max(0, -ty); y < Math.min(B.h, A.h - ty); y++) {
    for (let x = Math.max(0, -tx); x < Math.min(B.w, A.w - tx); x++) {
      const a = A.g[(y + ty) * A.w + x + tx], b = B.g[y * B.w + x];
      n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
  }
  if (n < A.w * A.h * 0.2) return -1;
  const cov = sab / n - (sa / n) * (sb / n);
  const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  return va > 1 && vb > 1 ? cov / Math.sqrt(va * vb) : -1;
}

// How far the picture moved between two frames, using the whole picture
// (neighbouring lines and paper too, not just the band): B(x) ≈ A(x + tx).
function frameShift(A, B) {
  let best = { s: -2, tx: 0, ty: 0 };
  for (let tx = -Math.round(A.w * 0.15); tx <= Math.round(A.w * 0.8); tx++) {
    for (let ty = -Math.round(A.h * 0.25); ty <= Math.round(A.h * 0.25); ty++) {
      const s = nccShift(A, B, tx, ty);
      if (s > best.s) best = { s, tx, ty };
    }
  }
  return { s: best.s, tx: best.tx * A.k, ty: best.ty * A.k };
}

// Column of strip S that shows picture column x (extrapolated past its ends).
function columnOf(S, x) {
  const xs = S.xs, n = xs.length;
  let u;
  if (x <= xs[0]) u = (x - xs[0]) / Math.max(1e-3, xs[1] - xs[0]);
  else if (x >= xs[n - 1]) u = n - 1 + (x - xs[n - 1]) / Math.max(1e-3, xs[n - 1] - xs[n - 2]);
  else {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
    u = lo + (x - xs[lo]) / Math.max(1e-3, xs[hi] - xs[lo]);
  }
  return u * (S.sc || 1);
}

// Strip S resized by sc around its middle row (the band can look a little
// bigger or smaller from one picture to the next as the pen tilts).
function scaleStrip(S, sc) {
  if (sc === 1) return S;
  const w = Math.max(1, Math.round(S.w * sc)), c = OUT_H / 2;
  const px = new Float32Array(w * OUT_H).fill(255), mask = new Uint8Array(w * OUT_H), hl = new Float32Array(w);
  for (let u = 0; u < w; u++) {
    const su = Math.min(S.w - 1, Math.round(u / sc));
    hl[u] = S.hl[su];
    for (let v = 0; v < OUT_H; v++) {
      const sv = Math.round((v - c) / sc + c);
      if (sv < 0 || sv >= OUT_H) continue;
      px[v * w + u] = S.px[sv * S.w + su];
      mask[v * w + u] = S.mask[sv * S.w + su];
    }
  }
  return { ...S, px, w, mask, hl, sc: (S.sc || 1) * sc };
}

const SCALES = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.17, 1.25];

// Where strip B sits on strip A. The pen moves fairly evenly, so when the
// step between the last two pictures is known, offsets far from it must match
// clearly better to win (repeated letters otherwise fool the match).
function bestOffset(A, B0, step, pred) {
  const cands = [];
  const reach = Math.max(12, B0.w * 0.12);
  for (const sc of SCALES) {
    const B = scaleStrip(B0, sc);
    const minOverlap = Math.min(A.w, B.w) * 0.12;
    const lo = pred == null ? 0 : Math.max(0, Math.round(pred - reach));
    const hi = pred == null ? A.w - minOverlap : Math.min(A.w - minOverlap, pred + reach);
    for (let dx = lo; dx <= hi; dx += 3) {
    for (let dy = -4; dy <= 4; dy += 2) {
      const s = match(A, B, dx, dy, 3);
      if (s > -1) cands.push({ s, dx, dy, B, n: match.n });
    }
  }
  }
  // Small overlaps match by chance more easily, so a bigger overlap counts a little.
  // (Counted in pixels actually compared, so the nib's shadow doesn't count.)
  const ov = (c) => Math.min(1, c.n / (0.5 * Math.min(A.w, c.B.w) * (OUT_H - PAD)));
  const score = (c) => c.s + 0.15 * ov(c) - (pred != null ? 0.15 * Math.abs(c.dx - pred) / reach : 0) - (pred != null || step == null ? 0 : 0.2 * Math.min(1, Math.abs(c.dx - step) / Math.max(30, step * 0.6)));
  cands.sort((p, q) => score(q) - score(p));
  const best = cands[0] || { s: -2, dx: 0, dy: 0, B: B0 };
  let fine = best;
  for (let dx = best.dx - 3; dx <= best.dx + 3; dx++) {
    for (let dy = best.dy - 2; dy <= best.dy + 2; dy++) {
      const s = match(A, best.B, dx, dy, 1);
      if (s > fine.s) fine = { s, dx, dy, B: best.B };
    }
  }
  return fine;
}

// Join strip B onto the canvas so far (A), B placed at dx, dy. In the
// overlap the cut is in the middle, but wherever one picture is covered by
// the nib's shadow, the other one is used.
function join(A, B, dx, dy) {
  const w = Math.max(A.w, dx + B.w);
  const px = new Float32Array(w * OUT_H).fill(255);
  const mask = new Uint8Array(w * OUT_H);
  const hl = new Float32Array(w);
  hl.set(A.hl);
  for (let u = Math.max(0, dx); u < dx + B.w; u++) hl[u] = u < A.w ? Math.max(hl[u], B.hl[u - dx]) : B.hl[u - dx];
  for (let v = 0; v < OUT_H; v++) for (let u = 0; u < A.w; u++) { px[v * w + u] = A.px[v * A.w + u]; mask[v * w + u] = A.mask[v * A.w + u]; }
  const ovEnd = Math.min(A.w, dx + B.w);
  const cut = (dx + ovEnd) / 2;
  for (let u = Math.max(0, dx); u < dx + B.w; u++) {
    const ub = u - dx;
    for (let v = 0; v < OUT_H; v++) {
      const vb = v - dy;
      if (vb < 0 || vb >= OUT_H) continue;
      const ib = vb * B.w + ub, i = v * w + u;
      const inA = u < A.w;
      const mA = inA ? mask[i] : 1, mB = B.mask[ib];
      let useB = !inA || u >= cut;
      if (inA && mA && !mB) useB = true;
      else if (inA && mB && !mA) useB = false;
      if (useB) { px[i] = B.px[ib]; mask[i] = mB; }
    }
  }
  return { px, w, mask, hl };
}

// Only highlighted text is read: columns the highlighter didn't cover are
// blanked, and the strip is trimmed to the highlighted part. Short gaps (a
// letter the colour barely touched) are kept.
function onlyHighlighted(S) {
  const w = S.w, r = Math.round(BAND / 8);
  const on = new Uint8Array(w);
  for (let u = 0; u < w; u++) {
    let m = 0, n = 0;
    for (let k = Math.max(0, u - r); k <= Math.min(w - 1, u + r); k++) { m += S.hl[k]; n++; }
    on[u] = m / n > 0.2 ? 1 : 0;
  }
  const keepGap = BAND * 0.35;
  let first = on.indexOf(1), last = on.lastIndexOf(1);
  if (first < 0) return null;
  for (let u = first; u <= last; ) {
    if (on[u]) { u++; continue; }
    let e = u; while (e <= last && !on[e]) e++;
    if (e - u <= keepGap) on.fill(1, u, e);
    u = e;
  }
  first = Math.max(0, first - 2); last = Math.min(w - 1, last + 2);
  const nw = last - first + 1;
  const px = new Float32Array(nw * OUT_H).fill(255);
  const mask = new Uint8Array(nw * OUT_H);
  for (let v = 0; v < OUT_H; v++) for (let u = first; u <= last; u++) {
    if (!on[u] && u > first + 1 && u < last - 1) continue;
    px[v * nw + u - first] = S.px[v * w + u];
    mask[v * nw + u - first] = S.mask[v * w + u];
  }
  return { px, w: nw, mask, hl: S.hl.slice(first, last + 1) };
}

function toBlob(S) {
  const c = new OffscreenCanvas(S.w, OUT_H);
  const ctx = c.getContext("2d");
  const im = ctx.createImageData(S.w, OUT_H);
  for (let i = 0; i < S.px.length; i++) {
    let v = S.mask && S.mask[i] ? 255 : S.px[i];
    if (v < 75) v = Math.max(0, v - 20); // a little extra contrast for the reader
    im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v;
    im.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(im, 0, 0);
  return c.convertToBlob({ type: "image/png" });
}

const tidy = (t) => t
  .replace(/\s+/g, " ")
  .replace(/\s+([,.;:!?)\]»”’])/g, "$1")
  .replace(/([(\[«“])\s+/g, "$1")
  .replace(/[|]/g, "")
  .trim();

// frames: Blob[] in the order they were taken. Returns
// { strokes: [{ text, colour, frames }], skipped } – usually one stroke; a new
// one starts wherever two pictures don't overlap.
export async function readStroke(frames, { lang = "swe+eng", onProgress, debug } = {}) {
  const strips = [];
  let skipped = 0;
  for (const blob of frames) {
    const f = await load(blob);
    const band = findBand(f);
    if (!band) { skipped++; continue; }
    strips.push({ ...straighten(f, band), colour: band.colour, thumb: thumb(f) });
  }
  const groups = [];
  let cur = null;
  for (const s of strips) {
    if (!cur) { cur = { S: s, colour: s.colour, n: 1, last: s, lastX: 0, step: null }; groups.push(cur); continue; }
    // Predict the join from how far the whole picture moved.
    const fs = frameShift(cur.last.thumb, s.thumb);
    const pred = fs.s > 0.35 ? columnOf(cur.last, s.xs[0] + fs.tx) : null;
    let r = bestOffset(cur.last, s, cur.step, pred);
    if (pred != null && r.s < MIN_MATCH) r = bestOffset(cur.last, s, cur.step, null);
    const o = { ...r, dx: cur.lastX + r.dx };
    if (o.s < MIN_MATCH) { cur = { S: s, colour: s.colour, n: 1, last: s, lastX: 0, step: null }; groups.push(cur); continue; }
    if (debug) (cur.log ||= []).push({ pred: pred == null ? null : Math.round(pred), fs: +fs.s.toFixed(2), dx: o.dx, dy: o.dy, s: +o.s.toFixed(3), aw: cur.S.w, bw: s.w });
    cur.S = join(cur.S, r.B, o.dx, o.dy);
    cur.step = cur.step == null ? r.dx : (cur.step + r.dx) / 2;
    cur.last = r.B; cur.lastX = o.dx;
    cur.n++;
  }
  const worker = await getWorker(lang, onProgress);
  const out = [];
  for (const g of groups) {
    const S = onlyHighlighted(g.S);
    if (!S) continue;
    const blob = await toBlob(S);
    await worker.setParameters({ tessedit_pageseg_mode: "7" });
    let text = "";
    try {
      const { data } = await worker.recognize(blob);
      text = tidy(data.text || "");
    } finally {
      await worker.setParameters({ tessedit_pageseg_mode: "3" });
    }
    const item = { text, colour: g.colour, frames: g.n };
    if (debug) { item.image = blob; item.log = g.log; }
    if (text) out.push(item);
  }
  if (debug) return { strokes: out, skipped, strips: await Promise.all(strips.map(toBlob)) };
  return { strokes: out, skipped };
}
