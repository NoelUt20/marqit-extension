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

const MAX_SIDE = 2600;          // big phone photos are scaled down to this
const HIGHLIGHT_SHARE = 0.4;    // share of the paper behind a word that must be coloured
const EDGE = 0.12;              // top/bottom share of the page searched for the page number

let workerPromise = null;
let workerLang = null;

function lib(path) {
  return chrome.runtime.getURL(`lib/tesseract/${path}`);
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
    cacheMethod: "none",          // the language files are already inside the extension
    workerBlobURL: false,         // extensions may only start workers from their own files
    logger: (m) => onProgress && onProgress(m),
  }).catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

// Load a File/Blob into a canvas, scaled down if it is very large.
async function toCanvas(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    const err = new Error("unreadable");
    err.userMessage = /heic|heif/i.test(blob.type || blob.name || "")
      ? "Chrome can’t open HEIC photos. Save it as JPG or PNG and try again."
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
  return candidates[0] ? candidates[0].text : null;
}

// Photo of a page: returns { page, passages: [{ text, colour, uncertain }] }
export async function readPhoto(blob, opts = {}) {
  opts.onProgress && opts.onProgress({ stage: "Opening photo" });
  const { ctx, w, h } = await toCanvas(blob);
  return readCanvas(ctx, w, h, opts);
}

// Any page already drawn on a canvas (a photo, or a scanned PDF page).
export async function readCanvas(ctx, w, h, { lang = "swe+eng", onProgress } = {}) {
  const say = (stage, progress = null) => onProgress && onProgress({ stage, progress });
  const colour = ctx.getImageData(0, 0, w, h);

  const plain = inkFree(colour, w, h);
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
          lw.push({ text, conf: word.confidence, line: lineNo, colour: wordColour(colour, w, box), bbox: box });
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

  return {
    page: findPageNumber(lines, h),
    passages: groupPassages(words),
    size: { w, h },
    words, // for testing

  };
}
