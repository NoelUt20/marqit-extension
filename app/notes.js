// Turns captured passages into structured notes, the same way for the screen
// and for what is copied into Google Docs or Word:
//
//   Citation of the book (once)
//   Heading from the page                 ← the book's own heading, when there is one
//   p. 63                                 ← the page, once
//   Key terms: term; term; term           ← short highlights (a few words) on one line
//   • A longer passage …                  ← or a paragraph, see "Insert as"
//
// Passages keep the book's order (page, then top to bottom). Nothing is
// reworded: the only words added are the book's own headings, "Key terms"
// and the page reference.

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

// caps in book order, as blocks: { kind: "heading" | "terms" | "passage", ... }
export function blocks(caps) {
  const sorted = [...caps].sort((a, b) => pageNum(a.page) - pageNum(b.page) || a.at - b.at || a.order - b.order);
  const out = [];
  let heading = null;
  for (const c of sorted) {
    const same = (a, b) => a && b && (a.includes(b) || b.includes(a));
    if (c.isHeading) {
      heading = c.text;
      out.push({ kind: "heading", level: c.isHeading, text: c.text, caps: [c], page: c.page });
      continue;
    }
    if (c.heading && same(c.heading.text, heading)) {
      // the highlighted part of a heading, then the heading in full: keep the full one
      const prev = [...out].reverse().find((b) => b.kind === "heading");
      if (prev && c.heading.text.length > prev.text.length) prev.text = c.heading.text;
      heading = c.heading.text;
    } else if (c.heading && c.heading.text !== heading) {
      heading = c.heading.text;
      out.push({ kind: "heading", level: c.heading.level, text: c.heading.text, caps: [], page: c.page });
    }
    const last = out[out.length - 1];
    if (isTerm(c)) {
      if (last && last.kind === "terms" && last.page === c.page) last.caps.push(c);
      else out.push({ kind: "terms", page: c.page, caps: [c] });
    } else {
      out.push({ kind: "passage", page: c.page, caps: [c] });
    }
  }
  return out;
}

// Text and HTML for pasting. books: id -> { citation: {text, html} | null }
export function buildDoc(caps, citeFor, layout) {
  const byBook = new Map();
  for (const c of caps) {
    if (!byBook.has(c.bookId)) byBook.set(c.bookId, []);
    byBook.get(c.bookId).push(c);
  }
  const text = [], html = [];
  for (const [bookId, list] of byBook) {
    const cite = citeFor(bookId);
    if (cite) { text.push(cite.text); html.push(`<p>${cite.html}</p>`); }
    let page = null;
    for (const b of blocks(list)) {
      // The page once, as a small label where a new page starts, not after
      // every passage.
      if (b.page !== page) {
        page = b.page;
        if (page) { text.push(`p. ${page}`); html.push(`<p><i>p. ${esc(page)}</i></p>`); }
      }
      const ref = "";
      if (b.kind === "heading") {
        const tag = b.level === 3 ? "h3" : "h2";
        text.push(b.text);
        html.push(`<${tag}>${esc(b.text)}</${tag}>`);
      } else if (b.kind === "terms") {
        const terms = b.caps.map((c) => bare(c.text));
        text.push(`${layout === "bullets" ? "• " : ""}Key terms: ${terms.join("; ")}${ref}`);
        const line = `<b>Key terms:</b> ${terms.map(esc).join("; ")}${esc(ref)}`;
        html.push(layout === "bullets" ? `<ul><li>${line}</li></ul>` : `<p>${line}</p>`);
      } else {
        const c = b.caps[0];
        const part = buildInsert({ quote: c.text, quoteHtml: c.html, page: "", citation: null, layout, auto: true, isHeading: 0, headingBefore: null });
        text.push(part.text);
        html.push(part.html);
      }
    }
  }
  return { text: text.join("\n"), html: html.join("").replace(/<\/ul><ul>/g, "") };
}

// The same notes as paragraphs for the Google Docs API (see gdocs.js):
// [{ text, style, bullet, bold: [[a, b]], italic: [[a, b]] }]
export function buildParas(caps, citeFor, layout, { withCitation = true } = {}) {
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
    let page = null;
    for (const b of blocks(list)) {
      if (b.page !== page) {
        page = b.page;
        if (page) { const t = `p. ${page}`; out.push({ text: t, italic: [[0, t.length]] }); }
      }
      if (b.kind === "heading") {
        out.push({ text: b.text, style: b.level === 3 ? "HEADING_3" : "HEADING_2" });
      } else if (b.kind === "terms") {
        const label = "Key terms: ";
        out.push({ text: label + b.caps.map((c) => bare(c.text)).join("; "), bold: [[0, label.length - 1]], bullet: layout === "bullets" });
      } else {
        const c = b.caps[0];
        out.push({ text: c.text, bullet: layout === "bullets" && c.text.split(/\s+/).length <= 60 });
      }
    }
  }
  return out;
}
