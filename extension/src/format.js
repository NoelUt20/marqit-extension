// Auto format: gives the passages some structure in the document without
// changing a word of them.
//
//   - Headings come from the page itself. A short line that is bold, bigger
//     than the body text, or a short italic line on its own, is a heading.
//     When you highlight a heading it goes in as a heading. When you
//     highlight text under one, that heading goes in once above it (words
//     exactly as printed).
//   - A passage that lists points – "1) … 2) …", "a) … b) …" – goes in as a
//     list, split at the markers.
//   - A long passage goes in as a paragraph, even in bullet points.
//
// Nothing is reworded, summarised or added beyond the page's own headings.

const END_PUNCT = /[.,;]$/;

const median = (xs) => {
  const s = xs.filter((x) => x > 0).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

// words: the page's words in reading order, each with { text, para, bold,
// italic, m: { size } }. Returns Map para -> { level } for heading paragraphs.
export function findHeadings(words, joinWords) {
  const body = median(words.map((w) => (w.m && w.m.size) || 0));
  const paras = new Map();
  for (const w of words) {
    if (!paras.has(w.para)) paras.set(w.para, []);
    paras.get(w.para).push(w);
  }
  const out = new Map();
  for (const [para, ws] of paras) {
    if (ws.length > 12) continue;
    const text = joinWords(ws);
    if (text.length < 3 || text.length > 90 || END_PUNCT.test(text)) continue;
    if (!/^[\p{Lu}\p{N}§]/u.test(text)) continue;
    const chars = ws.reduce((n, w) => n + w.text.length, 0);
    const share = (f) => ws.filter(f).reduce((n, w) => n + w.text.length, 0) / chars;
    const size = median(ws.map((w) => (w.m && w.m.size) || 0));
    const big = body && size >= body * 1.2;
    let level = 0;
    if (big || share((w) => w.bold) >= 0.7) level = 2;
    else if (share((w) => w.italic) >= 0.7 && ws.length <= 8) level = 3;
    if (level) out.set(para, { level, text });
  }
  return out;
}

// Splits "… följande: 1) a, 2) b och 3) c" at the markers. Returns
// { intro, items } or null when there is no list. The words are untouched.
export function splitList(text) {
  const re = /(^|\s)\(?(\d{1,2}|[a-h])\)\s/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ at: m.index + m[1].length, label: m[2] });
  if (marks.length < 2) return null;
  // The markers must count up: 1, 2, 3 or a, b, c.
  const val = (l) => (/\d/.test(l) ? +l : l.charCodeAt(0) - 96);
  for (let i = 1; i < marks.length; i++) if (val(marks[i].label) !== val(marks[i - 1].label) + 1) return null;
  if (val(marks[0].label) !== 1) return null;
  const intro = text.slice(0, marks[0].at).trim();
  const items = marks.map((mk, i) => text.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : text.length).trim());
  if (items.some((it) => it.split(/\s+/).length < 3)) return null;
  return { intro, items };
}

export const LONG_PASSAGE = 60; // words

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// The passage part of an insert, formatted. Returns { text, html }.
// capture: { text, html, isHeading, heading }, ref: " (p. 5)" or "".
export function formatPassage({ quote, quoteHtml, ref, layout, isHeading, headingBefore }) {
  let text = "", html = "";
  if (headingBefore) {
    const tag = headingBefore.level === 3 ? "h3" : "h2";
    text += `${headingBefore.text}\n`;
    html += `<${tag}>${esc(headingBefore.text)}</${tag}>`;
  }
  if (isHeading) {
    const tag = isHeading === 3 ? "h3" : "h2";
    // Headings carry no bold/italic markup of their own: the heading style does that.
    text += `${quote}${ref}`;
    html += `<${tag}>${esc(quote)}${esc(ref)}</${tag}>`;
    return { text, html };
  }
  const body = quoteHtml || esc(quote);
  const words = quote.split(/\s+/).length;
  const list = splitList(quote);
  if (list) {
    const lis = list.items.map((it, i) => `<li>${esc(it)}${i === list.items.length - 1 ? esc(ref) : ""}</li>`).join("");
    const itemsText = list.items.map((it, i) => `  – ${it}${i === list.items.length - 1 ? ref : ""}`).join("\n");
    if (layout === "bullets") {
      text += `${list.intro ? `• ${list.intro}\n` : ""}${itemsText}`;
      html += list.intro ? `<ul><li>${esc(list.intro)}<ul>${lis}</ul></li></ul>` : `<ul>${lis}</ul>`;
    } else {
      text += `${list.intro ? `${list.intro}\n` : ""}${itemsText}`;
      html += `${list.intro ? `<p>${esc(list.intro)}</p>` : ""}<ul>${lis}</ul>`;
    }
    return { text, html };
  }
  if (layout === "bullets" && words <= LONG_PASSAGE) {
    text += `• ${quote}${ref}`;
    html += `<ul><li>${body}${esc(ref)}</li></ul>`;
  } else {
    text += `${quote}${ref}`;
    html += `<p>${body}${esc(ref)}</p>`;
  }
  return { text, html };
}
