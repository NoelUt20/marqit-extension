// Turns captured passages into structured notes, the same way for the screen
// and for what is copied into Google Docs or Word:
//
//   Citation of the book (once)
//   Chapter                               ← the book's running head
//     Section                             ← the page's own headings
//       s. 63–64                          ← the pages, under each heading
//       • A passage …                     ← each highlight in place, short ones too;
//                                           bullets or paragraphs, see "Insert as"
//
// Passages keep the book's order (page, then top to bottom). Nothing is
// reworded: the only words added are the book's own headings and the page
// reference.

import { buildInsert } from "../extension/src/citation.js";

export const TERM_WORDS = 5;

const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pageNum = (p) => { const n = parseInt(p, 10); return Number.isFinite(n) ? n : 1e9; };

// A highlight of a few words with no sentence in it: a term or a name.
export function isTerm(c) {
  if (c.isHeading) return false;
  const t = c.text.trim();
  return t.split(/\s+/).length <= TERM_WORDS && !/[.!?;:]\s+\S/.test(t);
}

const bare = (t) => t.trim().replace(/[.,;:]+$/, "");

// caps in book order, as an outline: { kind: "heading" | "passage", ... }
//   chapter (level 1)     ← the book's running head, e.g. "Inledning – aktörer, funktioner"
//   section (level 2, 3)  ← the page's own headings, e.g. "3.2.3 Förarbeten"
//   passage               ← every highlight, in place
// A heading is given once: facing pages often carry different running heads,
// and going back and forth between them must not repeat them.
export function blocks(caps, seen = new Set()) {
  // A page without a number stays where it was captured: just after the
  // page captured before it (or first).
  const byTime = [...caps].sort((a, b) => a.at - b.at || a.order - b.order);
  const eff = new Map();
  let last = -1;
  for (const c of byTime) { const n = pageNum(c.page); if (n < 1e9) last = n; eff.set(c, n < 1e9 ? n : last + 0.5); }
  const sorted = [...caps].sort((a, b) => eff.get(a) - eff.get(b) || a.at - b.at || a.order - b.order);
  const out = [];
  // "3 Förarbeten" in the page and "Förarbeten" in the running head are one heading
  const key = (t) => String(t || "").toLowerCase().replace(/^\s*\d{1,2}(?:\.\d{1,2})*\.?\s*/, "").replace(/[^\p{L}\p{N}]+/gu, "");
  const same = (a, b) => a && b && (key(a).includes(key(b)) || key(b).includes(key(a)));
  let heading = null;
  const head = (level, text, c, caps = []) => {
    if (seen.has(key(text))) return false;
    seen.add(key(text));
    out.push({ kind: "heading", level, text, caps, page: c.page });
    return true;
  };
  for (const c of sorted) {
    // Running heads: in most books the left (even) page carries the chapter
    // and the right (odd) page the section.
    if (c.chapter) head(pageNum(c.page) % 2 === 1 && pageNum(c.page) < 1e9 ? 2 : 1, c.chapter, c);
    if (c.isHeading) {
      heading = c.text;
      head(c.isHeading, c.text, c, [c]);
      continue;
    }
    if (c.heading && same(c.heading.text, heading)) {
      // the highlighted part of a heading, then the heading in full: keep the full one
      const prev = [...out].reverse().find((b) => b.kind === "heading");
      if (prev && same(prev.text, c.heading.text) && c.heading.text.length > prev.text.length) { prev.text = c.heading.text; seen.add(key(c.heading.text)); }
      heading = c.heading.text;
    } else if (c.heading && c.heading.text !== heading) {
      heading = c.heading.text;
      head(c.heading.level || 2, c.heading.text, c);
    }
    // Every highlight stays where it is on the page, short ones too; a
    // picture you added goes in where you took it.
    out.push({ kind: c.kind === "image" ? "image" : "passage", page: c.page, caps: [c] });
  }
  return out;
}

// The outline with the pages under each heading, as in Noel's own notes:
//   1.1 Offentlig rätt och civilrätt
//   s. 1–2
//   • passage
// Before the first heading (or with none found) the pages come first.
const range = (pages) => {
  const ns = [...new Set(pages.filter(Boolean))].sort((a, b) => pageNum(a) - pageNum(b));
  if (!ns.length) return "";
  return ns.length === 1 ? `s. ${ns[0]}` : `s. ${ns[0]}–${ns[ns.length - 1]}`;
};
export function outline(caps, seen) {
  const bs = blocks(caps, seen), out = [];
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    out.push(b);
    const body = (k) => k === "passage" || k === "image";
    if (b.kind === "heading" || (i === 0 && body(b.kind))) {
      const from = b.kind === "heading" ? i + 1 : i;
      const pages = [];
      for (let j = from; j < bs.length && body(bs[j].kind); j++) pages.push(bs[j].page);
      const r = range(pages);
      if (r) {
        const at = b.kind === "heading" ? out.length : out.length - 1;
        out.splice(at, 0, { kind: "pages", text: r });
      }
    }
  }
  return out;
}

// Text and HTML for pasting. books: id -> { citation: {text, html} | null }
// imageUrl(cap): a data: URL for a picture you added, when there is one.
export function buildDoc(caps, citeFor, layout, imageUrl = null) {
  const byBook = new Map();
  for (const c of caps) {
    if (!byBook.has(c.bookId)) byBook.set(c.bookId, []);
    byBook.get(c.bookId).push(c);
  }
  const text = [], html = [];
  for (const [bookId, list] of byBook) {
    const cite = citeFor(bookId);
    if (cite) { text.push(cite.text); html.push(`<p>${cite.html}</p>`); }
    for (const b of outline(list)) {
      if (b.kind === "pages") {
        text.push(b.text);
        html.push(`<p style="margin:0 0 2pt;color:#707070;font-size:8pt;font-family:Arial">${esc(b.text)}</p>`);
      } else if (b.kind === "heading") {
        const tag = `h${Math.min(3, b.level)}`;
        text.push(b.text);
        const [size, above] = { h1: [16, 18], h2: [13, 12], h3: [11, 12] }[tag];
        html.push(`<${tag} style="font-family:Arial;font-size:${size}pt;font-weight:bold;color:#000;margin:${above}pt 0 4pt;line-height:1.15">${esc(b.text)}</${tag}>`);
      } else if (b.kind === "image") {
        const src = imageUrl && imageUrl(b.caps[0]);
        if (src) { text.push("[Picture]"); html.push(`<p><img src="${src}" style="max-width:100%"></p>`); }
      } else {
        const c = b.caps[0];
        const part = buildInsert({ quote: c.text, quoteHtml: c.html, page: "", citation: null, layout, auto: true, isHeading: 0, headingBefore: null });
        text.push(part.text);
        html.push(part.html);
      }
    }
  }
  // Noel's layout: Arial 10 pt at 1.5 lines, navy list markers
  const body = html.join("").replace(/<\/ul><ul>/g, "").replace(/<li>/g, '<li style="color:#101E52"><span style="color:#000">').replace(/<\/li>/g, "</span></li>");
  return { text: text.join("\n"), html: `<div style="font-family:Arial;font-size:10pt;line-height:1.5;color:#000">${body}</div>` };
}

// The same notes as paragraphs for the Google Docs API (see gdocs.js):
// [{ text, style, bullet, bold: [[a, b]], italic: [[a, b]] }]
// seen: headings already written to the doc by earlier sends (a Set of keys),
// so sending page by page doesn't repeat them.
export function buildParas(caps, citeFor, layout, { withCitation = true, seen } = {}) {
  const byBook = new Map();
  for (const c of caps) {
    if (!byBook.has(c.bookId)) byBook.set(c.bookId, []);
    byBook.get(c.bookId).push(c);
  }
  const out = [];
  for (const [bookId, list] of byBook) {
    const cite = withCitation ? citeFor(bookId) : null;
    if (cite) {
      let text = "", italic = [];
      for (const p of cite.parts || [{ t: cite.text }]) {
        if (p.i) italic.push([text.length, text.length + p.t.length]);
        text += p.t;
      }
      out.push({ text, italic });
    }
    for (const b of outline(list, seen)) {
      if (b.kind === "pages") {
        out.push({ text: b.text, small: true });
      } else if (b.kind === "heading") {
        out.push({ text: b.text, style: `HEADING_${Math.min(3, b.level)}` });
      } else if (b.kind === "image") {
        out.push({ text: "", image: b.caps[0].imageId });
      } else {
        out.push({ text: b.caps[0].text, bullet: layout === "bullets" });
      }
    }
  }
  return out;
}
