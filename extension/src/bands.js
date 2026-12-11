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
  const minLen = pitch * 0.6, bridge = Math.round(pitch * 0.9 / c);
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

export async function readBands(img, w, h, { worker, minSat, pitch }) {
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
  let segs = [];
  for (const line of lines) {
    for (const seg of highlightsOn(img, w, h, line, minSat, pitch)) {
      const y = line.mid.at((seg.x0 + seg.x1) / 2);
      if (y < top || y > bottom || seg.x0 < minX || seg.x1 > maxX) continue;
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
      if (b.colour !== sg.colour || sg.x0 > b.x1 + pitch * 0.9 || sg.x1 < b.x0 - pitch * 0.9) return false;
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
      let text = "", conf = -1;
      for (const src of [orig, gentle]) {
        const blob = await strip(src, w, h, bd, pitch);
        if (readBands.debug) readBands.debug.push(blob);
        // One line of text; if the reader gives up on that (it sometimes
        // returns nothing next to a heavy pen line), try the other line modes.
        for (const mode of ["7", "13", "6"]) {
          if (mode !== "7") await worker.setParameters({ tessedit_pageseg_mode: mode });
          const { data } = await worker.recognize(blob);
          if (mode !== "7") await worker.setParameters({ tessedit_pageseg_mode: "7" });
          const t = tidy(data.text || "");
          if (t.replace(/[^\p{L}\p{N}]/gu, "").length < 2) continue;
          if (data.confidence > conf) { text = t; conf = data.confidence; }
          break;
        }
      }
      if (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2) continue;
      const y = bd.mid.at((bd.x0 + bd.x1) / 2);
      out.push({ text, colour: bd.colour, share: bd.share, conf, x0: bd.x0, x1: bd.x1,
        // nothing much printed before it on its line / after it: it starts / ends the line
        starts: inkColumns(img, w, h, bd.mid, left - pitch, bd.x0 - pitch * 0.25, pitch) < pitch * 1.2,
        ends: inkColumns(img, w, h, bd.mid, bd.x1 + pitch * 0.25, right + pitch, pitch) < pitch * 1.2,
        mid: rowOf(bd), h: pitch * 0.8,
        edge: [bd.x0, (bd.x0 + bd.x1) / 2, bd.x1].map((x) => [x, bd.mid.at(x) - pitch * 0.4, bd.mid.at(x) + pitch * 0.4]), y });
    }
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: "3" });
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
      && (prev.ends ?? prev.x1 > textRight - prev.h * 2.5) && (ln.starts ?? ln.x0 < textLeft + ln.h * 2.5);
    if (carries) {
      if (/[A-Za-zÅÄÖåäöÉé]-$/.test(cur.text) && /^[a-zåäöé]/.test(ln.text)) cur.text = cur.text.slice(0, -1) + ln.text;
      else cur.text += " " + ln.text;
      cur.confs.push(ln.conf);
    } else {
      cur = { text: ln.text, colour: ln.colour, confs: [ln.conf] };
      passages.push(cur);
    }
    prev = ln;
  }
  return passages.map((p) => ({ text: p.text, colour: p.colour, conf: p.confs.reduce((a, b) => a + b, 0) / p.confs.length }));
}
