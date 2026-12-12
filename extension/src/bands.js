// Reads the highlights of a photo one highlighted line at a time, the way
// the pen does, instead of relying on the reader's layout of the whole page.
//
// Phone photos of books are hard for a whole-page reader: the page curves
// towards the spine, lines bend, and pen marks and margin notes break the
// layout up, so lines come back in pieces and out of order. A highlighted
// line, though, is easy to find by its colour. Each one is traced along its
// own curve, straightened into a level strip and read as a single line.
//
// Everything runs on this computer.

import { colourOf } from "./photo.js";

const BAND = 56;               // straightened band height in pixels

const COLOURS = ["yellow", "green", "pink", "orange", "blue"];
const isInk = (d, q) => Math.max(d[q], d[q + 1], d[q + 2]) < 150;

// The lines of print, followed along their curve. In narrow upright strips
// across the page, the rows with the most ink are the middles of the lines;
// these are joined strip to strip into curves.
function traceLines(img, w, h, pitch) {
  const d = img.data;
  const S = Math.max(12, Math.round(pitch * 1.2)), stepX = S >> 1;
  const sm = Math.max(1, Math.round(pitch * 0.2));
  const peaksAt = [];
  for (let x0 = 0; x0 + S <= w; x0 += stepX) {
    const prof = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      let n = 0;
      for (let x = x0; x < x0 + S; x += 2) if (isInk(d, (y * w + x) * 4)) n++;
      prof[y] = n;
    }
    const smooth = new Float32Array(h);
    let acc = 0;
    for (let y = 0; y < h; y++) {
      acc += prof[y] - (y - 2 * sm - 1 >= 0 ? prof[y - 2 * sm - 1] : 0);
      if (y - sm >= 0) smooth[y - sm] = acc;
    }
    let mx = 0; for (const v of smooth) mx = Math.max(mx, v);
    const peaks = [];
    const sep = Math.round(pitch * 0.55);
    for (let y = 1; y < h - 1; y++) {
      const v = smooth[y];
      if (v < mx * 0.15 || v < smooth[y - 1] || v < smooth[y + 1]) continue;
      let top = true;
      for (let k = Math.max(0, y - sep); k <= Math.min(h - 1, y + sep); k++) if (smooth[k] > v) { top = false; break; }
      if (top && (!peaks.length || y - peaks[peaks.length - 1] >= sep)) peaks.push(y);
    }
    peaksAt.push({ x: x0 + S / 2, peaks });
  }
  const lines = [], open = [];
  for (const { x, peaks } of peaksAt) {
    const taken = new Set();
    for (const ln of open) {
      const n = ln.pts.length, last = ln.pts[n - 1];
      const back = ln.pts[Math.max(0, n - 5)];
      const slope = n >= 2 ? (last.y - back.y) / Math.max(1, last.x - back.x) : 0;
      const want = last.y + slope * (x - last.x);
      let best = -1, bd = pitch * 0.3;
      peaks.forEach((y, i) => { if (!taken.has(i) && Math.abs(y - want) < bd) { bd = Math.abs(y - want); best = i; } });
      if (best >= 0) { taken.add(best); ln.pts.push({ x, y: peaks[best] }); }
    }
    peaks.forEach((y, i) => { if (!taken.has(i)) { const ln = { pts: [{ x, y }] }; open.push(ln); lines.push(ln); } });
    for (let i = open.length - 1; i >= 0; i--) if (x - open[i].pts[open[i].pts.length - 1].x > stepX * 2.5) open.splice(i, 1);
  }
  return lines
    .filter((ln) => ln.pts.length >= 3)
    .map((ln) => ({
      x0: ln.pts[0].x - S / 2, x1: ln.pts[ln.pts.length - 1].x + S / 2,
      mid: polyline(ln.pts),
    }));
}

function lineSpacing(lines, w, guess) {
  const steps = [];
  for (const x of [w * 0.3, w * 0.45, w * 0.6, w * 0.75]) {
    const ys = lines.filter((l) => l.x0 <= x && l.x1 >= x && l.x1 - l.x0 > guess * 6).map((l) => l.mid.at(x)).sort((a, b) => a - b);
    for (let i = 1; i < ys.length; i++) { const d = ys[i] - ys[i - 1]; if (d > guess * 0.6 && d < guess * 2) steps.push(d); }
  }
  if (steps.length < 5) return null;
  steps.sort((a, b) => a - b);
  return steps[steps.length >> 1];
}

// The highlighted stretches along one line of print: [{ colour, x0, x1 }].
function highlightsOn(img, w, h, line, minSat, pitch) {
  const d = img.data;
  const half = Math.round(pitch * 0.4), c = 2;
  const x0 = Math.max(0, Math.round(line.x0)), x1 = Math.min(w - 1, Math.round(line.x1));
  const n = Math.floor((x1 - x0) / c) + 1;
  const paper = new Float32Array(n);
  const col = COLOURS.map(() => new Float32Array(n));
  for (let k = 0; k < n; k++) {
    const x = x0 + k * c, m = Math.round(line.mid.at(x));
    for (let y = Math.max(0, m - half); y <= Math.min(h - 1, m + half); y += 2) {
      const q = (y * w + x) * 4;
      if (Math.max(d[q], d[q + 1], d[q + 2]) < 130) continue;
      paper[k]++;
      const ci = COLOURS.indexOf(colourOf(d[q], d[q + 1], d[q + 2], minSat));
      if (ci >= 0) col[ci][k]++;
    }
  }
  // Average along the line over half a line height, so letters' holes fill in.
  const r = Math.max(1, Math.round(pitch * 0.25 / c));
  const pre = (arr) => { const p = new Float32Array(n + 1); for (let k = 0; k < n; k++) p[k + 1] = p[k] + arr[k]; return p; };
  const pp = pre(paper), pc = col.map(pre);
  const tag = new Int8Array(n).fill(-1);
  const shr = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const lo = Math.max(0, k - r), hi = Math.min(n, k + r + 1);
    const tot = pp[hi] - pp[lo];
    if (tot < (hi - lo) * 3) continue;
    let best = -1, bv = 0;
    pc.forEach((p, ci) => { const v = p[hi] - p[lo]; if (v > bv) { bv = v; best = ci; } });
    // Most of the paper coloured, and a fair share of the whole window too
    // (a thin pen line under the text is only a sliver of it).
    if (bv / tot > 0.4 && bv / ((hi - lo) * (half + 1)) > 0.25) { tag[k] = best; shr[k] = bv / tot; }
  }
  const segs = [];
  // A gap of up to about two letters' height is bridged: on a page coloured
  // with a light hand the colour thins out over a word or two.
  const minLen = pitch * 0.6, bridge = Math.round(pitch * 2.2 / c);
  for (let k = 0; k < n; ) {
    if (tag[k] < 0) { k++; continue; }
    const ci = tag[k];
    let e = k, gap = 0;
    for (let j = k + 1; j < n; j++) {
      if (tag[j] === ci) { e = j; gap = 0; }
      else if (++gap > bridge) break;
    }
    let sh = 0, m = 0;
    for (let j = k; j <= e; j++) if (tag[j] === ci) { sh += shr[j]; m++; }
    if ((e - k) * c >= minLen) segs.push({ colour: COLOURS[ci], x0: x0 + k * c, x1: x0 + e * c, share: sh / m });
    k = e + 1;
  }
  return segs;
}

const sample = (d, w, h, x, y) => {
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return 240;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const v = (xx, yy) => { const i = (yy * w + xx) * 4; return Math.max(d[i], d[i + 1], d[i + 2]); };
  return (v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx) * (1 - fy) + (v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx) * fy;
};

// A curve through traced points: smoothed a little, joined by straight
// pieces, carried on straight past the ends.
function polyline(pts) {
  const n = pts.length;
  const ys = pts.map((_, i) => {
    let s = 0, k = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 1); j++) { s += pts[j].y; k++; }
    return s / k;
  });
  const xs = pts.map((p) => p.x);
  return {
    at(x) {
      if (n === 1) return ys[0];
      let i = 0;
      if (x <= xs[0]) i = 0;
      else if (x >= xs[n - 1]) i = n - 2;
      else { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; } i = lo; }
      const a = (x - xs[i]) / Math.max(1, xs[i + 1] - xs[i]);
      return ys[i] + (ys[i + 1] - ys[i]) * a;
    },
  };
}

// The line through the band, straightened into a level grey strip. The
// middle of the band is followed along its curve; the strip is a fixed line
// height tall around it, so tall letters and descenders are kept whole.
async function strip(img, w, h, bd, pitch) {
  const d = img.data;
  const mid = bd.mid;
  const half = pitch * 0.62;
  const OUT = Math.round(BAND * 2);
  const scale = (2 * half) / OUT;           // picture pixels per strip pixel
  const margin = pitch * 0.2;               // colour often stops just short of the first and last letter
  const x0 = bd.x0 - margin, x1 = bd.x1 + margin;
  const ow = Math.max(8, Math.round((x1 - x0) / scale));
  const c = new OffscreenCanvas(ow, OUT);
  const ctx = c.getContext("2d");
  const im = ctx.createImageData(ow, OUT);
  const col = new Float32Array(OUT);
  for (let u = 0; u < ow; u++) {
    const x = x0 + u * scale, m = mid.at(x);
    // across the line, not straight down, where the line slopes
    const slope = (mid.at(x + 4) - mid.at(x - 4)) / 8;
    const nx = -slope / Math.hypot(1, slope), ny = 1 / Math.hypot(1, slope);
    for (let v = 0; v < OUT; v++) { const t = -half + v * scale; col[v] = sample(d, w, h, x + nx * t, m + ny * t); }
    const sorted = [...col].sort((p, q) => p - q);
    const paper = Math.max(60, sorted[Math.floor(OUT * 0.85)]);
    for (let v = 0; v < OUT; v++) {
      let g = Math.min(255, (col[v] / paper) * 255);
      if (g < 90) g = Math.max(0, g - 25);
      const i = (v * ow + u) * 4;
      im.data[i] = im.data[i + 1] = im.data[i + 2] = g;
      im.data[i + 3] = 255;
    }
  }
  ctx.putImageData(im, 0, 0);
  return c.convertToBlob({ type: "image/png" });
}

const tidy = (t) => t
  .replace(/\s+/g, " ")
  .trim()
  .replace(/^[^\p{L}\p{N}(]+/u, "")              // bits of the letter before the highlight
  .replace(/([.,;:!?])[^\p{L}\p{N}\s)\]]+$/u, "$1")          // a footnote number after the last word
  .replace(/(\p{L})[!'’"”](?=\s|$)/gu, "$1")    // footnote numbers read as marks
  .replace(/\s+([,.;:!?)\]»”’])/g, "$1")
  .replace(/([(\[«“])\s+/g, "$1")
  .replace(/[|]/g, "")
  .replace(/\$/g, "§")                          // the reader takes § for $ (no $ in law books)
  .replace(/([.!?)])['‘’"”®©™°¹²³⁴⁵⁶⁷⁸⁹⁰*]+(?=\s|$)/g, "$1") // a footnote number after a sentence
  .replace(/\s{2,}/g, " ")
  .replace(/-[\s\-–—~]+$/, "-")
  .trim()
  .replace(/([.,;:!?])[^\p{L}\p{N}\s)\]]+$/u, "$1");

// Highlighted lines of a page: [{ text, colour, conf, x0, x1, mid, h }],
// top to bottom. img: the evened-out colour picture; lineH: usual line height.
// Pen lines drawn under or through the print (long, thin, roughly level
// strokes) are painted over with paper, so they neither look like a line of
// print nor get read as letters. Letters never have long level runs of ink.
function withoutPenLines(img, w, h, pitch, gentle = false) {
  const out = new ImageData(new Uint8ClampedArray(img.data), w, h);
  const d = out.data, src = img.data;
  const long = Math.max(10, Math.round(pitch * (gentle ? 0.5 : 0.38)));
  for (let y = 0; y < h; y++) {
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const ink = x < w && isInk(src, (y * w + x) * 4);
      if (ink && start < 0) start = x;
      if (!ink && start >= 0) {
        if (x - start >= long) {
          // only if thin: little ink a few pixels above and below the run
          let thin = 0, all = 0;
          for (let k = start; k < x; k += 3) {
            let v = 0;
            for (let dy = -5; dy <= 5; dy++) { const yy = y + dy; if (yy >= 0 && yy < h && isInk(src, (yy * w + k) * 4)) v++; }
            all++;
            if (gentle ? v <= 5 : v <= 6) thin++;
          }
          if (thin >= all * (gentle ? 0.8 : 0.5)) {
            for (let k = start; k < x; k++) for (let dy = -1; dy <= 1; dy++) {
              const yy = y + dy;
              if (yy < 0 || yy >= h) continue;
              const q = (yy * w + k) * 4;
              d[q] = d[q + 1] = d[q + 2] = 235;
            }
          }
        }
        start = -1;
      }
    }
  }
  return out;
}

// How many columns along a line, between xa and xb, have print in them.
function inkColumns(img, w, h, mid, xa, xb, pitch) {
  const d = img.data, half = Math.round(pitch * 0.3);
  let n = 0;
  for (let x = Math.max(0, Math.round(xa)); x < Math.min(w, Math.round(xb)); x += 2) {
    const m = Math.round(mid.at(x));
    for (let y = Math.max(0, m - half); y <= Math.min(h - 1, m + half); y += 2) {
      if (isInk(d, (y * w + x) * 4)) { n += 2; break; }
    }
  }
  return n;
}

// Line spacing straight from the picture: the row-by-row amount of ink in a
// few narrow upright strips repeats once per line; the best repeat wins.
function inkPitch(img, w, h) {
  const d = img.data;
  const score = new Float64Array(Math.floor(h / 6));
  for (const fx of [0.35, 0.5, 0.65]) {
    const x0 = Math.round(w * fx), x1 = Math.min(w, x0 + Math.round(w * 0.06));
    const prof = new Float32Array(h);
    for (let y = 0; y < h; y++) { let n = 0; for (let x = x0; x < x1; x += 2) if (isInk(d, (y * w + x) * 4)) n++; prof[y] = n; }
    let mean = 0; for (const v of prof) mean += v; mean /= h;
    for (let lag = 12; lag < score.length; lag++) {
      let s = 0;
      for (let y = 0; y + lag < h; y += 2) s += (prof[y] - mean) * (prof[y + lag] - mean);
      score[lag] += s;
    }
  }
  // the first strong peak (later ones are its multiples)
  let best = 0;
  for (let lag = 13; lag < score.length - 1; lag++) if (score[lag] > score[best] || best === 0) if (score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1]) best = best && score[lag] < score[best] ? best : lag;
  let mx = 0; for (let lag = 12; lag < score.length; lag++) mx = Math.max(mx, score[lag]);
  for (let lag = 13; lag < score.length - 1; lag++) {
    if (score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1] && score[lag] > mx * 0.6) return lag;
  }
  return best || null;
}

export async function readBands(img, w, h, { worker, minSat, pitch, vocab }) {
  pitch = inkPitch(img, w, h) || pitch;
  if (!pitch || !isFinite(pitch)) return [];
  const orig = img;
  const gentle = withoutPenLines(img, w, h, pitch, true); // for reading
  img = withoutPenLines(img, w, h, pitch);                // for finding the lines
  let lines = traceLines(img, w, h, pitch);
  // The reader's line spacing is only a first guess (it breaks lines up on
  // curved pages): measure it from the traced lines and trace again if off.
  const measured = lineSpacing(lines, w, pitch);
  if (measured && Math.abs(measured - pitch) > pitch * 0.12) {
    pitch = measured;
    lines = traceLines(img, w, h, pitch);
  }
  if (readBands.debug) {
    const c = new OffscreenCanvas(w, h); c.getContext("2d").putImageData(img, 0, 0);
    readBands.debugImg = await c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    readBands.debugLines = lines.map((l) => { const pts = []; for (let x = l.x0; x <= l.x1; x += 20) pts.push([x, l.mid.at(x)]); return pts; });
    readBands.debugPitch = pitch;
  }
  // The body of the page: where the long lines are. Short "lines" outside it
  // are margin notes, sticky tabs, the next page or the desk.
  const longest = Math.max(0, ...lines.map((l) => l.x1 - l.x0));
  const body = lines.filter((l) => l.x1 - l.x0 >= longest * 0.6);
  const yOf = (l) => l.mid.at((l.x0 + l.x1) / 2);
  const top = Math.min(...body.map(yOf)) - pitch, bottom = Math.max(...body.map(yOf)) + pitch;
  const med = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
  const left = med(body.map((l) => l.x0)) - pitch, right = med(body.map((l) => l.x1)) + pitch;
  const minX = Math.min(...body.map((l) => l.x0)) - pitch, maxX = Math.max(...body.map((l) => l.x1)) + pitch;
  // Where a band sits, measured at the middle of the page: through the long
  // line of print nearest to it (a short band on a curved edge would
  // otherwise seem higher or lower than it is).
  const rowOf = (bd) => {
    const xc = (bd.x0 + bd.x1) / 2, y = bd.mid.at(xc);
    let best = null, bdist = Infinity;
    for (const l of body) {
      if (xc < l.x0 - pitch || xc > l.x1 + pitch) continue;
      const dd = Math.abs(l.mid.at(xc) - y);
      if (dd < bdist) { bdist = dd; best = l; }
    }
    return best ? best.mid.at(w / 2) + (y - best.mid.at(xc)) : y;
  };
  // Footnotes: below the last clear gap in the lower part of the page, the
  // lines sit closer together (smaller type). They are left out.
  let footTop = Infinity;
  {
    const ys = body.map(yOf).sort((a, b) => a - b);
    for (let i = ys.length - 1; i > 0; i--) {
      if (ys[i] < h * 0.6) break;
      const gap = ys[i] - ys[i - 1];
      const below = ys.slice(i);
      const steps = below.slice(1).map((y, k) => y - below[k]);
      const tight = steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length < pitch * 0.92 : true;
      if (gap > pitch * 1.6 && below.length <= 8 && tight) { footTop = ys[i] - pitch * 0.5; break; }
    }
  }
    let segs = [];
  for (const line of lines) {
    for (const seg of highlightsOn(img, w, h, line, minSat, pitch)) {
      const y = line.mid.at((seg.x0 + seg.x1) / 2);
      if (y < top || y > bottom || y > footTop || seg.x0 < minX || seg.x1 > maxX) continue;
      if (seg.share < 0.55) continue; // a faint tint, not a highlighter
      segs.push({ ...seg, mid: line.mid, y, lx0: line.x0, lx1: line.x1 });
    }
  }
  // A line of print can be traced twice (or broken in two): the same
  // highlight then turns up twice, or in two halves. Keep one, join halves.
  segs.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0));
  const bands = [];
  for (const sg of segs) {
    const same = bands.find((b) => {
      if (b.colour !== sg.colour || sg.x0 > b.x1 + pitch * 2.2 || sg.x1 < b.x0 - pitch * 2.2) return false;
      // compare heights where the two meet or overlap
      let xa, xb;
      if (sg.x0 >= b.x1) { xa = b.x1; xb = sg.x0; }
      else if (sg.x1 <= b.x0) { xa = b.x0; xb = sg.x1; }
      else { xa = xb = (Math.max(b.x0, sg.x0) + Math.min(b.x1, sg.x1)) / 2; }
      const dy = Math.abs(b.mid.at(xa) - sg.mid.at(xb));
      return dy < pitch * 0.45;
    });
    if (same) {
      if (sg.x1 > same.x1) same.parts.push({ x0: same.x1, x1: sg.x1, mid: sg.mid });
      if (sg.x0 < same.x0) same.parts.push({ x0: sg.x0, x1: same.x0, mid: sg.mid });
      same.x0 = Math.min(same.x0, sg.x0); same.x1 = Math.max(same.x1, sg.x1);
    } else bands.push({ ...sg, parts: [{ x0: sg.x0, x1: sg.x1, mid: sg.mid }] });
  }
  // One curve per band, made of its parts, each used over its own stretch.
  for (const b of bands) {
    const parts = b.parts;
    b.mid = { at: (x) => {
      let p = parts.find((q) => x >= q.x0 && x <= q.x1);
      if (!p) p = parts.reduce((m, q) => (Math.min(Math.abs(x - q.x0), Math.abs(x - q.x1)) < Math.min(Math.abs(x - m.x0), Math.abs(x - m.x1)) ? q : m));
      return p.mid.at(x);
    } };
  }
  const out = [];
  await worker.setParameters({ tessedit_pageseg_mode: "7" });
  try {
    for (const bd of bands) {
      // Read it as photographed and with pen lines painted out; keep the
      // reading the reader is surer of.
      const readings = [];
      let picture = null; // the line as photographed, kept so an unsure word can be shown
      for (const src of [orig, gentle]) {
        const blob = await strip(src, w, h, bd, pitch);
        if (!picture) picture = blob;
        if (readBands.debug) readBands.debug.push(blob);
        // One line of text; if the reader gives up on that (it sometimes
        // returns nothing next to a heavy pen line), try the other line modes.
        for (const mode of ["7", "13", "6"]) {
          if (mode !== "7") await worker.setParameters({ tessedit_pageseg_mode: mode });
          const { data } = await worker.recognize(blob, {}, { text: true, blocks: true });
          if (mode !== "7") await worker.setParameters({ tessedit_pageseg_mode: "7" });
          const t = tidy(data.text || "");
          if (t.replace(/[^\p{L}\p{N}]/gu, "").length < 2) continue;
          readings.push({ conf: data.confidence, words: wordsOf(data) });
          break;
        }
      }
      if (!readings.length) continue;
      // Word by word, keep whichever of the two readings is surer of it (a
      // pen line through one word spoils that word, not the whole line),
      // then mend words the reader is unsure of from the rest of the page.
      readings.sort((a, b) => b.conf - a.conf);
      let words = readings.length > 1 ? mergeReadings(readings[0], readings[1]) : readings[0].words;
      const text = tidy(words.map((x) => x.text).join(" "));
      const conf = readings[0].conf;
      if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) continue;
      const y = bd.mid.at((bd.x0 + bd.x1) / 2);
      out.push({ text, colour: bd.colour, share: bd.share, conf, words, picture, x0: bd.x0, x1: bd.x1,
        // nothing much printed before it on its line / after it: it starts / ends the line
        starts: inkColumns(img, w, h, bd.mid, left - pitch, bd.x0 - pitch * 0.25, pitch) < pitch * 1.8,
        ends: inkColumns(img, w, h, bd.mid, bd.x1 + pitch * 0.25, right + pitch, pitch) < pitch * 1.8,
        mid: rowOf(bd), h: pitch * 0.8,
        edge: [bd.x0, (bd.x0 + bd.x1) / 2, bd.x1].map((x) => [x, bd.mid.at(x) - pitch * 0.4, bd.mid.at(x) + pitch * 0.4]), y });
    }
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: "3" });
  }
  // Mend unsure words from the page's own confident words (the whole-page
  // reading and the other highlighted lines).
  const known = new Map(vocab || []);
  // (not the first and last word of a highlight: those are often cut short)
  for (const [k, n] of pageVocab(out.flatMap((l) => l.words.slice(1, -1)))) known.set(k, (known.get(k) || 0) + n);
  for (const k of [...known.keys()]) {
    // "ömande" next to "dömande" is a cut-off word, not a word
    for (const j of known.keys()) if (j.length === k.length + 1 && j.endsWith(k)) { known.delete(k); break; }
  }
  for (const l of out) {
    const words = mendWords(l.words, known);
    l.text = tidy(words.map((x) => x.text).join(" "));
    l.unsure = words.filter((x) => x.conf < 72 && !x.mended).map((x) => tidy(x.text)).filter((t) => t.length > 1);
    // Where each unsure word is in the line's picture, and what else it
    // could be: the other reading, and the page's own nearest words.
    l.unsureAt = words.filter((x) => x.conf < 72 && !x.mended && tidy(x.text).length > 1).map((x) => ({
      text: tidy(x.text), x0: x.x0, x1: x.x1,
      options: [...new Set([x.alt ? tidy(x.alt) : null, ...nearest(x.text, known)].filter((o) => o && o !== tidy(x.text)))].slice(0, 3),
    }));
    delete l.words;
  }
  out.sort((a, b) => (Math.abs(a.mid - b.mid) < a.h * 0.6 ? a.x0 - b.x0 : a.mid - b.mid));
  out.left = left + pitch; out.right = right - pitch; // where the lines of print start and end
  // The top and bottom lines of print, read whole: the page number is
  // usually there, in a running head or at the foot.
  out.edges = [];
  const byRow = [...body].sort((a, b) => yOf(a) - yOf(b));
  // a running head is shorter than the text lines and sits just above them
  const head = byRow[0] && lines
    .filter((l) => yOf(l) < yOf(byRow[0]) - pitch * 0.6 && yOf(l) > yOf(byRow[0]) - pitch * 3 && l.x1 - l.x0 > longest * 0.25)
    .sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0];
  for (const l of [head, byRow[0], byRow[byRow.length - 1]]) {
    if (!l) continue;
    try {
      const blob = await strip(orig, w, h, { x0: Math.max(0, l.x0 - pitch * 3), x1: Math.min(w - 1, l.x1 + pitch * 3), mid: l.mid }, pitch);
      const { data } = await worker.recognize(blob);
      out.edges.push({ text: tidy(data.text || ""), top: l !== byRow[byRow.length - 1] });
    } catch { /* not needed */ }
  }
  return out;
}

// Highlighted lines into passages: a passage carries on onto the next line
// when it ran to the end of its line and the next one starts at the line's
// beginning, in the same colour ("konsti-" + "tutionella" is joined up).
export function bandPassages(lines, textLeft, textRight) {
  const passages = [];
  let cur = null, prev = null;
  for (const ln of lines) {
    const nextLine = prev && ln.mid - prev.mid > prev.h * 0.6 && ln.mid - prev.mid < prev.h * 3.2;
    const carries = cur && prev && cur.colour === ln.colour && nextLine
      && (prev.ends ?? prev.x1 > textRight - prev.h * 2.5) && (ln.starts ?? ln.x0 < textLeft + ln.h * 2.5)
      && !ln.head && !prev.head;
    if (ln.head && cur && cur.head === ln.head) { prev = ln; continue; } // the rest of the same heading
    if (carries) {
      if (/[A-Za-zÅÄÖåäöÉé]-$/.test(cur.text) && /^[a-zåäöé]/.test(ln.text)) cur.text = cur.text.slice(0, -1) + ln.text;
      else cur.text += " " + ln.text;
      cur.confs.push(ln.conf);
      cur.unsure.push(...(ln.unsure || []));
      cur.unsureAt.push(...(ln.unsureAt || []).map((u) => ({ ...u, picture: ln.picture })));
    } else {
      cur = { text: ln.text, colour: ln.colour, confs: [ln.conf], unsure: [...(ln.unsure || [])], y: ln.mid, head: ln.head || null,
        unsureAt: (ln.unsureAt || []).map((u) => ({ ...u, picture: ln.picture })) };
      passages.push(cur);
    }
    prev = ln;
  }
  return passages.map((p) => ({ text: p.text, colour: p.colour, unsure: p.unsure, unsureAt: p.unsureAt, y: p.y, head: p.head, conf: p.confs.reduce((a, b) => a + b, 0) / p.confs.length }));
}

// ---------- word by word ----------

// The words of a reading with how sure the reader is of each.
function wordsOf(data) {
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    for (const wd of l.words || []) {
      const t = (wd.text || "").trim();
      if (t) out.push({ text: t, conf: wd.confidence, x0: wd.bbox ? wd.bbox.x0 : null, x1: wd.bbox ? wd.bbox.x1 : null });
    }
  }
  if (!out.length) for (const t of (data.text || "").split(/\s+/)) if (t) out.push({ text: t, conf: data.confidence });
  return out;
}

const core = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// Two readings of the same line, lined up on the words they agree on. Where
// they differ, the same number of words on each side are compared one by
// one; otherwise the stretch the reader was surer of wins.
export function mergeReadings(a, b) {
  const A = a.words, B = b.words, n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i][j] = core(A[i].text) && core(A[i].text) === core(B[j].text) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x.conf, 0) / xs.length : -1);
  let ga = [], gb = [];
  const flush = () => {
    if (ga.length === gb.length) ga.forEach((x, k) => {
      const [win, lose] = x.conf >= gb[k].conf ? [x, gb[k]] : [gb[k], x];
      out.push(core(lose.text) && core(lose.text) !== core(win.text) ? { ...win, alt: lose.text } : win);
    });
    else out.push(...(mean(ga) >= mean(gb) ? ga : gb));
    ga = []; gb = [];
  };
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && core(A[i].text) && core(A[i].text) === core(B[j].text)) {
      flush();
      out.push(A[i].conf >= B[j].conf ? A[i] : { ...B[j], conf: Math.max(A[i].conf, B[j].conf) });
      i++; j++;
    } else if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) ga.push(A[i++]);
    else gb.push(B[j++]);
  }
  flush();
  return out;
}

// o for ö, a for å or ä: the reader's commonest slip on Swedish print, so it
// counts half.
const BASE = { "å": "a", "ä": "a", "ö": "o", "é": "e", "ü": "u" };
const swap = (x, y) => (x === y ? 0 : (BASE[x] || x) === (BASE[y] || y) ? 0.5 : 1);

function distance(a, b) {
  const m = b.length;
  let prev = Array.from({ length: m + 1 }, (_, k) => k), cur = new Array(m + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let k = 1; k <= m; k++) cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + swap(a[i - 1], b[k - 1]));
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

// The page's own words, read with confidence elsewhere on it: a word the
// reader is unsure of that is one or two letters away from one of them (and
// from no other) is taken to be that word. Endings are never changed, since
// "makten" and "makter" are both real words; and a word is never made up.
export function pageVocab(words) {
  const v = new Map();
  for (const wd of words) {
    if ((wd.conf ?? 0) < 85) continue;
    const t = wd.text.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
    if (t.length < 5 || /[^\p{L}]/u.test(t)) continue;
    const k = t.toLowerCase();
    v.set(k, (v.get(k) || 0) + 1);
  }
  return v;
}

export function mendWords(words, vocab) {
  return words.map((wd, idx) => {
    const m = /^([^\p{L}]*)(\p{L}[\p{L}\p{N}]*\p{L})([^\p{L}]*)$/u.exec(wd.text);
    if (!m) return wd;
    const word = m[2], low = word.toLowerCase();
    if (low.length < 4 || vocab.has(low)) return wd;
    // The first word of a highlight often loses its first letter (the
    // colour starts just after it): "ömande" for "dömande".
    if (idx === 0) {
      const whole = [...vocab.keys()].filter((k) => k.length === low.length + 1 && k.endsWith(low));
      if (whole.length === 1) return { ...wd, text: m[1] + whole[0] + m[3], mended: true };
    }
    // The first word of a highlight is the one most often damaged (by the
    // edge of the colour), so it is checked even when the reader is sure.
    if ((wd.conf >= 80 && (idx !== 0 || low.length < 6)) || low.length < 5) return wd;
    const limit = low.length >= 8 ? 2 : low.length >= 6 ? 1.5 : 1;
    let best = null, bd = Infinity, tie = false;
    for (const k of vocab.keys()) {
      if (Math.abs(k.length - low.length) > limit) continue;
      const d = distance(low, k);
      if (d < bd) { best = k; bd = d; tie = false; } else if (d === bd && k !== best) tie = true;
    }
    if (!best || bd > limit || tie) return wd;
    // only a difference in the last two letters: an ending, leave it
    let p = 0;
    while (p < low.length && p < best.length && low[p] === best[p]) p++;
    if (p >= Math.min(low.length, best.length) - 2) return wd;
    const fixed = word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase()
      ? best[0].toUpperCase() + best.slice(1) : best;
    return { ...wd, text: m[1] + fixed + m[3], mended: true };
  });
}

// The page's words closest to w (for suggestions), nearest first.
function nearest(w, vocab) {
  const low = core(w);
  if (low.length < 3) return [];
  const c = [];
  for (const k of vocab.keys()) {
    if (Math.abs(k.length - low.length) > 2) continue;
    const d = distance(low, k);
    if (d <= Math.max(1, Math.round(low.length / 4))) c.push([d, k]);
  }
  c.sort((a, b) => a[0] - b[0]);
  const cap = /^\p{Lu}/u.test(w);
  return c.slice(0, 2).map(([, k]) => (cap ? k[0].toUpperCase() + k.slice(1) : k));
}
