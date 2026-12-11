// Reads the highlighted text from a PDF.
//
// Most PDFs (a judgment saved from Word, an article from a database) already
// contain their text, so nothing needs to be recognised: the exact words are
// taken from the PDF, and each page is drawn only to see which words have
// highlighter colour behind them. A scanned PDF has no text inside; its pages
// go through the same reader as a photo.
//
// Everything happens on this computer.

import * as pdfjs from "../lib/pdfjs/pdf.min.mjs";
import { wordColour, groupPassages, findPageNumber, readCanvas, colourOf } from "./photo.js";
import { measureWord, classifyWords, greyOf } from "./style.js";

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("lib/pdfjs/pdf.worker.min.mjs");

const SCALE = 2;          // draw pages at twice their size for a clear look at the colours
const VISUAL_SCALE = 3;   // pages read from their picture are drawn at about 216 dpi
const MIN_SAT = 0.12;     // PDF paper is pure white, so pale highlighter still counts
const MAX_PAGES = 400;

// Width of each character, in proportion, using a similar font. PDFs give the
// position of each run of text; this spreads a run's width over its letters.
const measure = new OffscreenCanvas(1, 1).getContext("2d");
function charEdges(str, fontFamily) {
  measure.font = `100px ${/sans/i.test(fontFamily || "") ? "sans-serif" : "serif"}`;
  const edges = [0];
  for (let i = 1; i <= str.length; i++) edges.push(measure.measureText(str.slice(0, i)).width);
  const total = edges[edges.length - 1] || 1;
  return edges.map((e) => e / total);
}

// Text runs on one page -> words with boxes (in drawn-page pixels), in reading order.
function pageWords(items, styles, viewport) {
  const runs = [];
  for (const it of items) {
    if (!it.str) { if (it.hasEOL && runs.length) runs[runs.length - 1].eol = true; continue; }
    const t = pdfjs.Util.transform(viewport.transform, it.transform);
    const size = Math.hypot(t[2], t[3]);
    if (!size) continue;
    runs.push({
      str: it.str, x: t[4], base: t[5], size, width: it.width * SCALE,
      font: styles[it.fontName] && styles[it.fontName].fontFamily, eol: it.hasEOL,
    });
  }
  if (!runs.length) return { words: [], lines: [] };

  // Footnote numbers (small, raised) would land in the middle of a quote.
  // The body text size is the one most characters on the page are set in.
  const bySize = new Map();
  for (const r of runs) { const k = Math.round(r.size); bySize.set(k, (bySize.get(k) || 0) + r.str.length); }
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const kept = runs.filter((r) => !(r.size < body * 0.75 && /^\s*\d{1,3}\s*$/.test(r.str)));

  // Characters with positions, line by line.
  const lines = [];
  let line = null;
  for (const r of kept) {
    const newLine = !line || Math.abs(r.base - line.base) > Math.max(r.size, line.size) * 0.5 || r.x < line.end - r.size;
    if (newLine) {
      line = { base: r.base, size: r.size, chars: [], end: r.x, text: "" };
      lines.push(line);
    } else if (r.x - line.end > r.size * 0.18 && !/\s$/.test(line.text) && !/^\s/.test(r.str)) {
      // A visible gap between two runs is a space (Word often splits runs at a highlight's edge).
      line.chars.push({ ch: " ", x0: line.end, x1: r.x });
      line.text += " ";
    }
    const edges = charEdges(r.str, r.font);
    for (let i = 0; i < r.str.length; i++) {
      line.chars.push({ ch: r.str[i], x0: r.x + edges[i] * r.width, x1: r.x + edges[i + 1] * r.width, base: r.base, size: r.size });
    }
    line.text += r.str;
    line.end = r.x + r.width;
  }

  // Paragraphs: a bigger gap than usual between lines, or a change of size,
  // starts a new one. A passage never runs across two paragraphs.
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].base - lines[i - 1].base;
    if (g > 0) gaps.push(g / lines[i].size);
  }
  gaps.sort((a, b) => a - b);
  const usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1.5;
  let para = 0;
  lines.forEach((ln, i) => {
    if (i > 0) {
      const prev = lines[i - 1];
      const g = (ln.base - prev.base) / ln.size;
      if (g <= 0 || g > usual * 1.3 || Math.abs(ln.size - prev.size) > prev.size * 0.15) para += 1;
    }
    ln.para = para;
  });

  const words = [];
  lines.forEach((ln, n) => {
    let cur = null;
    for (const c of ln.chars) {
      if (/\s/.test(c.ch)) { cur = null; continue; }
      if (!cur) { cur = { text: "", x0: c.x0, x1: c.x1, base: c.base, size: c.size, line: n, para: ln.para }; words.push(cur); }
      cur.text += c.ch;
      cur.x1 = c.x1;
    }
  });
  return { words, lines: lines.map((ln) => ({ text: ln.text, mid: ln.base - ln.size * 0.35 })) };
}

// The page's own number ("Sida 5 (12)", a lone "177"), else its label in the
// PDF, else its position in the file.
// Is there any highlighter colour on the page? (Saves reading pages without.)
function hasHighlight(img) {
  const d = img.data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4 * 7) if (colourOf(d[i], d[i + 1], d[i + 2], MIN_SAT) && ++n > 150) return true;
  return false;
}

// visual: read each page from its picture, like a photo (the default; this is
// what the pen will see). Otherwise the PDF's own text is used for the words,
// and the picture only for colours and bold/italic.
export async function readPdf(file, { lang, onProgress, visual = true } = {}) {
  const say = (stage, progress = null) => onProgress && onProgress({ stage, progress });
  say("Opening PDF");
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data,
      standardFontDataUrl: chrome.runtime.getURL("lib/pdfjs/standard_fonts/"),
      cMapUrl: chrome.runtime.getURL("lib/pdfjs/cmaps/"),
      cMapPacked: true,
      isEvalSupported: false,
    }).promise;
  } catch (e) {
    const err = new Error("pdf");
    err.userMessage = e && e.name === "PasswordException"
      ? "That PDF is locked with a password."
      : "Couldn’t open that PDF.";
    throw err;
  }
  const labels = await doc.getPageLabels().catch(() => null);
  const pages = [];
  const count = Math.min(doc.numPages, MAX_PAGES);
  for (let n = 1; n <= count; n++) {
    say(`Reading page ${n} of ${count}`, (n - 1) / count);
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: visual ? VISUAL_SCALE : SCALE });
    const w = Math.ceil(viewport.width), h = Math.ceil(viewport.height);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx, viewport, annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
    const fallback = (labels && labels[n - 1]) || String(n);

    const content = visual ? { items: [], styles: {} } : await page.getTextContent();
    const { words, lines } = pageWords(content.items, content.styles, viewport);
    if (!words.length) {
      if (!hasHighlight(ctx.getImageData(0, 0, w, h))) { page.cleanup(); continue; }
      // Read the page from its picture, like a photo (also for scanned PDFs).
      const res = await readCanvas(ctx, w, h, { lang, onProgress: (p) => say(`Reading page ${n} of ${count}`, p.progress) });
      if (res.passages.length) pages.push({ page: res.page || fallback, passages: res.passages, words: res.words });
      page.cleanup();
      continue;
    }
    const img = ctx.getImageData(0, 0, w, h);
    for (const wd of words) {
      const box = {
        x0: Math.max(0, Math.floor(wd.x0)), x1: Math.min(w, Math.ceil(wd.x1)),
        y0: Math.max(0, Math.floor(wd.base - wd.size * 0.8)), y1: Math.min(h, Math.ceil(wd.base + wd.size * 0.15)),
      };
      wd.colour = box.x1 > box.x0 && box.y1 > box.y0 ? wordColour(img, w, box, MIN_SAT) : null;
    }
    // Bold, light and italic from the picture, not from the PDF's fonts.
    const g = greyOf(img);
    for (const wd of words) {
      wd.m = measureWord(g, w, { x0: wd.x0, x1: wd.x1, y0: wd.base - wd.size * 0.8, y1: wd.base + wd.size * 0.25 }, wd.size * 1.15);
    }
    classifyWords(words);
    const passages = groupPassages(words);
    if (passages.length) pages.push({ page: findPageNumber(lines, h) || fallback, passages, words });
    page.cleanup();
  }
  const truncated = doc.numPages > MAX_PAGES;
  await doc.destroy();
  return { pages, truncated };
}
