import { formatPassage } from "./format.js";
// Citation formatting for Bluebook, OSCOLA and APA.
// These are simplified rules for the most common cases (a reported case or a
// book). Always check a citation against the style guide before you hand it in.

export const STYLES = ["Bluebook", "OSCOLA", "APA"];

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// A citation is a list of parts; { i: true } parts are italic.
function render(parts) {
  const text = parts.map((p) => p.t).join("");
  const html = parts.map((p) => (p.i ? `<i>${esc(p.t)}</i>` : esc(p.t))).join("");
  return { text, html, parts };
}

function ordinal(n, style) {
  const num = parseInt(n, 10);
  if (!num) return String(n);
  const s = ["th", "st", "nd", "rd"];
  const v = num % 100;
  let suf = s[(v - 20) % 10] || s[v] || s[0];
  // Bluebook writes 2d and 3d, not 2nd and 3rd.
  if (style === "Bluebook" && (suf === "nd" || suf === "rd")) suf = "d";
  return num + suf;
}

const noDots = (s) => String(s || "").replace(/\./g, "");

function surname(authors) {
  const first = String(authors || "").split(/\s*(?:,|&| and )\s*/)[0].trim();
  const bits = first.split(/\s+/);
  return bits[bits.length - 1] || first;
}

function caseCite(src, style) {
  const name = (src.name || "").trim();
  const nominative = src.nominative ? ` (${src.nominative})` : "";
  const pin = src.pin ? `, ${src.pin}` : "";
  const court = src.court ? `${src.court} ` : "";
  const year = src.year ? ` (${court}${src.year})` : "";

  if (style === "OSCOLA") {
    const n = name.replace(/\bv\.\s/g, "v ");
    const reporter = noDots(src.reporter);
    return render([
      { t: n, i: true },
      { t: ` ${src.volume || ""} ${reporter}${noDots(nominative)} ${src.firstPage || ""}${pin}${year}`.replace(/\s+/g, " ") },
      { t: "." },
    ]);
  }
  if (style === "APA") {
    // In-text citation for a quotation.
    const p = src.pin ? `, p. ${src.pin}` : "";
    return render([{ t: "(" }, { t: name, i: true }, { t: `, ${src.year || "n.d."}${p})` }]);
  }
  // Bluebook
  return render([
    { t: name, i: true },
    { t: `, ${src.volume || ""} ${src.reporter || ""}${nominative} ${src.firstPage || ""}${pin}${year}.`.replace(/\s+/g, " ") },
  ]);
}

function bookCite(src, style) {
  const authors = (src.authors || "").trim();
  const title = (src.title || "").trim();
  const pin = src.pin || "";

  if (style === "OSCOLA") {
    const ed = src.edition ? `${ordinal(src.edition, style)} edn, ` : "";
    const pub = [src.publisher, src.year].filter(Boolean).join(" ");
    return render([
      { t: `${noDots(authors)}, ` },
      { t: title, i: true },
      { t: `${ed || pub ? ` (${ed}${pub})` : ""}${pin ? " " + pin : ""}.` },
    ]);
  }
  if (style === "APA") {
    const p = pin ? `, p. ${pin}` : "";
    return render([{ t: `(${surname(authors)}, ${src.year || "n.d."}${p})` }]);
  }
  // Bluebook
  const ed = src.edition ? `${ordinal(src.edition, style)} ed. ` : "";
  return render([
    { t: `${authors}, ` },
    { t: title, i: true },
    { t: `${pin ? " " + pin : ""}${ed || src.year ? ` (${ed}${src.year || ""})` : ""}.` },
  ]);
}

export function formatCitation(source, style) {
  if (!source) return render([]);
  if (source.kind === "case") return caseCite(source, style);
  if (source.kind === "book") return bookCite(source, style);
  return render([{ t: (source.text || "").trim() }]);
}

export function hasSource(source) {
  if (!source) return false;
  if (source.kind === "case") return !!source.name;
  if (source.kind === "book") return !!(source.title || source.authors);
  return !!(source.text || "").trim();
}

// What goes into the document for one passage. The citation is only passed in
// for the first passage from a source; it goes on its own line above it.
//   layout "running": the passage as a paragraph.
//   layout "bullets": the passage as a bullet point.
// A page number, if there is one, follows the passage: (p. 157).
// quoteHtml, if given, is the passage with <b>, <i> and light text already
// marked up (and escaped).
export function buildInsert({ quote, quoteHtml, page, citation, layout, auto, isHeading, headingBefore, rewritten }) {
  const q = String(quote || "").trim();
  // Rewritten text says so, so that nobody quotes it as the book's own words.
  const bits = [rewritten ? "rewritten" : "", page ? `p. ${String(page).trim()}` : ""].filter(Boolean);
  const ref = bits.length ? ` (${bits.join(", ")})` : "";
  const cite = citation && citation.text ? citation : null;
  let text = "";
  let html = "";
  if (cite) {
    text += cite.text + "\n";
    html += `<p>${cite.html}</p>`;
  }
  if (auto) {
    const f = formatPassage({ quote: q, quoteHtml, ref: isHeading ? "" : ref, layout, isHeading, headingBefore });
    return { text: text + f.text, html: html + f.html };
  }
  if (layout === "bullets") {
    text += `• ${q}${ref}`;
    html += `<ul><li>${quoteHtml || esc(q)}${esc(ref)}</li></ul>`;
  } else {
    text += `${q}${ref}`;
    html += `<p>${quoteHtml || esc(q)}${esc(ref)}</p>`;
  }
  return { text, html };
}
