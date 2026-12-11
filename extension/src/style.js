// Works out from the picture alone whether a word is bold, light (thin) or
// italic. Nothing is taken from fonts or files: only the pixels are used, the
// same way the pen will see a page.
//
//   Thickness: how wide the strokes of the letters are. Measured as
//     2 × ink area ÷ ink outline length, which is the average stroke width.
//     Clearly bigger or smaller type is scaled first, so a heading is not
//     called bold just for being big.
//   Slant: the word is leaned back by a few angles; the angle where the
//     letters' upright strokes line up best is its slant. Italic leans ~10–20°.
//
// A single word means little on its own, so every word is compared with the
// rest of the page: bold is clearly thicker than the page's usual text, light
// clearly thinner, italic clearly more slanted.

const ANGLES = [-6, -4, -2, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20];
const TANS = ANGLES.map((a) => Math.tan((a * Math.PI) / 180));

export const LIMITS = {
  bold: 1.18,      // stroke at least this many times the page's usual stroke
  light: 0.86,     // or at most this many times
  italic: 4,       // degrees more slanted than the page's usual text
};

// grey: Uint8Array of w*h brightness values (highlighter already removed).
export function measureWord(grey, w, box, lineH) {
  const x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(w, Math.ceil(box.x1));
  const y0 = Math.max(0, Math.floor(box.y0)), y1 = Math.ceil(box.y1);
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 4 || bh < 6) return null;

  // Paper brightness: a bright value inside the box (90th percentile).
  const hist = new Uint32Array(256);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[grey[y * w + x]]++;
  const total = bw * bh;
  let acc = 0, paper = 255;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.1) { paper = v; break; } }
  let dark = 0; acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { dark = v; break; } }
  if (paper - dark < 40) return null; // too faint to judge
  const t = (paper + dark) / 2;

  const ink = new Uint8Array(total);
  let area = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (grey[(y + y0) * w + x + x0] < t) { ink[y * bw + x] = 1; area++; }
  }
  if (area < 12) return null;

  let edge = 0;
  const xs = [], ys = [];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!ink[y * bw + x]) continue;
    xs.push(x); ys.push(y);
    if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1 ||
        !ink[y * bw + x - 1] || !ink[y * bw + x + 1] || !ink[(y - 1) * bw + x] || !ink[(y + 1) * bw + x]) edge++;
  }
  const stroke = (2 * area) / Math.max(1, edge);

  // Slant: lean the word back by each angle; the sharpest column profile wins.
  let best = 0, bestScore = -1;
  const width = bw + bh + 2;
  const cols = new Float64Array(width * 2);
  for (let k = 0; k < ANGLES.length; k++) {
    cols.fill(0);
    const tn = TANS[k];
    for (let i = 0; i < xs.length; i++) {
      const sx = Math.round(xs[i] + (ys[i] - bh) * tn) + width; // top moves left when tn > 0
      cols[sx]++;
    }
    let score = 0;
    for (let c = 0; c < cols.length; c++) score += cols[c] * cols[c];
    if (score > bestScore) { bestScore = score; best = ANGLES[k]; }
  }
  return { stroke, size: Math.max(8, lineH || bh), slant: best };
}

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

// words: [{ text, m: measureWord(...) }] for the whole page. Adds bold, light
// and italic to each word.
export function classifyWords(words) {
  const sample = words.filter((w) => w.m && w.text.replace(/[^\p{L}]/gu, "").length >= 3);
  // Type of a clearly different size (a heading, a footnote) is scaled to the
  // page's usual size before comparing; small differences in line height are
  // noise from the reader, so they are ignored.
  const mz = median(sample.map((w) => w.m.size));
  for (const w of words) {
    if (!w.m) continue;
    const z = w.m.size / mz;
    // Only bigger type is scaled down. Small type (footnotes) is compared as
    // it is: thin strokes don't shrink in step with the letters on screen.
    w.m.norm = z > 1.35 ? w.m.stroke / z : w.m.stroke;
  }
  const ms = median(sample.map((w) => w.m.norm));
  const ma = median(sample.map((w) => w.m.slant));
  if (ms == null || sample.length < 8) return; // too little text to compare
  // Each word is compared with the page's text of about the same size (so
  // footnotes are compared with footnotes), or with all of it if there is
  // too little of that size.
  const reference = (size) => {
    const near = sample.filter((x) => Math.abs(x.m.size / size - 1) <= 0.15);
    return near.length >= 8 ? median(near.map((x) => x.m.norm)) : ms;
  };
  for (const w of words) {
    if (!w.m) continue;
    const letters = w.text.replace(/[^\p{L}]/gu, "").length;
    if (letters < 2) continue; // single letters and numbers are too small to judge
    const r = w.m.norm / reference(w.m.size);
    w.bold = r >= LIMITS.bold;
    w.light = r <= LIMITS.light;
    w.italic = w.m.slant - ma >= LIMITS.italic;
  }
  // Short words between two styled words take their style ("in", "i", "och").
  for (let i = 1; i < words.length - 1; i++) {
    const a = words[i - 1], b = words[i], c = words[i + 1];
    if (b.text.replace(/[^\p{L}]/gu, "").length > 2) continue;
    for (const k of ["bold", "light", "italic"]) if (a[k] && c[k] && !b[k]) b[k] = true;
  }
}

export function greyOf(imageData) {
  const d = imageData.data;
  const g = new Uint8Array(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = Math.max(d[i], d[i + 1], d[i + 2]);
  return g;
}
