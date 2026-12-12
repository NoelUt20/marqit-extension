// Reads the highlighted text from a photo of a page.
//
// Everything happens on this computer: the text recognition engine (Tesseract)
// ships inside the extension, so the photo never leaves the browser.
//
// How it works:
//   1. The photo is turned grey in a way that makes highlighter ink as light as
//      the paper (each pixel becomes its brightest colour channel). Printed text
//      stays dark, so the engine reads highlighted words as easily as the rest.
//   2. The engine reads the whole page and says where every word is.
//   3. Each word is checked against the original colour photo: if most of the
//      paper behind it is highlighter colour, it was highlighted.
//   4. Highlighted words next to each other become one passage. A gap of
//      unhighlighted words, or a change of colour, starts a new passage.
//   5. A lone number at the very top or bottom of the page is the page number.
//
// The pen will later send pictures through the same steps.

import Tesseract from "../lib/tesseract/tesseract.esm.min.js";

const { createWorker } = Tesseract;
import { measureWord, classifyWords, greyOf } from "./style.js";
import { findHeadings } from "./format.js";
import { readBands, bandPassages, pageVocab } from "./bands.js";

const MAX_SIDE = 2600;          // big phone photos are scaled down to this
const HIGHLIGHT_SHARE = 0.4;    // share of the paper behind a word that must be coloured
const EDGE = 0.12;              // top/bottom share of the page searched for the page number

let workerPromise = null;
let workerLang = null;

// Inside the extension the reader's files come from the extension; on the
// phone app (app/) they come from the same web site, next to this file.
const inExtension = typeof chrome !== "undefined" && !!(chrome.runtime && chrome.runtime.getURL);

function lib(path) {
  return inExtension
    ? chrome.runtime.getURL(`lib/tesseract/${path}`)
    : new URL(`../lib/tesseract/${path}`, import.meta.url).href;
}

export async function getWorker(lang, onProgress) {
  if (workerPromise && workerLang === lang) return workerPromise;
  if (workerPromise) { (await workerPromise).terminate(); }
  workerLang = lang;
  workerPromise = createWorker(lang, 1, {
    workerPath: lib("worker.min.js"),
    corePath: lib("tesseract-core-simd-lstm.wasm.js"),
    langPath: lib("lang"),
    gzip: true,
    // In the extension the language files are already inside it; on the
    // phone the browser keeps them after the first visit.
    cacheMethod: inExtension ? "none" : "write",
    workerBlobURL: false,         // extensions may only start workers from their own files
    logger: (m) => onProgress && onProgress(m),
  }).catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

// Decode a photo the right way up. Safari can be picky about the options of
// createImageBitmap, so a plain <img> (which also turns photos upright) is
// the fallback.
async function decode(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch {}
  if (typeof Image === "undefined") throw new Error("unreadable");
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await createImageBitmap(img);
  } finally { URL.revokeObjectURL(url); }
}

// Load a File/Blob into a canvas, scaled down if it is very large.
export async function toCanvas(blob) {
  let bitmap;
  try {
    bitmap = await decode(blob);
  } catch {
    const err = new Error("unreadable");
    err.userMessage = /heic|heif/i.test(blob.type || blob.name || "")
      ? "This browser can’t open HEIC photos. Save it as JPG or PNG and try again."
      : "Couldn’t open that file. Try a JPG or PNG photo.";
    throw err;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return { canvas, ctx, w, h };
}

// Evens out a photo taken under warm, dim or uneven light: the paper becomes
// a plain light grey everywhere, so a faint highlighter shows up as colour and
// the letters stand out evenly. Two smooth maps are worked out from the page:
// how bright the paper is, and what tint the light gives it (most of any
// large area is bare paper, so its middle tint is the paper's).
export function flatten(src, w, h) {
  const s = src.data;
  const mx = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 0; p < w * h; i += 4, p++) mx[p] = Math.max(s[i], s[i + 1], s[i + 2]);

  // Paper brightness: 90th percentile in small tiles, smoothed.
  const bright = tileMap(w, h, Math.max(16, Math.round(Math.max(w, h) / 50)), (x0, y0, x1, y1) => {
    const hist = new Uint32Array(256);
    let n = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { hist[mx[y * w + x]]++; n++; }
    let k = n * 0.1, v = 255;
    while (v > 0 && (k -= hist[v]) > 0) v--;
    return Math.max(40, v);
  });
  // Paper tint: middle red/green and blue/green of the paper pixels in big tiles.
  const T = Math.max(32, Math.round(Math.max(w, h) / 12));
  const tint = (ch, opts) => tileMap(w, h, T, (x0, y0, x1, y1) => {
    const vals = [];
    for (let y = y0; y < y1; y += 4) for (let x = x0; x < x1; x += 4) {
      const p = y * w + x;
      if (mx[p] < 0.75 * bright.at(x, y)) continue; // letters and shadows
      const i = p * 4;
      vals.push((s[i + ch] + 1) / (s[i + 1] + 1));
    }
    if (vals.length < 20) return null;
    vals.sort((a, b) => a - b);
    return vals[vals.length >> 1];
  }, opts);
  // On a page coloured with a heavy hand, a whole tile can be highlighter:
  // its middle tint is then yellow, which would wipe the highlight out. Such
  // a tile may be no less blue than the page as a whole, give or take what
  // uneven light does.
  const tr = tint(0), tb = tint(2, { floor: 0.06 });
  const out = new ImageData(w, h);
  const d = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x, i = p * 4;
      const k = 240 / bright.at(x, y);
      d[i] = ((s[i] + 1) / tr.at(x, y) - 1) * k;
      d[i + 1] = s[i + 1] * k;
      d[i + 2] = ((s[i + 2] + 1) / tb.at(x, y) - 1) * k;
      d[i + 3] = 255;
    }
  }
  return out;
}

// A value per tile (fn may return null: filled from the rest), smoothed with
// a 3×3 median and read back with bilinear interpolation via .at(x, y).
function tileMap(w, h, T, fn, { floor = null } = {}) {
  const tw = Math.ceil(w / T), th = Math.ceil(h / T);
  let g = new Array(tw * th);
  for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) {
    g[j * tw + i] = fn(i * T, j * T, Math.min(w, (i + 1) * T), Math.min(h, (j + 1) * T));
  }
  const known = g.filter((v) => v != null).sort((a, b) => a - b);
  const fill = known.length ? known[known.length >> 1] : 1;
  g = g.map((v) => (v == null ? fill : floor != null ? Math.max(v, fill - floor) : v));
  const m = new Float32Array(tw * th);
  for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) {
    const n = [];
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const jj = Math.min(th - 1, Math.max(0, j + b)), ii = Math.min(tw - 1, Math.max(0, i + a));
      n.push(g[jj * tw + ii]);
    }
    n.sort((p, q) => p - q);
    m[j * tw + i] = n[4];
  }
  return {
    at(x, y) {
      const fx = Math.min(tw - 1, Math.max(0, x / T - 0.5)), fy = Math.min(th - 1, Math.max(0, y / T - 0.5));
      const i0 = Math.floor(fx), j0 = Math.floor(fy), i1 = Math.min(tw - 1, i0 + 1), j1 = Math.min(th - 1, j0 + 1);
      const ax = fx - i0, ay = fy - j0;
      return (m[j0 * tw + i0] * (1 - ax) + m[j0 * tw + i1] * ax) * (1 - ay) + (m[j1 * tw + i0] * (1 - ax) + m[j1 * tw + i1] * ax) * ay;
    },
  };
}

// How colourful bare paper is in this picture (noise, leftover tint): a
// highlight has to be clearly more colourful than that.
export function paperSat(img, w, h) {
  const d = img.data, vals = [];
  for (let y = 0; y < h; y += 6) for (let x = 0; x < w; x += 6) {
    const i = (y * w + x) * 4;
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    if (mx < 150) continue;
    vals.push((mx - mn) / mx);
  }
  vals.sort((a, b) => a - b);
  const med = vals.length ? vals[vals.length >> 1] : 0;
  return Math.min(0.22, Math.max(0.05, med * 2.5));
}

// The angle (degrees) the lines of text slope at: the turn at which the
// rows of ink line up best (dark rows and light gaps alternate most sharply).
export function skewAngle(img, w, h) {
  const k = Math.max(1, Math.round(Math.max(w, h) / 900));
  const sw = Math.floor(w / k), sh = Math.floor(h / k), d = img.data;
  const pts = [];
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = ((y * k) * w + x * k) * 4;
    if (Math.max(d[i], d[i + 1], d[i + 2]) < 120) pts.push(x - sw / 2, y - sh / 2);
  }
  if (pts.length < 200) return 0;
  const score = (deg) => {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
    const H = Math.ceil(Math.hypot(sw, sh)) + 2, rows = new Float32Array(H);
    for (let i = 0; i < pts.length; i += 2) {
      const r = Math.round(-pts[i] * sn + pts[i + 1] * c + H / 2);
      if (r >= 0 && r < H) rows[r]++;
    }
    let sum = 0;
    for (let r = 1; r < H; r++) sum += (rows[r] - rows[r - 1]) ** 2;
    return sum;
  };
  let best = 0, bs = -1;
  for (let deg = -10; deg <= 10; deg += 0.5) { const v = score(deg); if (v > bs) { bs = v; best = deg; } }
  for (let deg = best - 0.4; deg <= best + 0.4; deg += 0.1) { const v = score(deg); if (v > bs) { bs = v; best = deg; } }
  return Math.round(best * 10) / 10;
}

// Turn the picture so the lines run level.
export function rotate(img, w, h, deg) {
  const src = new OffscreenCanvas(w, h);
  src.getContext("2d").putImageData(img, 0, 0);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "rgb(240,240,240)";
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate((-deg * Math.PI) / 180);
  ctx.drawImage(src, -w / 2, -h / 2);
  return ctx.getImageData(0, 0, w, h);
}

// Highlighter ink becomes as light as the paper; dark print stays dark.
function inkFree(src, w, h) {
  const out = new ImageData(w, h);
  const s = src.data, d = out.data;
  for (let i = 0; i < s.length; i += 4) {
    const v = Math.max(s[i], s[i + 1], s[i + 2]);
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  return out;
}

// Highlighter colour of one pixel, or null for paper, print and shadow.
export function colourOf(r, g, b, minSat = 0.22) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const v = max / 255;
  const sat = max ? (max - min) / max : 0;
  if (v < 0.45 || sat < minSat) return null;
  let hue;
  const c = max - min;
  if (max === r) hue = ((g - b) / c) % 6;
  else if (max === g) hue = (b - r) / c + 2;
  else hue = (r - g) / c + 4;
  hue = (hue * 60 + 360) % 360;
  if (hue < 18 || hue >= 320) return "pink";
  if (hue < 40) return "orange";
  if (hue < 72) return "yellow";
  if (hue < 165) return "green";
  if (hue < 260) return "blue";
  return "pink";
}

// Is the word in box b highlighted, and in which colour?
export function wordColour(img, w, b, minSat) {
  const counts = {};
  let paper = 0;
  const step = Math.max(1, Math.round((b.y1 - b.y0) / 12));
  const d = img.data;
  for (let y = b.y0; y < b.y1; y += step) {
    for (let x = b.x0; x < b.x1; x += step) {
      const i = (y * w + x) * 4;
      const r = d[i], g = d[i + 1], bl = d[i + 2];
      if (Math.max(r, g, bl) < 110) continue;          // the printed letter itself
      paper += 1;
      const c = colourOf(r, g, bl, minSat);
      if (c) counts[c] = (counts[c] || 0) + 1;
    }
  }
  if (!paper) return null;
  let best = null, n = 0;
  for (const [c, k] of Object.entries(counts)) if (k > n) { best = c; n = k; }
  return n / paper >= HIGHLIGHT_SHARE ? best : null;
}

const LIGATURES = { "ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl", "ſ": "s" };

// Join the words of one passage into clean running text.
export function joinWords(words) {
  let out = "";
  for (let i = 0; i < words.length; i++) {
    let t = words[i].text.replace(/[ﬁﬂﬀﬃﬄſ]/g, (m) => LIGATURES[m]);
    const next = words[i + 1];
    // "juris-" at the end of a line + "diction" on the next = "jurisdiction"
    if (next && next.line !== words[i].line && /[A-Za-zÅÄÖåäö]-$/.test(t) && /^[a-zåäö]/.test(next.text)) {
      out += t.slice(0, -1);
      continue;
    }
    out += t + (next ? " " : "");
  }
  return out
    .replace(/(^|\s)\|(?=\s|$)/g, "$1")  // a stray bar (a pen line or the page edge)
    .replace(/\$/g, "§")                 // the reader takes § for $ (no $ in law books)
    .replace(/\s+([,.;:!?)\]»”’])/g, "$1")
    .replace(/([(\[«“])\s+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const styleKey = (w) => `${w.bold ? "b" : ""}${w.italic ? "i" : ""}${w.light ? "l" : ""}`;

// The passage as HTML with <b>, <i> and light text where the picture showed
// them, or null when it is all plain.
export function styledHtml(words) {
  if (!words.some((w) => styleKey(w))) return null;
  const runs = [];
  for (const w of words) {
    const k = styleKey(w);
    if (runs.length && runs[runs.length - 1].k === k) runs[runs.length - 1].words.push(w);
    else runs.push({ k, words: [w] });
  }
  return runs.map((r) => {
    let h = esc(joinWords(r.words));
    if (r.k.includes("l")) h = `<span style="font-weight:300">${h}</span>`;
    if (r.k.includes("i")) h = `<i>${h}</i>`;
    if (r.k.includes("b")) h = `<b>${h}</b>`;
    return h;
  }).join(" ");
}

export function groupPassages(words) {
  // One unhighlighted word between two highlighted ones (a missed word, or a
  // word left out on purpose) does not break the passage. A new paragraph or
  // heading, or another colour, does.
  const passages = [];
  const headings = findHeadings(words, joinWords);
  let cur = null;
  let gap = 0;
  let lastHeading = null; // the page's latest heading so far, highlighted or not
  for (let i = 0; i < words.length; i++) {
    const wd = words[i];
    const h = headings.get(wd.para);
    if (h && (!lastHeading || lastHeading.para !== wd.para)) lastHeading = { para: wd.para, ...h };
    if (wd.colour) {
      if (cur && cur.colour === wd.colour && gap <= 1 && cur.words[cur.words.length - 1].para === wd.para) {
        if (gap === 1) cur.words.push(words[i - 1]);
        cur.words.push(wd);
      } else {
        cur = { colour: wd.colour, words: [wd], heading: lastHeading };
        passages.push(cur);
      }
      gap = 0;
    } else {
      gap += 1;
    }
  }
  return passages
    .map((p) => ({
      text: joinWords(p.words),
      html: styledHtml(p.words),
      colour: p.colour,
      uncertain: p.words.filter((x) => x.conf != null && x.conf < 60).map((x) => x.text),
      // For Auto format: this passage is a heading, or sits under one.
      isHeading: p.heading && p.heading.para === p.words[0].para ? p.heading.level : 0,
      heading: p.heading && p.heading.para !== p.words[0].para ? { text: p.heading.text, level: p.heading.level } : null,
    }))
    .filter((p) => p.text.replace(/[^\p{L}\p{N}]/gu, "").length >= 2);
}

// A page number on its own line at the very top or bottom of the page:
// "177", "- 177 -", "Sida 5 (12)", "Page 5", "s. 5".
const PAGE_RE = /^(?:sida|page|side|s\.|p\.)?\s*(\d{1,4})(?:\s*\(\s*\d{1,4}\s*\))?$/i;

export function findPageNumber(lines, h) {
  const candidates = [];
  for (const line of lines) {
    const text = line.text.trim().replace(/^[-–—\s]+|[-–—\s]+$/g, "");
    const m = PAGE_RE.exec(text);
    if (!m) continue;
    if (line.mid < h * EDGE || line.mid > h * (1 - EDGE)) candidates.push({ text: m[1], conf: line.conf == null ? 100 : line.conf });
  }
  candidates.sort((a, b) => b.conf - a.conf);
  if (candidates[0]) return candidates[0].text;
  // A running head with the number at its end or start, as in books:
  // "Inledning – aktörer, funktioner 63" or "64 Kapitel 2". On a photo the
  // page often sits a little lower, so the top fifth is searched.
  const top = lines.filter((l) => l.mid < h * 0.2).sort((a, b) => a.mid - b.mid);
  for (const line of top.slice(0, 3)) {
    // A number first is usually the chapter ("1 Introduktion", "3 Förarbeten"),
    // so only a larger one counts as the page there.
    const m = /(?:^|\s)(\d{1,4})\s*$/.exec(line.text.trim()) || /^(\d{2,4})\s+\p{L}/u.exec(line.text.trim());
    if (m && line.text.trim().length > 8 && (/\d\s*$/.test(line.text.trim()) || +m[1] >= 20)) return m[1];
  }
  return null;
}

// The running head at the top of a book page without its page number
// ("Inledning – aktörer, funktioner 63" → "Inledning – aktörer, funktioner"):
// the chapter, for the outline of the notes.
export function runningHead(lines, h) {
  const top = lines.filter((l) => l.mid < h * 0.15).sort((a, b) => a.mid - b.mid)[0];
  if (!top) return null;
  const raw = top.text.trim(), t = raw.replace(/^\d{1,4}\s+|\s+\d{1,4}$/g, "").trim();
  return t !== raw && t.length > 3 && /\p{L}{3}/u.test(t) ? t : null;
}

// The page number from the top or bottom line of print read on its own
// (bands.js), for photos where the whole-page reading missed it.
function edgePageNumber(edges) {
  for (const e of edges || []) {
    const t = e.text.trim();
    // at the foot only a number on its own (footnotes start with numbers too)
    const m = PAGE_RE.exec(t) || (e.top && (/(?:^|\s)(\d{1,4})$/.exec(t) || /^(\d{1,4})\s+\p{L}/u.exec(t)));
    if (m) return m[1];
  }
  return null;
}

// Photo of a page: returns { page, passages: [{ text, colour, uncertain }] }
export async function readPhoto(blob, opts = {}) {
  opts.onProgress && opts.onProgress({ stage: "Opening photo" });
  const { ctx, w, h } = await toCanvas(blob);
  return readCanvas(ctx, w, h, { bands: true, ...opts });
}

// Any page already drawn on a canvas (a photo, or a scanned PDF page).
export async function readCanvas(ctx, w, h, { lang = "swe+eng", onProgress, bands = false } = {}) {
  const say = (stage, progress = null) => onProgress && onProgress({ stage, progress });
  // The colours are judged on an evened-out copy (warm or dim light would
  // otherwise hide a highlight or tint the whole page); the letters are read
  // from the picture as taken, turned level if the page is clearly tilted.
  let raw = ctx.getImageData(0, 0, w, h);
  let colour = flatten(raw, w, h);
  const tilt = skewAngle(colour, w, h);
  if (Math.abs(tilt) >= 1) { colour = rotate(colour, w, h, tilt); raw = rotate(raw, w, h, tilt); }
  const minSat = paperSat(colour, w, h);

  const plain = inkFree(raw, w, h);
  const grey = new OffscreenCanvas(w, h);
  grey.getContext("2d").putImageData(plain, 0, 0);
  const greyBlob = await grey.convertToBlob({ type: "image/png" });

  say("Starting the reader");
  const worker = await getWorker(lang, (m) => {
    if (m.status === "recognizing text") say("Reading", m.progress);
  });
  say("Reading", 0);
  const { data } = await worker.recognize(greyBlob, {}, { blocks: true, text: false });

  // Flatten to words in reading order, remembering which line each is on.
  const words = [];
  const lines = [];
  const lineInfo = [];
  let lineNo = 0;
  let blockNo = 0;
  for (const block of data.blocks || []) {
    blockNo += 1;
    for (const p of block.paragraphs || []) {
      for (const line of p.lines || []) {
        lines.push({ text: line.text || "", mid: (line.bbox.y0 + line.bbox.y1) / 2, conf: line.confidence });
        const lw = [];
        for (const word of line.words || []) {
          const text = (word.text || "").trim();
          if (!text) continue;
          const b = word.bbox;
          const box = {
            x0: Math.max(0, b.x0), y0: Math.max(0, b.y0),
            x1: Math.min(w, b.x1), y1: Math.min(h, b.y1),
          };
          lw.push({ text, conf: word.confidence, line: lineNo, colour: wordColour(colour, w, box, minSat), bbox: box });
        }
        // The line's type size: the middle word height on the line.
        const hs = lw.map((x) => x.bbox.y1 - x.bbox.y0).sort((a, b) => a - b);
        const size = hs.length ? hs[Math.floor(hs.length / 2)] : line.bbox.y1 - line.bbox.y0;
        lw.forEach((x) => { x.lineH = size; });
        lineInfo.push({ block: blockNo, top: line.bbox.y0, bottom: line.bbox.y1, size, words: lw });
        words.push(...lw);
        lineNo += 1;
      }
    }
  }

  // Paragraphs: Tesseract's own are unreliable on photos (it often makes every
  // line one), so a new paragraph starts at a new block of text, a bigger gap
  // than usual between lines, or a clear change of type size (a heading).
  const steps = [];
  for (let i = 1; i < lineInfo.length; i++) {
    if (lineInfo[i].block === lineInfo[i - 1].block) steps.push(lineInfo[i].top - lineInfo[i - 1].top);
  }
  steps.sort((a, b) => a - b);
  const usual = steps.length ? steps[Math.floor(steps.length / 2)] : Infinity;
  let para = 0;
  lineInfo.forEach((ln, i) => {
    const prev = lineInfo[i - 1];
    if (prev) {
      const step = ln.top - prev.top;
      if (ln.block !== prev.block || step > usual * 1.4 || step <= 0 || Math.abs(ln.size - prev.size) > prev.size * 0.3) para += 1;
    }
    ln.words.forEach((x) => { x.para = para; });
  });

  // Bold, light and italic, from the picture.
  const g = greyOf(plain);
  for (const wd of words) wd.m = measureWord(g, w, wd.bbox, wd.lineH);
  classifyWords(words);

  let passages = groupPassages(words);

  // Photos: also read each highlighted line on its own (see bands.js) and
  // keep whichever reading the reader is surer of.
  let byLine = null;
  if (bands) {
    const sizes = lineInfo.filter((l) => l.words.length >= 3).map((l) => l.size).sort((a, b) => a - b);
    const lineH = sizes.length ? sizes[sizes.length >> 1] : 0;
    const full = lineInfo.filter((l) => l.words.length >= 4);
    const lefts = full.map((l) => Math.min(...l.words.map((x) => x.bbox.x0))).sort((a, b) => a - b);
    const rights = full.map((l) => Math.max(...l.words.map((x) => x.bbox.x1))).sort((a, b) => a - b);
    const textLeft = lefts.length ? lefts[Math.floor(lefts.length * 0.2)] : 0;
    const textRight = rights.length ? rights[Math.floor(rights.length * 0.8)] : w;
    say("Reading highlighted lines");
    // The page's own headings (from the whole-page reading), by height. A
    // running head at the top of the page, or a line ending in the page
    // number, is not a heading.
    const heads = [];
    for (const [para, hd] of findHeadings(words, joinWords)) {
      const ws = words.filter((x) => x.para === para);
      const y0 = Math.min(...ws.map((x) => x.bbox.y0)), y1 = Math.max(...ws.map((x) => x.bbox.y1));
      if (y1 < h * 0.12 || /\d\s*$/.test(hd.text)) continue;
      heads.push({ ...hd, y0, y1 });
    }
    heads.sort((a, b) => a.y0 - b.y0);
    const lns = await readBands(colour, w, h, { worker, minSat, pitch: isFinite(usual) ? usual : lineH * 1.2, vocab: pageVocab(words) });
    // A highlighted line on a heading is that heading: it is kept apart from
    // the text around it.
    for (const ln of lns) ln.head = heads.find((hd) => ln.mid >= hd.y0 - lineH * 0.3 && ln.mid <= hd.y1 + lineH * 0.3) || null;
    byLine = bandPassages(lns, lns.left ?? textLeft, lns.right ?? textRight);
    const hl = words.filter((x) => x.colour);
    const fullConf = hl.length ? hl.reduce((a, x) => a + (x.conf || 0), 0) / hl.length : 0;
    const lineConf = byLine.length ? byLine.reduce((a, x) => a + x.conf, 0) / byLine.length : 0;
    if (byLine.length && lineConf > fullConf + 3) {
      passages = byLine.map((x) => {
        // Only a heading if the highlighted line really is (part of) it: most
        // of its words are in the heading as the whole page read it.
        const ws = (t) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((q) => q.length > 1);
        const hw = x.head ? new Set(ws(x.head.text)) : null;
        const bw = ws(x.text);
        const on = hw && bw.length && bw.filter((q) => hw.has(q)).length >= bw.length * 0.6 ? x.head : null;
        const above = heads.filter((hd) => hd.y1 < x.y - lineH * 0.3).pop();
        return {
          // a highlighted heading is given whole, as printed
          text: on ? on.text : x.text, html: null, colour: x.colour, uncertain: x.unsure || [], unsureAt: on ? [] : x.unsureAt || [],
          isHeading: on ? on.level : 0,
          heading: !on && above ? { text: above.text, level: above.level } : null,
        };
      });
    }
    byLine = { fullConf, lineConf, lines: lns, edges: lns.edges };
  }

  return {
    page: findPageNumber(lines, h) || edgePageNumber(byLine && byLine.edges),
    chapter: runningHead(lines, h),
    passages,
    byLine,
    size: { w, h },
    words, // for testing

  };
}
