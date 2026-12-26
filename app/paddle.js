// The "new reader": PaddleOCR PP-OCRv6 small (Apache-2.0) run on the phone
// with ONNX Runtime Web. Nothing leaves the phone, unless "Read with Google"
// is on: then step 3 is done by Google (cloud.js) and the rest is the same.
//
// 1. Light: the paper's own colour is measured in 64-pixel tiles and divided
//    out, so warm, dim or shadowed pages all look like white paper.
// 2. Lines: the detector finds each line of print; each one is followed along
//    its own curve and straightened (pages bend near the spine).
// 3. Letters: the recogniser reads each straightened line and says where
//    along the line each letter sits.
// 4. Highlight: for each letter, how coloured the paper around it is
//    (brightness left out). The split between "paper" and "highlighter" is
//    worked out per photo, so a dark noisy photo and a clean one are judged
//    alike. Words are taken whole; at the ends of a stroke, where the
//    highlighter fades, a word next to a highlighted word needs less colour.
// 5. Tidy: only lines in the main column (no margin notes or sticky tabs),
//    hyphens joined across lines, footnote marks dropped.

import * as ort from "./lib/ort/ort.wasm.min.mjs";
import { toCanvas, findPageNumber } from "../extension/src/photo.js";
import { readWithGoogle, placeWords, lineLetters } from "./cloud.js";

const LONG_SIDE = 2048;
const here = (p) => new URL(p, import.meta.url).href;
const MODELS = {
  det: here("models/ppocrv6_small_det.onnx"),
  rec: here("models/ppocrv6_small_rec.onnx"),
  dict: here("models/ppocrv6_dict.txt"),
};

ort.env.wasm.wasmPaths = here("lib/ort/");
// Several processor cores at once, where the browser allows it (sw.js sends the
// headers that takes). "?threads=1" on the worker's address turns it off.
const THREADS = self.crossOriginIsolated && !/[?&]threads=1\b/.test(self.location.search) ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.wasm.numThreads = THREADS;
// on the page itself, the reading runs in a worker so the screen never freezes
ort.env.wasm.proxy = typeof document !== "undefined";

let loading = null;

// Downloads (once; the service worker keeps them) and starts the two models.
async function fetchWithProgress(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`model ${res.status}`);
  if (!res.body) { const b = await res.arrayBuffer(); onBytes(b.byteLength); return b; }
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onBytes(value.length);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

// Every extra core gets its own worker, all started at once. Safari can fail to
// load several worker scripts at the same time through a service worker
// (webkit.org/b/322883), so they start from a copy in memory. The engine is
// fetched here too, so that the time limit covers only starting it: should a
// worker never answer, the reader starts again on one core.
async function prepareThreads() {
  const get = async (p) => { const r = await fetch(here(p)); if (!r.ok) throw new Error(`engine ${r.status}`); return r; };
  const [mjs, wasm] = await Promise.all([
    get("lib/ort/ort-wasm-simd-threaded.mjs").then((r) => r.text()),
    get("lib/ort/ort-wasm-simd-threaded.wasm").then((r) => r.arrayBuffer()),
  ]);
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([mjs], { type: "text/javascript" })) };
  ort.env.wasm.initTimeout = 15000;
}

export function loadReader(say = () => {}) {
  if (loading) return loading;
  loading = (async () => {
    let got = 0;
    const TOTAL = 31.1e6;
    const tick = (n) => { got += n; say("Getting the new reader (first time only)", Math.min(1, got / TOTAL)); };
    const [detBuf, recBuf, dictText] = await Promise.all([
      fetchWithProgress(MODELS.det, tick), fetchWithProgress(MODELS.rec, tick),
      fetch(MODELS.dict).then((r) => r.text()),
      THREADS > 1 ? prepareThreads() : null,
    ]);
    say("Starting the new reader");
    const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    let det;
    try { det = await ort.InferenceSession.create(new Uint8Array(detBuf), opts); } catch (e) {
      // the engine can't be started twice in one worker: app.js starts a new one
      if (THREADS > 1) e.threads = true;
      throw e;
    }
    const rec = await ort.InferenceSession.create(new Uint8Array(recBuf), opts);
    const chars = ["<blank>", ...dictText.split("\n").map((l) => l.replace(/\r$/, "")).filter((l, i, a) => !(i === a.length - 1 && l === "")), " "];
    const foreign = Uint8Array.from([...chars, ""], (c) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f]/u.test(c) ? 1 : 0);
    return { det, rec, chars, foreign };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

// ---------- 1. light and colour ----------

function median(a) {
  if (!a.length) return 0;
  const s = Float64Array.from(a).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// The value at place n (from 0) of a sorted list, from the counts of each value.
function nth(counts, n) {
  let v = 0;
  for (let seen = counts[0]; seen <= n; seen += counts[++v]);
  return v;
}

// Paper colour per 64-px tile: the middle colour of the brightest 30% of pixels.
function paperGrid(px, w, h, T = 64) {
  const gx = Math.ceil(w / T), gy = Math.ceil(h / T);
  const grid = [new Float32Array(gx * gy), new Float32Array(gx * gy), new Float32Array(gx * gy)];
  const sums = new Uint32Array(766), hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < gy; i++) {
    for (let j = 0; j < gx; j++) {
      // colours are whole numbers 0-255, so counting them gives the same
      // middle value as sorting, many times faster
      const y1 = Math.min(h, (i + 1) * T), x1 = Math.min(w, (j + 1) * T);
      sums.fill(0); for (const c of hist) c.fill(0);
      for (let y = i * T; y < y1; y++) for (let k = (y * w + j * T) * 4, end = (y * w + x1) * 4; k < end; k += 4) sums[px[k] + px[k + 1] + px[k + 2]]++;
      const cut = nth(sums, Math.floor(((y1 - i * T) * (x1 - j * T) - 1) * 0.7));
      let n = 0;
      for (let y = i * T; y < y1; y++) for (let k = (y * w + j * T) * 4, end = (y * w + x1) * 4; k < end; k += 4) {
        if (px[k] + px[k + 1] + px[k + 2] < cut) continue;
        hist[0][px[k]]++; hist[1][px[k + 1]]++; hist[2][px[k + 2]]++; n++;
      }
      for (let c = 0; c < 3; c++) grid[c][i * gx + j] = n % 2 ? nth(hist[c], n >> 1) : (nth(hist[c], (n >> 1) - 1) + nth(hist[c], n >> 1)) / 2;
    }
  }
  // 5x5 median then a light 3x3 smoothing, per channel (a tile that is all
  // highlighter is outvoted by the paper around it).
  for (let c = 0; c < 3; c++) {
    const src = grid[c], med = new Float32Array(src.length), sm = new Float32Array(src.length);
    for (let i = 0; i < gy; i++) for (let j = 0; j < gx; j++) {
      const v = [];
      for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
        const y = Math.min(gy - 1, Math.max(0, i + di)), x = Math.min(gx - 1, Math.max(0, j + dj));
        v.push(src[y * gx + x]);
      }
      med[i * gx + j] = median(v);
    }
    for (let i = 0; i < gy; i++) for (let j = 0; j < gx; j++) {
      let s = 0, n = 0;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const y = Math.min(gy - 1, Math.max(0, i + di)), x = Math.min(gx - 1, Math.max(0, j + dj));
        const wt = (di ? 1 : 2) * (dj ? 1 : 2); s += med[y * gx + x] * wt; n += wt;
      }
      sm[i * gx + j] = s / n;
    }
    grid[c] = sm;
  }
  return { grid, gx, gy, T };
}

// Where each pixel along one side falls between tile centres (as an image
// resize does): the tile before it, the tile after it, and how far between.
function tileSteps(n, tiles) {
  const a = new Int32Array(n), b = new Int32Array(n), t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = Math.max(0, Math.min(tiles - 1, (i + 0.5) * tiles / n - 0.5));
    a[i] = Math.floor(f); b[i] = Math.min(tiles - 1, a[i] + 1); t[i] = f - a[i];
  }
  return { a, b, t };
}

function blurPlane(src, w, h, sigma) {
  const r = Math.ceil(sigma * 3), k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), len = 2 * r + 1;
  const back = (v, n) => (v < 0 ? -v - 1 : v >= n ? 2 * n - v - 1 : v); // mirrored at the edges
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let a = 0;
      if (x >= r && x < w - r) for (let i = 0, p = row + x - r; i < len; i++, p++) a += src[p] * k[i];
      else for (let i = -r; i <= r; i++) a += src[row + back(x + i, w)] * k[i + r];
      tmp[row + x] = a;
    }
  }
  // whole rows at a time: going down the picture column by column is slow
  const sum = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    sum.fill(0);
    for (let i = -r; i <= r; i++) {
      const from = back(y + i, h) * w, kk = k[i + r];
      for (let x = 0; x < w; x++) sum[x] += tmp[from + x] * kk;
    }
    out.set(sum, y * w);
  }
  return out;
}

// Colour share (r,g,b)/(r+g+b) minus the paper's share: brightness drops out.
// Returns the light-evened picture (for reading), the colour planes and ink.
function colourPlanes(px, w, h) {
  const G = paperGrid(px, w, h);
  const n = w * h;
  const d = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const ink = new Uint8Array(n);
  const norm = new Uint8ClampedArray(n * 4);
  const { grid: [g0, g1, g2], gx, gy } = G, X = tileSteps(w, gx), Y = tileSteps(h, gy);
  const [d0, d1, d2] = d;
  for (let y = 0; y < h; y++) {
    const top = Y.a[y] * gx, bot = Y.b[y] * gx, ay = Y.t[y];
    for (let x = 0; x < w; x++) {
      const i = y * w + x, k = i * 4, xa = X.a[x], xb = X.b[x], ax = X.t[x];
      const p0 = (g0[top + xa] * (1 - ax) + g0[top + xb] * ax) * (1 - ay) + (g0[bot + xa] * (1 - ax) + g0[bot + xb] * ax) * ay;
      const p1 = (g1[top + xa] * (1 - ax) + g1[top + xb] * ax) * (1 - ay) + (g1[bot + xa] * (1 - ax) + g1[bot + xb] * ax) * ay;
      const p2 = (g2[top + xa] * (1 - ax) + g2[top + xb] * ax) * (1 - ay) + (g2[bot + xa] * (1 - ax) + g2[bot + xb] * ax) * ay;
      const r = px[k] + 1, g = px[k + 1] + 1, b = px[k + 2] + 1, s = r + g + b;
      const rr = p0 + 1, rg = p1 + 1, rb = p2 + 1, rs = rr + rg + rb;
      d0[i] = (r / s - rr / rs) * 100; d1[i] = (g / s - rg / rs) * 100; d2[i] = (b / s - rb / rs) * 100;
      ink[i] = s / 3 < (rs / 3) * 0.55 ? 1 : 0;
      norm[k] = px[k] / Math.max(p0, 8) * 240; norm[k + 1] = px[k + 1] / Math.max(p1, 8) * 240;
      norm[k + 2] = px[k + 2] / Math.max(p2, 8) * 240; norm[k + 3] = 255;
    }
  }
  for (let i = 0; i < n; i++) {
    const r = d0[i], g = d1[i];
    d0[i] = r - g;                    // + pink/red, - green
    d1[i] = (r + g) / 2 - d2[i];      // + yellow/orange, - blue
  }
  const da = blurPlane(d0, w, h, 1.5), db = blurPlane(d1, w, h, 1.5), chroma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    chroma[i] = Math.sqrt(da[i] * da[i] + db[i] * db[i]);
    // A faint blue is shade and daylight on a page lit by a warm lamp (and
    // the reverse): it counts as paper. A blue highlighter is much stronger
    // (shade on Noel's p. 65 reached about 8; a very pale blue pen about 12+).
    if (db[i] < 0 && chroma[i] < 10) {
      const ang = (Math.atan2(db[i], da[i]) * 180) / Math.PI;
      if (ang < -70 && ang > -160) chroma[i] = 0;
    }
  }
  return { norm, da, db, chroma, ink };
}

function hueName(deg) {
  if (deg < 40 || deg >= 320) return "pink";
  if (deg < 68) return "orange";
  if (deg < 105) return "yellow";
  if (deg < 200) return "green";
  return "blue";
}

// ---------- 2. lines ----------

function polyfit(xs, ys, deg) {
  // least squares on x scaled to [-1, 1]
  const lo = Math.min(...xs), hi = Math.max(...xs), c = (lo + hi) / 2, s = Math.max(1, (hi - lo) / 2);
  const m = deg + 1, A = Array.from({ length: m }, () => new Float64Array(m + 1));
  for (let i = 0; i < xs.length; i++) {
    const t = (xs[i] - c) / s, p = [1];
    for (let k = 1; k < m; k++) p.push(p[k - 1] * t);
    for (let r = 0; r < m; r++) { for (let q = 0; q < m; q++) A[r][q] += p[r] * p[q]; A[r][m] += p[r] * ys[i]; }
  }
  for (let col = 0; col < m; col++) { // Gauss-Jordan
    let piv = col;
    for (let r = col + 1; r < m; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    const d = A[col][col] || 1e-9;
    for (let q = col; q <= m; q++) A[col][q] /= d;
    for (let r = 0; r < m; r++) if (r !== col) { const f = A[r][col]; for (let q = col; q <= m; q++) A[r][q] -= f * A[col][q]; }
  }
  const coef = A.map((row) => row[m]);
  return (x) => { const t = (x - c) / s; let v = 0, p = 1; for (const k of coef) { v += k * p; p *= t; } return v; };
}

async function detectLines(S, norm, w, h) {
  const limit = 1600, sc = Math.min(1, limit / Math.max(w, h));
  const nh = Math.max(32, Math.round(h * sc / 32) * 32), nw = Math.max(32, Math.round(w * sc / 32) * 32);
  const src = new OffscreenCanvas(w, h);
  src.getContext("2d").putImageData(new ImageData(norm, w, h), 0, 0);
  const cv = new OffscreenCanvas(nw, nh), cx = cv.getContext("2d", { willReadFrequently: true });
  cx.imageSmoothingQuality = "high";
  cx.drawImage(src, 0, 0, nw, nh);
  const p = cx.getImageData(0, 0, nw, nh).data;
  const t = new Float32Array(3 * nw * nh), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < nw * nh; i++) for (let c = 0; c < 3; c++) t[c * nw * nh + i] = (p[i * 4 + c] / 255 - mean[c]) / std[c];
  const out = await S.det.run({ [S.det.inputNames[0]]: new ort.Tensor("float32", t, [1, 3, nh, nw]) });
  const prob = out[S.det.outputNames[0]].data;
  // connected regions of prob > 0.3 (8-neighbour union-find)
  const N = nw * nh, lab = new Int32Array(N).fill(-1), parent = [];
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const i = y * nw + x;
    if (prob[i] <= 0.3) continue;
    let l = -1;
    for (const [dx, dy] of [[-1, 0], [-1, -1], [0, -1], [1, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= nw) continue;
      const o = lab[yy * nw + xx];
      if (o < 0) continue;
      if (l < 0) l = o; else { const a = find(l), b = find(o); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); }
    }
    if (l < 0) { l = parent.length; parent.push(l); }
    lab[i] = l;
  }
  const comps = new Map();
  for (let i = 0; i < N; i++) {
    if (lab[i] < 0) continue;
    const r = find(lab[i]); lab[i] = r;
    const x = i % nw, y = (i / nw) | 0;
    let c = comps.get(r);
    if (!c) { c = { x0: x, x1: x, y0: y, y1: y, area: 0, ps: 0 }; comps.set(r, c); }
    c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.y0 = Math.min(c.y0, y); c.y1 = Math.max(c.y1, y);
    c.area++; c.ps += prob[i];
  }
  const sx = w / nw, sy = h / nh, strips = [];
  for (const [id, c] of comps) {
    const bw = (c.x1 - c.x0 + 1) * sx, bh = (c.y1 - c.y0 + 1) * sy;
    if (bw < 10 || bh < 4 || c.area * sx * sy < 40 || c.ps / c.area < 0.6) continue;
    const xs = [], mids = [], th = [];
    for (let x = c.x0; x <= c.x1; x++) {
      let top = -1, bot = -1;
      for (let y = c.y0; y <= c.y1; y++) if (lab[y * nw + x] === id) { if (top < 0) top = y; bot = y; }
      if (top < 0) continue;
      xs.push((x + 0.5) * sx - 0.5); mids.push(((top + bot) / 2 + 0.5) * sy - 0.5); th.push((bot - top + 1) * sy);
    }
    const thick = median(th);
    if (bw < thick * 0.8) continue;
    const f = polyfit(xs, mids, bw > thick * 12 ? 3 : 1);
    const half = thick * 0.5 * 1.9 + 2, pad = Math.floor(thick * 0.6);
    const xa = Math.max(0, Math.round(c.x0 * sx) - pad), xb = Math.min(w, Math.round((c.x1 + 1) * sx) + pad);
    strips.push({ f, half, x0: xa, x1: xb, y: f((xa + xb) / 2), h: 2 * half });
  }
  return strips;
}

// ---------- 3. letters ----------

function sampleStrip(norm, w, h, st, outW, outH) {
  const out = new Float32Array(3 * outW * outH), Ws = st.x1 - st.x0, H = 2 * st.half;
  for (let u = 0; u < outW; u++) {
    const x = Math.min(w - 1, Math.max(0, st.x0 + (u + 0.5) * Ws / outW - 0.5)), yc = st.f(x) - st.half;
    const x0 = Math.floor(x), ax = x - x0, x1 = Math.min(w - 1, x0 + 1);
    for (let v = 0; v < outH; v++) {
      const y = Math.min(h - 1, Math.max(0, yc + (v + 0.5) * H / outH - 0.5));
      const y0 = Math.floor(y), ay = y - y0, y1 = Math.min(h - 1, y0 + 1);
      for (let c = 0; c < 3; c++) {
        const val = (norm[(y0 * w + x0) * 4 + c] * (1 - ax) + norm[(y0 * w + x1) * 4 + c] * ax) * (1 - ay)
          + (norm[(y1 * w + x0) * 4 + c] * (1 - ax) + norm[(y1 * w + x1) * 4 + c] * ax) * ay;
        out[c * outW * outH + v * outW + u] = (val / 255 - 0.5) / 0.5;
      }
    }
  }
  return out;
}

async function readStrip(S, norm, w, h, st) {
  const Ws = st.x1 - st.x0, H = 2 * st.half;
  if (H > Ws * 1.5 || Ws < 8) return null;
  const nw = Math.max(16, Math.min(Math.ceil(48 * Ws / H), 3200));
  const data = sampleStrip(norm, w, h, st, nw, 48);
  const out = await S.rec.run({ [S.rec.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, 48, nw]) });
  const o = out[S.rec.outputNames[0]], [, T, C] = o.dims, a = o.data;
  // softmax if the model gives raw scores
  let sum0 = 0, neg = false;
  for (let c = 0; c < C; c++) { sum0 += a[c]; if (a[c] < 0) neg = true; }
  const soft = neg || Math.abs(sum0 - 1) > 0.01;
  const res = [];
  // The model also knows Chinese, and sees it in a table top or a cloth beside
  // the page. Mostly such characters: not a line of this book. A single one
  // in a real line is a misread letter: the next best guess is taken.
  let prev = 0, foreign = 0, seen = 0, last = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bv = -Infinity;
    for (let c = 0; c < C; c++) { const v = a[t * C + c]; if (v > bv) { bv = v; best = c; } }
    if (best !== 0 && best !== last) { seen++; if (S.foreign[best]) foreign++; }
    last = best;
    if (S.foreign[best]) { bv = -Infinity; best = 0; for (let c = 0; c < C; c++) { const v = a[t * C + c]; if (v > bv && !S.foreign[c]) { bv = v; best = c; } } }
    let conf = bv;
    if (soft && best !== 0) { let s = 0; for (let c = 0; c < C; c++) s += Math.exp(a[t * C + c] - bv); conf = 1 / s; }
    if (best !== 0 && best !== prev && best < S.chars.length) res.push({ ch: S.chars[best], x: (t + 0.5) / T * Ws, conf });
    else if (best === prev && best !== 0 && res.length) res[res.length - 1].conf = Math.max(res[res.length - 1].conf, conf);
    prev = best;
  }
  if (foreign && foreign >= seen * 0.25) return null;
  return res;
}

// For each letter: the colour strength of the paper (not ink) in its cell.
function letterCells(P, w, h, st, seq) {
  const Ws = st.x1 - st.x0, H = Math.round(2 * st.half), xs = seq.map((c) => c.x);
  return seq.map((c, i) => {
    let a = i ? (xs[i - 1] + c.x) / 2 : Math.max(0, xs.length > 1 ? c.x - (xs[1] - c.x) / 2 : c.x - 8);
    let z = i + 1 < xs.length ? (c.x + xs[i + 1]) / 2 : Math.min(Ws, i ? c.x + (c.x - xs[i - 1]) / 2 : c.x + 8);
    a = Math.max(0, Math.floor(a)); z = Math.min(Ws, Math.max(Math.floor(z), a + 1));
    const px = [], ha = [], hb = [];
    for (let u = a; u < z; u++) {
      const x = Math.min(w - 1, Math.max(0, Math.round(st.x0 + u))), yc = st.f(st.x0 + u) - st.half;
      for (let v = 0; v < H; v++) {
        const y = Math.min(h - 1, Math.max(0, Math.round(yc + v)));
        const i2 = y * w + x;
        if (P.ink[i2]) continue;
        px.push(P.chroma[i2]); ha.push(P.da[i2]); hb.push(P.db[i2]);
      }
    }
    return { ...c, a, z, px: Float32Array.from(px), ha: Float32Array.from(ha), hb: Float32Array.from(hb), hl: 0, hue: null };
  });
}

function otsu(vals, bins = 128) {
  let lo = Infinity, hi = -Infinity;
  for (const v of vals) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi > lo)) return lo;
  const hist = new Float64Array(bins), step = (hi - lo) / bins;
  for (const v of vals) hist[Math.min(bins - 1, Math.floor((v - lo) / step))]++;
  const tot = vals.length, centre = (k) => lo + (k + 0.5) * step;
  let best = -1, t = lo;
  for (let k = 1; k < bins; k++) {
    let w0 = 0, m0 = 0;
    for (let q = 0; q < k; q++) { w0 += hist[q]; m0 += hist[q] * centre(q); }
    const w1 = tot - w0;
    if (!w0 || !w1) continue;
    let m1 = 0;
    for (let q = k; q < bins; q++) m1 += hist[q] * centre(q);
    const bv = (w0 / tot) * (w1 / tot) * (m0 / w0 - m1 / w1) ** 2;
    if (bv > best) { best = bv; t = lo + k * step; }
  }
  return t;
}

// Colour strength along a line, in pieces about one letter-pair wide
// (paper pixels only), used to set the photo's threshold before reading.
function stripPieces(P, w, h, st) {
  const cw = Math.max(4, Math.round(st.half)), H = Math.round(2 * st.half), out = [];
  for (let a = st.x0; a < st.x1; a += cw) {
    const v = [];
    for (let x = a; x < Math.min(st.x1, a + cw); x += 2) {
      const xi = Math.min(w - 1, Math.max(0, x)), yc = st.f(x) - st.half;
      for (let y = 0; y < H; y += 2) {
        const yi = Math.min(h - 1, Math.max(0, Math.round(yc + y))), i = yi * w + xi;
        if (!P.ink[i]) v.push(P.chroma[i]);
      }
    }
    if (v.length >= 4) out.push(median(v));
  }
  return out;
}

// The photo's own split between paper and highlighter (Otsu), never below 1.2.
function photoThreshold(pieces) {
  const vals = pieces.flat();
  if (vals.length < 20) return 1.2;
  const sorted = Float64Array.from(vals).sort(), p99 = sorted[Math.floor((sorted.length - 1) * 0.99)];
  return Math.max(1.2, otsu(vals.map((v) => Math.min(v, p99))));
}

// Each letter's share of highlighter, at the photo's threshold.
function relabel(lines, t) {
  for (const l of lines) for (const c of l.chars) {
    let on = 0, sa = 0, sb = 0;
    for (let i = 0; i < c.px.length; i++) if (c.px[i] > t) { on++; sa += c.ha[i]; sb += c.hb[i]; }
    c.hl = c.px.length ? on / c.px.length : 0;
    c.hue = on ? [sa / on, sb / on] : null;
  }
  return t;
}

// ---------- 4. words and passages ----------

function wordsOf(line) {
  const ws = [];
  let cur = [];
  const all = [...line.chars, { ch: " ", hl: 0, hue: null, conf: 1 }];
  all.forEach((c, i) => {
    if (c.ch === " ") { if (cur.length) ws.push(cur); cur = []; return; }
    // "kontrollmakten.Med": a sentence end the reader glued to the next word
    if (cur.length >= 2 && /[.;:!?]/.test(all[i - 1].ch) && /\p{Lu}/u.test(c.ch) && /\p{Ll}/u.test(all[i - 2].ch)) { ws.push(cur); cur = []; }
    cur.push(c);
  });
  const split = [];
  ws.forEach((w) => {
    const lit = w.map((c) => c.hl >= 0.3);
    let cut = 0;
    // Google sees the spaces itself: a word half in the highlight stays whole
    if (line.words) return split.push(w);
    for (let k = 3; k < w.length - 2; k++) {
      const after = lit.slice(k), before = lit.slice(0, k);
      if ((after.every(Boolean) && !before.some(Boolean)) || (before.every(Boolean) && !after.some(Boolean))) { cut = k; break; }
    }
    if (cut) split.push(w.slice(0, cut), w.slice(cut)); else split.push(w);
  });
  return split.map((w) => {
    const hs = w.filter((c) => c.hl >= 0.3 && c.hue);
    let colour = null, ang = null;
    if (hs.length) {
      const a = hs.reduce((s, c) => s + c.hue[0], 0) / hs.length, b = hs.reduce((s, c) => s + c.hue[1], 0) / hs.length;
      ang = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
      colour = hueName(ang);
    }
    return {
      text: w.map((c) => c.ch).join(""), share: w.reduce((s, c) => s + c.hl, 0) / w.length, colour,
      conf: Math.min(...w.map((c) => c.conf)), x0: w[0].a, x1: w[w.length - 1].z, line, ang,
    };
  });
}

function decide(ws, carry, hi = 0.5, lo = 0.22) {
  const on = ws.map((w) => w.share >= hi);
  let changed = true;
  while (changed) {
    changed = false;
    ws.forEach((w, i) => {
      if (on[i] || w.share < lo) return;
      if ((i > 0 && on[i - 1]) || (i + 1 < ws.length && on[i + 1]) || (i === 0 && carry)) on[i] = changed = true;
    });
  }
  ws.forEach((w, i) => { w.on = on[i]; });
  return ws;
}

function tidy(t) {
  return t
    .replace(/(\d)[º°]/g, "$1")                              // "enskilde.1º": a footnote mark read with a ring
    .replace(/(^|\s)\d{1,2}(?=[a-zåäö])/g, "$1")           // footnote mark glued to the next word
    .replace(/(?<=[a-zåäö]|[a-zåäö][.,])\d{1,2}(?=\s|$)/g, "")         // footnote mark after a word
    .replace(/[ōõ]/g, "ö").replace(/[āã]/g, "ä").replace(/[ŌÕ]/g, "Ö").replace(/[ĀÃ]/g, "Ä") // Swedish print has no ō, ā
    .replace(/\s+/g, " ").trim();
}

function assemble(lines, inCol) {
  lines = [...lines].sort((a, b) => a.yd - b.yd || a.x0 - b.x0).filter(inCol);
  const medH = median(lines.map((l) => l.h)) || 10;
  const rows = [];
  for (const l of lines) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[last.length - 1].yd - l.yd) < medH * 0.45) last.push(l); else rows.push([l]);
  }
  const passages = [];
  let cur = null;
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    const ws = decide(row.flatMap(wordsOf), !!(cur && cur.open));
    ws.forEach((w, i) => {
      if (!w.on) return;
      const nb = [i - 1, i + 1].filter((j) => j >= 0 && j < ws.length && ws[j].on).map((j) => ws[j].colour);
      if (nb.length === 2 && nb[0] === nb[1] && w.colour !== nb[0]) w.colour = nb[0];
    });
    ws.forEach((w, i) => {
      if (w.on) {
        // the same pen: neon yellow sits right between "yellow" and "green",
        // so compare the colour itself, not its name
        const prev = cur && cur.words[cur.words.length - 1];
        const d = prev && prev.ang != null && w.ang != null ? Math.abs(((prev.ang - w.ang + 540) % 360) - 180) : cur && cur.colour === w.colour ? 0 : 99;
        if (cur && d < 30 && (cur.open || (i > 0 && ws[i - 1].on))) {
          // "EU-" at the end of a line keeps its hyphen: EU-domstolen
          if (/(^|[\s(])\p{Lu}{2,}-$/u.test(cur.text) && cur.open && i === 0) cur.text += w.text;
          else if (cur.text.endsWith("-") && cur.open && i === 0) cur.text = cur.text.slice(0, -1) + w.text;
          else cur.text += " " + w.text;
          cur.words.push(w);
        } else {
          cur = { text: w.text, colour: w.colour, open: false, words: [w] };
          passages.push(cur);
        }
        cur.open = false;
      } else if (cur) cur = null;
    });
    if (cur) cur.open = ws.length > 0 && ws[ws.length - 1].on;
  }
  for (const p of passages) {
    const n = {};
    for (const w of p.words) if (w.colour) n[w.colour] = (n[w.colour] || 0) + w.text.length;
    const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    if (best) p.colour = best;
  }
  return passages;
}

// ---------- the whole page ----------

// google: a Google sign-in key; the words are then read by Google Cloud Vision.
export async function readCanvasNew(ctx, w0, h0, { onProgress, debug, google } = {}) {
  const say = (stage, progress = null) => onProgress && onProgress({ stage, progress });
  const S = await loadReader(say);
  say("Reading", 0);
  // scale to the size the models were tested at
  const s = Math.min(1, LONG_SIDE / Math.max(w0, h0)), w = Math.round(w0 * s), h = Math.round(h0 * s);
  let px;
  if (s < 1) {
    const cv = new OffscreenCanvas(w, h), cx = cv.getContext("2d", { willReadFrequently: true });
    cx.imageSmoothingQuality = "high";
    cx.drawImage(ctx.canvas, 0, 0, w0, h0, 0, 0, w, h);
    px = cx.getImageData(0, 0, w, h).data;
  } else px = ctx.getImageData(0, 0, w, h).data;

  const T0 = performance.now(), tm = {};
  // asked first, so Google reads while the phone looks for lines and colour.
  // That work keeps this thread busy, so it starts once the photo is on its way.
  let cloudError = null, asked = null;
  if (google) await new Promise((sent) => {
    asked = readWithGoogle(ctx.canvas, w0, h0, w, h, google, () => setTimeout(sent)).catch((e) => { cloudError = e.why || String(e.message || e); sent(); return null; });
  });
  tm.ask = performance.now() - T0;
  const P = colourPlanes(px, w, h);
  tm.colour = performance.now() - T0 - tm.ask;
  say("Reading", 0.1);
  const strips = await detectLines(S, P.norm, w, h);
  tm.detect = performance.now() - T0 - tm.ask - tm.colour;
  const words = asked && await asked;
  if (words) placeWords(words, strips);
  if (google) tm.google = performance.now() - T0 - tm.ask - tm.colour - tm.detect;
  // Only lines with some highlighter are read, plus the top and bottom lines
  // (page number). The threshold is set from every line on the page.
  const pieces = strips.map((st) => stripPieces(P, w, h, st));
  const t = photoThreshold(pieces);
  // Where each line would be if the page were straight: a tilted or curved
  // photo puts the right end of a line higher or lower than its left end,
  // so pieces of one line would otherwise sort between other lines. The
  // slope is taken from the long lines nearby.
  {
    const cx = w / 2, longs = strips.filter((st) => st.x1 - st.x0 > 12 * st.h);
    const slopeOf = (st) => (st.f(st.x1) - st.f(st.x0)) / Math.max(1, st.x1 - st.x0);
    for (const st of strips) {
      const near = longs.filter((o) => Math.abs(o.y - st.y) < 6 * st.h).map(slopeOf);
      const k = near.length ? median(near) : longs.length ? median(longs.map(slopeOf)) : 0;
      st.yd = st.y - k * ((st.x0 + st.x1) / 2 - cx);
    }
  }
  const byY = strips.map((st, i) => i).sort((a, b) => strips[a].yd - strips[b].yd);
  // The page's own text column, from every printed line (read or not): a
  // sliver of the facing page at the side, a figure's labels or the desk
  // are not part of it.
  const pct = (arr, q) => { const v = Float64Array.from(arr).sort(); return v[Math.floor((v.length - 1) * q)]; };
  const longS = strips.filter((st) => st.x1 - st.x0 > 15 * st.h);
  const colL = longS.length ? pct(longS.map((st) => st.x0), 0.1) : 0, colR = longS.length ? pct(longS.map((st) => st.x1), 0.9) : w;
  const slack = 0.04 * (colR - colL);
  const inCol = (l) => l.x0 >= colL - slack && l.x1 <= colR + slack;
  const colIdx = byY.filter((i) => inCol(strips[i]));
  // the first and last row of the column: running head, page number, foot
  const rowOf = (ids) => ids.length ? ids.filter((i) => Math.abs(strips[i].yd - strips[ids[0]].yd) < 0.6 * strips[ids[0]].h) : [];
  const topRow = rowOf(colIdx.slice(0, 4)), footRow = rowOf(colIdx.slice(-3).reverse());
  // Footnotes sit under a gap in the lower part of the column; the first
  // line under each such gap is read to see if it starts with a number.
  const footCand = [];
  {
    const ys = colIdx.map((i) => strips[i].yd), diffs = [];
    for (let k = 1; k < ys.length; k++) if (ys[k] - ys[k - 1] > 0.5 * strips[colIdx[k]].h) diffs.push(ys[k] - ys[k - 1]);
    const pitch = median(diffs) || 30, top = ys[0], bot = ys[ys.length - 1];
    for (let k = 1; k < ys.length; k++) {
      if (ys[k] - ys[k - 1] < 1.6 * pitch || ys[k] < top + 0.5 * (bot - top)) continue;
      // the first line after the gap, the one furthest left on its row
      const row = colIdx.slice(k).filter((i) => strips[i].yd - ys[k] < 0.5 * strips[i].h).sort((a, b) => strips[a].x0 - strips[b].x0);
      footCand.push({ i: row[0], y: ys[k - 1] + 0.5 * pitch });
    }
  }
  // a short piece of print near the top or the foot: a page number
  const narrow = (i) => strips[i].x1 - strips[i].x0 < 3.5 * strips[i].h;
  const pageCand = [...colIdx.slice(0, 6), ...colIdx.slice(-4)].filter(narrow);
  const edge = new Set([...byY.slice(0, 3), ...byY.slice(-2), ...topRow, ...footRow, ...footCand.map((f) => f.i), ...pageCand]);
  const lit = new Set(strips.map((st, i) => i).filter((i) => pieces[i].some((v) => v > t)));
  // Lines that look like headings are read too, for the outline: taller
  // print than the body, or a short line set apart from the text around it.
  const bodyH = median(strips.filter((st) => st.x1 - st.x0 > 15 * st.h).map((st) => st.h)) || median(strips.map((st) => st.h)) || 10;
  const wide = Math.max(...strips.map((st) => st.x1 - st.x0), 1);
  const headCand = new Set();
  byY.forEach((i, k) => {
    // a heading at the very top of a page (a new chapter) is an edge line too
    if (edge.has(i) && !(strips[i].h >= bodyH * 1.18 && strips[i].h <= bodyH * 3)) return;
    const st = strips[i], up = k > 0 ? st.yd - strips[byY[k - 1]].yd : 1e9, down = k + 1 < byY.length ? strips[byY[k + 1]].yd - st.yd : 1e9;
    const tall = st.h >= bodyH * 1.18 && st.h <= bodyH * 3;
    const apart = up >= bodyH * 2.2 && st.x1 - st.x0 < wide * 0.85 && down < bodyH * 3.5;
    // a line of text the detector cut in two (at the edge of a highlight) is not a heading
    const cut = strips.some((o) => o !== st && inCol(o) && !(o.x1 - o.x0 < 3.5 * o.h) && Math.abs(o.yd - st.yd) < 0.5 * st.h);
    if ((tall || apart) && !cut) headCand.add(i);
  });
  // headCand may hold highlighted lines too: a highlighted heading is a heading
  const todo = strips.map((st, i) => i).filter((i) => edge.has(i) || lit.has(i) || headCand.has(i)).slice(0, 80);
  const lines = [];
  for (let n = 0; n < todo.length; n++) {
    const st = strips[todo[n]];
    // with Google, a "line" it read nothing on is not print (a table top, a shadow)
    const seq = words ? (st.words ? lineLetters(st) : null) : await readStrip(S, P.norm, w, h, st);
    say("Reading", 0.15 + 0.8 * (n + 1) / todo.length);
    if (!seq || !seq.length) continue;
    lines.push({ ...st, chars: letterCells(P, w, h, st, seq), text: seq.map((c) => c.ch).join(""), cand: headCand.has(todo[n]), edge: edge.has(todo[n]), idx: todo[n], pc: pieces[todo[n]] });
  }
  tm.read = performance.now() - T0 - tm.ask - tm.colour - tm.detect;
  relabel(lines, t);
  // The page's own headings, for the outline. "3.2.3 Förarbeten" is a
  // level-3 heading by its numbering; otherwise by size.
  const heads = [];
  // only the page being read, not a sliver of the facing page at the side
  // "3.2" and "Politiska aktörer på statsnivå" are read as two pieces of
  // one row: put the number back in front of its heading.
  for (const num of [...lines]) {
    if (!/^\d{1,2}(?:\.\d{1,2}){0,3}\.?$/.test(num.text.trim()) || topRow.includes(num.idx) || pageCand.includes(num.idx)) continue;
    const right = lines.filter((o) => o !== num && o.x0 > num.x1 - 2 && o.x0 - num.x1 < 6 * bodyH && Math.abs(o.yd - num.yd) < 0.6 * Math.max(o.h, num.h) && o.x1 - o.x0 < wide * 0.85)
      .sort((a, b) => a.x0 - b.x0)[0];
    if (!right || !lines.includes(right)) continue;
    const merged = { ...right, x0: num.x0, h: Math.max(num.h, right.h), cand: num.cand || right.cand, text: `${num.text.trim()} ${right.text}`,
      chars: [...num.chars, { ch: " ", hl: 0, hue: null, conf: 1, px: new Float32Array(0) }, ...right.chars], numbered: true };
    lines.splice(lines.indexOf(num), 1);
    lines.splice(lines.indexOf(right), 1, merged);
  }
  // Footnotes: small print under a gap at the foot of the page, each
  // starting with its number. Nothing from there down is a note.
  let footY = Infinity;
  for (const f of footCand) {
    const first = lines.find((l) => l.idx === f.i);
    if (first && /^\d{1,3}\.?\s*\p{L}|^\d{1,3}\.\s+\S/u.test(tidy(first.text))) { footY = f.y; break; }
  }
  // (a sticky tab or a margin note starts out at the right edge, a line of the page doesn't)
  const body = (l) => inCol(l) && l.yd < footY && l.x0 < colR - 0.1 * (colR - colL);
  for (const l of lines) {
    if (!l.cand || !body(l)) continue;
    const text = tidy(l.text);
    const m = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+\p{Lu}/u.exec(text);
    const words = text.split(/\s+/).length;
    if (text.length < 3 || text.length > 90 || words > 12 || /[.,;:]$/.test(text) || !/^[\p{Lu}\p{N}§]/u.test(text)) continue;
    let level = 0;
    if (m) level = m[1].includes(".") ? Math.min(3, m[1].split(".").length) : l.h >= bodyH * 1.5 ? 1 : 2;
    else if (l.h >= bodyH * 1.18) level = l.h >= bodyH * 1.5 ? 1 : 2;
    else if (/^(kapitel|del|avsnitt|chapter|part)\s/i.test(text)) level = 1;
    else if (words <= 8 && !/\d$/.test(text)) level = 2;   // a short line set apart: a run-in heading
    if (!level) continue;
    const hd = { y: l.yd, text, level, line: l };
    heads.push(hd);
    // its words are never part of a passage, highlighted or not
    for (const ch of l.chars) ch.hl = 0;
    // a heading over two lines: the next line in the same size, close below
    const textX = l.numbered ? l.x0 + 3 * bodyH : l.x0;
    const next = lines.filter((o) => o !== l && body(o) && o.yd > l.yd && o.yd - l.yd < l.h * 2.2 && o.h >= l.h * 0.8 && o.x0 >= l.x0 - l.h
      && Math.abs(o.x0 - textX) < 4 * bodyH && o.x1 - o.x0 < wide * 0.85 && !/^\d/.test(o.text.trim()))
      .sort((a, b) => a.yd - b.yd)[0];
    const nt = next ? tidy(next.text) : "";
    if (next && !/[.,;:]$/.test(text) && nt.split(/\s+/).length <= 8 && !/[.,;:]$/.test(nt.replace(/\?$/, ""))) {
      hd.text = `${text} ${nt}`;
      for (const ch of next.chars) ch.hl = 0;
    }
  }
  heads.sort((a, b) => a.y - b.y);
  for (const hd of heads) delete hd.line;
  const ps = assemble(lines, body);

  // unsure words: the reader was not sure of at least one letter
  const pics = new Map();
  const picOf = async (line) => {
    if (!pics.has(line)) {
      const Ws = line.x1 - line.x0, H = Math.max(8, Math.round(2 * line.half));
      const img = new ImageData(Ws, H);
      for (let u = 0; u < Ws; u++) {
        const x = Math.min(w - 1, Math.max(0, Math.round(line.x0 + u))), yc = line.f(line.x0 + u) - line.half;
        for (let v = 0; v < H; v++) {
          const y = Math.min(h - 1, Math.max(0, Math.round(yc + v))), k = (y * w + x) * 4, o = (v * Ws + u) * 4;
          img.data[o] = px[k]; img.data[o + 1] = px[k + 1]; img.data[o + 2] = px[k + 2]; img.data[o + 3] = 255;
        }
      }
      const cv = new OffscreenCanvas(Ws, H);
      cv.getContext("2d").putImageData(img, 0, 0);
      pics.set(line, await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 }));
    }
    return pics.get(line);
  };
  // The running head at the top, without its page number: the chapter.
  // The first row of the page's column, which may be read in pieces
  // ("64" and "Konstitutionella aktörer"); a photo often shows the desk
  // above the page, so this is not simply the top of the picture.
  const rowText = (row) => lines.filter((l) => row.includes(l.idx)).sort((a, b) => a.x0 - b.x0).map((l) => tidy(l.text)).join(" ").trim();
  // the reader's least sure letter in the running head (small print on a
  // far-off photo comes out as "Konstirutionella aktóre")
  const headConf = Math.min(1, ...lines.filter((l) => topRow.includes(l.idx)).flatMap((l) => l.chars.filter((c) => /\p{L}/u.test(c.ch)).map((c) => c.conf)));
  const headRow = rowText(topRow), footText = rowText(footRow);
  let chapter = null, rowPage = null;
  if (headRow) {
    const t = headRow.replace(/^(?:\d{1,4}\s+)+|(?:\s+\d{1,4})+$/g, "").trim();
    if (t.length > 3 && t !== headRow && /\p{L}{3}/u.test(t) && headConf >= 0.6) chapter = t;
    const m = /(?:^|\s)(\d{1,4})$/.exec(headRow) || /^(\d{1,4})\s+\p{L}/u.exec(headRow);
    if (m && (/\d$/.test(headRow) || +m[1] >= 20)) rowPage = m[1];
  }
  if (!rowPage) {
    // "64" read on its own: the one beside a line of print on its row
    const near = (l) => {
      const o = lines.filter((x) => x !== l && inCol(x) && Math.abs(x.yd - l.yd) < 2 * l.h && !/^\d+$/.test(x.text.trim()));
      return Math.min(1e9, ...o.map((x) => Math.max(x.x0 - l.x1, l.x0 - x.x1)));
    };
    const nums = lines.filter((l) => pageCand.includes(l.idx) && l.x0 >= colL - 0.5 * l.h && l.x1 <= colR + 0.5 * l.h && /^\d{1,4}$/.test(l.text.trim())).sort((a, b) => near(a) - near(b));
    if (nums.length) rowPage = nums[0].text.trim();
    else if (/^\d{1,4}$/.test(footText)) rowPage = footText;
  }
  if (!chapter) {
    const top = lines.filter((l) => l.edge && l.y < h * 0.15).sort((a, b) => a.y - b.y)[0];
    if (top) {
      const t = tidy(top.text).replace(/^\d{1,4}\s+|\s+\d{1,4}$/g, "").trim();
      if (t.length > 3 && t !== tidy(top.text) && /\p{L}{3}/u.test(t)) chapter = t;
    }
  }

  const passages = [];
  for (const p of ps) {
    // a lone "O" or "6" is not a note
    if ((p.text.match(/\p{L}/gu) || []).length < 3 && !/§/.test(p.text)) continue;
    const unsure = p.words.filter((x) => x.conf < 0.6 && x.text.replace(/[^\p{L}]/gu, "").length > 1);
    const unsureAt = [];
    for (const u of unsure) unsureAt.push({ text: u.text, options: [], picture: await picOf(u.line), x0: u.x0, x1: u.x1 });
    passages.push({
      text: tidy(p.text), html: null, colour: p.colour || "yellow",
      uncertain: unsure.map((u) => u.text), unsureAt, isHeading: 0, y: p.words[0].line.yd,
      heading: (() => { const y = p.words[0].line.yd; const hd = heads.filter((x) => x.y < y - bodyH * 0.3).pop(); return hd ? { text: hd.text, level: hd.level } : null; })(),
    });
  }
  const page = rowPage || findPageNumber(lines.map((l) => ({ text: l.text, mid: l.y / s, conf: 90 })), h0);
  tm.total = performance.now() - T0;
  const out = { page, chapter, heads, passages, engine: words ? "google" : "new", cloudError, timings: tm, lines: lines.length, threshold: t };
  if (debug) out.debug = { headConf, col: [colL, colR], cs: colIdx.map((i) => [Math.round(strips[i].yd), Math.round(strips[i].x0), Math.round(strips[i].x1), Math.round(strips[i].h)]).join(' '), headRow, footText, footY, ps: ps.map((p) => ({ text: p.text, str: p.words.map((w) => Math.round(w.ang)), y: Math.round(p.words[0].line.yd), x: Math.round(p.words[0].x0 + p.words[0].line.x0) })), q: (() => { const v = Float64Array.from(pieces.flat()).sort(); return [0.5, 0.75, 0.9, 0.95, 0.98, 0.99].map((k) => +v[Math.floor((v.length - 1) * k)].toFixed(2)); })(), w, h, bodyH, colL, colR, lines: lines.map((l) => ({ y: Math.round(l.yd), x0: Math.round(l.x0), x1: Math.round(l.x1), h: +l.h.toFixed(1), hl: +(l.chars.reduce((a, c) => a + c.hl, 0) / Math.max(1, l.chars.length)).toFixed(2), cand: l.cand, edge: l.edge, pm: +median(l.pc).toFixed(1), p9: +(Float64Array.from(l.pc).sort()[Math.floor(l.pc.length * 0.9)] || 0).toFixed(1), text: l.text })) };
  return out;
}

export async function readPhotoNew(blob, opts = {}) {
  opts.onProgress && opts.onProgress({ stage: "Opening photo" });
  const { ctx, w, h } = await toCanvas(blob);
  return readCanvasNew(ctx, w, h, opts);
}
