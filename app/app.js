// marqit for the phone: photograph a highlighted page, get the highlighted
// passages as text with the page number, ready to paste into Google Docs or
// Word with the citation.
//
// The reading itself is the same code as the marqit Chrome extension
// (../extension/src): highlight colours judged after evening out the light,
// each highlighted line traced along its curve and read on its own, words
// split across lines joined, bold and italic seen in the picture, and the page
// number taken from the running head. It all runs on the phone.

import { readPhoto, readCanvas } from "../extension/src/photo.js";
import { formatCitation, hasSource, buildInsert } from "../extension/src/citation.js";
import { startCamera } from "./camera.js";

const $ = (id) => document.getElementById(id);
const KEY = "marqit-app";
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- storage (this phone only) ----------

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { books: [], activeBook: null, captures: [], layout: "running", ...d };
  } catch { return { books: [], activeBook: null, captures: [], layout: "running" }; }
}
let db = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(db));
const activeBook = () => db.books.find((b) => b.id === db.activeBook) || null;
const bookSource = (b) => (b ? { kind: "book", ...b } : null);
const citeOf = (b) => (b && hasSource(bookSource(b)) ? formatCitation(bookSource(b), b.style || "OSCOLA") : null);

// ---------- views ----------

const views = ["scan", "result", "notes", "book"];
let current = "scan";
function show(name) {
  current = name;
  for (const v of views) $(v).hidden = v !== name;
  if (camera) camera.pause(name !== "scan" || busy);
  if (name === "notes") renderNotes();
  if (name === "book") renderBook();
  if (name === "scan") renderScanBar();
}

// ---------- scan ----------

let camera = null;
let busy = false;
let lastState = null;

function setHint(text, reading = false) {
  $("hint").textContent = text;
  $("hint").classList.toggle("reading", reading);
}

function renderScanBar() {
  const b = activeBook();
  $("bookName").textContent = b ? (b.title || b.authors || "Book") : "Add book";
  const n = db.captures.length;
  $("noteCount").textContent = n ? String(n) : "";
}

function onLiveState(s) {
  lastState = s;
  if (busy) return;
  const ready = s.highlights && s.steady && !s.dark;
  $("shutter").classList.toggle("ready", ready);
  if (s.dark) setHint("More light would help");
  else if (!s.highlights) setHint("Point at a highlighted page");
  else if (!s.steady) setHint("Hold still");
  else setHint("Highlights found. Tap to capture");
}

async function initCamera() {
  camera = startCamera({ video: $("video"), overlay: $("overlay"), onState: onLiveState });
  try {
    const { width, height } = await camera.open();
    $("shutter").disabled = false;
    setHint("Point at a highlighted page");
    // A camera that only gives small pictures reads small print badly; the
    // phone's own camera app is better then.
    if (Math.max(width, height) < 1800) {
      $("noCameraText").textContent = "";
      setHint("Tip: for small print, use Photos → Take Photo for a sharper picture.");
    }
  } catch (e) {
    camera = null;
    $("video").hidden = true;
    $("shutter").disabled = true;
    setHint("");
    $("noCameraText").textContent = e && e.name === "NotAllowedError"
      ? "marqit needs the camera to read the page. Allow it in Settings → Safari → Camera, or take a photo instead."
      : "The live camera isn’t available here. Take a photo of the page instead.";
    $("noCamera").hidden = false;
  }
}

function progress(stage, p) {
  if (stage === "Starting the reader") setHint("Getting ready…", true);
  else if (stage === "Reading" && p != null) setHint(`Reading… ${Math.round(p * 100)}%`, true);
  else if (stage === "Reading highlighted lines") setHint("Reading the highlighted lines…", true);
}

async function readAndShow(jobs) {
  if (busy) return;
  busy = true;
  if (camera) camera.pause(true);
  $("shutter").disabled = true;
  const pages = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      const prefix = jobs.length > 1 ? `Page ${i + 1} of ${jobs.length}: ` : "";
      const onProgress = ({ stage, progress: p }) => { progress(stage, p); if (prefix) $("hint").textContent = prefix + $("hint").textContent; };
      setHint(prefix + "Opening…", true);
      const r = await jobs[i](onProgress);
      pages.push(keepPage(r));
    }
  } catch (e) {
    console.error(e);
    setHint(e.userMessage || "Couldn’t read that picture. Try again.", false);
    busy = false;
    $("still").hidden = true;
    if (camera) { camera.pause(false); $("shutter").disabled = false; }
    return;
  }
  busy = false;
  $("still").hidden = true;
  if (camera) $("shutter").disabled = false;
  setHint("");
  showResult(pages);
}

// Save what was read straight away, so nothing is lost.
function keepPage(r) {
  const book = activeBook();
  const at = Date.now();
  const ids = [];
  for (const p of r.passages) {
    const c = {
      id: uid(), bookId: book ? book.id : null, page: r.page || "", at,
      text: p.text, html: p.html || null, colour: p.colour || "yellow",
      uncertain: p.uncertain || [], isHeading: p.isHeading || 0, heading: p.heading || null,
    };
    db.captures.push(c);
    ids.push(c.id);
  }
  save();
  return { page: r.page || "", ids };
}

async function captureFromCamera() {
  if (!camera || busy) return;
  const shot = await camera.capture();
  // Show the frame that is being read, dimmed, under the progress.
  $("still").src = shot.canvas.toDataURL("image/jpeg", 0.6);
  $("still").hidden = false;
  await readAndShow([(onProgress) => readCanvas(shot.ctx, shot.w, shot.h, { bands: true, onProgress })]);
}

function readFiles(files) {
  const list = [...files];
  if (!list.length) return;
  readAndShow(list.map((f) => (onProgress) => readPhoto(f, { onProgress })));
}

// ---------- result ----------

let shown = []; // [{ page, ids }]

function capById(id) { return db.captures.find((c) => c.id === id); }

function passageHtml(c) {
  if (c.html) return c.html; // built from escaped text in photo.js
  let h = esc(c.text);
  for (const u of new Set(c.uncertain || [])) {
    if (u.length < 2) continue;
    const re = new RegExp(`(^|[\\s(«"”])(${u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/&/g, "&amp;")})(?=$|[\\s,.;:!?)»"”])`, "g");
    h = h.replace(re, '$1<span class="unsure">$2</span>');
  }
  return h;
}

function passageItem(c, onRemoved, toast = $("toast")) {
  const li = document.createElement("li");
  const label = c.isHeading ? "Heading" : "";
  li.innerHTML = `<div class="small muted"><span class="mark ${esc(c.colour)}"></span>${label}</div>
    <div class="quote" contenteditable="true" spellcheck="true" lang="sv">${passageHtml(c)}</div>
    <div class="links"><button data-act="copy">Copy</button><button data-act="remove">Remove</button></div>`;
  const q = li.querySelector(".quote");
  const before = q.innerText;
  q.addEventListener("blur", () => {
    const now = q.innerText.replace(/\s+/g, " ").trim();
    if (now === before.replace(/\s+/g, " ").trim()) return;
    c.text = now; c.html = null; c.uncertain = []; save();
  });
  li.querySelector('[data-act="copy"]').addEventListener("click", () => copyCaptures([c], toast));
  li.querySelector('[data-act="remove"]').addEventListener("click", () => {
    db.captures = db.captures.filter((x) => x.id !== c.id); save();
    li.remove();
    onRemoved && onRemoved();
  });
  return li;
}

function showResult(pages) {
  shown = pages;
  const box = $("pages");
  box.innerHTML = "";
  const total = pages.reduce((a, p) => a + p.ids.length, 0);
  $("resultEmpty").hidden = total > 0;
  $("resultTitle").textContent = pages.length === 1
    ? (pages[0].page ? `Page ${pages[0].page}` : "Page")
    : `${pages.length} pages`;
  const cite = citeOf(activeBook());
  $("resultSource").innerHTML = cite
    ? cite.html
    : `No book set. <button class="plain" id="addBookInline" style="text-decoration:underline">Add book</button> for the citation.`;
  const add = $("addBookInline");
  if (add) add.addEventListener("click", () => show("book"));

  for (const pg of pages) {
    if (!pg.ids.length) continue;
    const head = document.createElement("p");
    head.className = "small muted";
    head.innerHTML = `Page <input class="page" inputmode="numeric" placeholder="–" aria-label="Page number" value="${esc(pg.page)}">`;
    head.querySelector("input").addEventListener("change", (e) => {
      pg.page = e.target.value.trim();
      for (const id of pg.ids) { const c = capById(id); if (c) c.page = pg.page; }
      save();
      if (pages.length === 1) $("resultTitle").textContent = pg.page ? `Page ${pg.page}` : "Page";
    });
    box.appendChild(head);
    const ol = document.createElement("ol");
    ol.className = "passages";
    for (const id of pg.ids) {
      const c = capById(id);
      if (c) ol.appendChild(passageItem(c, () => { pg.ids = pg.ids.filter((x) => x !== id); }));
    }
    box.appendChild(ol);
  }
  renderLayout();
  $("toast").textContent = "";
  show("result");
}

function renderLayout() {
  document.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layout === db.layout)));
}

// ---------- copying ----------

// Text and formatted HTML for a set of passages: the full citation once per
// book, then each passage with "(p. N)", formatted the same way as the
// extension puts it into Google Docs.
function buildCopy(caps) {
  const byBook = new Map();
  for (const c of caps) {
    if (!byBook.has(c.bookId)) byBook.set(c.bookId, []);
    byBook.get(c.bookId).push(c);
  }
  let text = "", html = "";
  for (const [bookId, list] of byBook) {
    const cite = citeOf(db.books.find((b) => b.id === bookId));
    let lastHeading = null;
    list.forEach((c, i) => {
      const headingBefore = c.heading && c.heading.text !== lastHeading ? c.heading : null;
      if (c.heading) lastHeading = c.heading.text;
      const part = buildInsert({
        quote: c.text, quoteHtml: c.html, page: c.page, citation: i === 0 ? cite : null,
        layout: db.layout, auto: true, isHeading: c.isHeading, headingBefore,
      });
      text += (text ? "\n" : "") + part.text;
      html += part.html;
    });
  }
  return { text, html };
}

async function copyCaptures(caps, toast) {
  if (!caps.length) return;
  const { text, html } = buildCopy(caps);
  try {
    if (window.ClipboardItem && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      })]);
    } else {
      await navigator.clipboard.writeText(text);
    }
    toast.textContent = caps.length === 1 ? "Copied. Paste it into your document." : `${caps.length} passages copied. Paste them into your document.`;
  } catch {
    toast.textContent = "Couldn’t copy. Try Share instead.";
  }
  setTimeout(() => { toast.textContent = ""; }, 3500);
}

function shownCaptures() {
  return shown.flatMap((p) => p.ids.map(capById).filter(Boolean));
}

// ---------- notes ----------

function pageKey(p) { const n = parseInt(p, 10); return Number.isFinite(n) ? n : 1e9; }

function renderNotes() {
  const q = $("search").value.trim().toLowerCase();
  const caps = db.captures.filter((c) => !q || c.text.toLowerCase().includes(q));
  $("notesEmpty").hidden = caps.length > 0;
  const list = $("notesList");
  list.innerHTML = "";
  const groups = new Map();
  for (const c of caps) {
    if (!groups.has(c.bookId)) groups.set(c.bookId, []);
    groups.get(c.bookId).push(c);
  }
  for (const [bookId, cs] of groups) {
    const book = db.books.find((b) => b.id === bookId);
    const g = document.createElement("div");
    g.className = "group";
    const cite = citeOf(book);
    g.innerHTML = `<h2>${esc(book ? book.title || book.authors || "Book" : "No book")}</h2>${cite ? `<p class="cite serif">${cite.html}</p>` : ""}`;
    cs.sort((a, b) => pageKey(a.page) - pageKey(b.page) || a.at - b.at);
    let page = null;
    let ol = null;
    for (const c of cs) {
      if (c.page !== page || !ol) {
        page = c.page;
        const h = document.createElement("h4");
        h.textContent = page ? `Page ${page}` : "No page";
        g.appendChild(h);
        ol = document.createElement("ol");
        ol.className = "passages";
        g.appendChild(ol);
      }
      ol.appendChild(passageItem(c, () => { $("notesEmpty").hidden = db.captures.length > 0; renderScanBar(); }, $("toast2")));
    }
    list.appendChild(g);
  }
}

// ---------- book ----------

function renderBook() {
  const b = activeBook();
  const f = $("bookForm");
  for (const k of ["title", "authors", "year", "edition", "publisher"]) f.elements[k].value = b ? b[k] || "" : "";
  f.elements.style.value = b ? b.style || "OSCOLA" : "OSCOLA";
  renderBookPreview();
  const ul = $("bookList");
  ul.innerHTML = "";
  for (const bk of db.books) {
    const li = document.createElement("li");
    li.className = bk.id === db.activeBook ? "active" : "";
    const n = db.captures.filter((c) => c.bookId === bk.id).length;
    li.innerHTML = `<button>${esc(bk.title || bk.authors || "Untitled")} <span class="muted small">${n} passage${n === 1 ? "" : "s"}</span></button><button class="del">Delete</button>`;
    li.querySelector("button").addEventListener("click", () => { db.activeBook = bk.id; save(); renderBook(); });
    li.querySelector(".del").addEventListener("click", () => {
      db.books = db.books.filter((x) => x.id !== bk.id);
      db.captures.forEach((c) => { if (c.bookId === bk.id) c.bookId = null; });
      if (db.activeBook === bk.id) db.activeBook = db.books[0] ? db.books[0].id : null;
      save(); renderBook();
    });
    ul.appendChild(li);
  }
}

function renderBookPreview() {
  const cite = citeOf(activeBook());
  $("bookPreview").innerHTML = cite ? cite.html : "";
}

function onBookInput() {
  const f = $("bookForm");
  let b = activeBook();
  const empty = ["title", "authors", "year", "edition", "publisher"].every((k) => !f.elements[k].value.trim());
  if (!b && empty) return;
  if (!b) { b = { id: uid() }; db.books.push(b); db.activeBook = b.id; }
  for (const k of ["title", "authors", "year", "edition", "publisher"]) b[k] = f.elements[k].value.trim();
  b.style = f.elements.style.value;
  save();
  renderBookPreview();
}

// ---------- wiring ----------

$("shutter").addEventListener("click", captureFromCamera);
$("takePhoto").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; });
$("pickPhotos").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; });
$("toNotes").addEventListener("click", () => show("notes"));
$("toBook").addEventListener("click", () => show("book"));
$("resultBack").addEventListener("click", () => show("scan"));
$("resultDone").addEventListener("click", () => show("scan"));
$("notesBack").addEventListener("click", () => show("scan"));
$("bookBack").addEventListener("click", () => show("scan"));
$("bookNew").addEventListener("click", () => { db.activeBook = null; save(); renderBook(); $("bookForm").elements.title.focus(); });
$("bookForm").addEventListener("input", onBookInput);
$("bookForm").addEventListener("submit", (e) => { e.preventDefault(); show("scan"); });
$("search").addEventListener("input", renderNotes);
$("copyPage").addEventListener("click", () => copyCaptures(shownCaptures(), $("toast")));
$("notesCopy").addEventListener("click", () => {
  const q = $("search").value.trim().toLowerCase();
  const caps = db.captures.filter((c) => !q || c.text.toLowerCase().includes(q))
    .sort((a, b) => String(a.bookId).localeCompare(String(b.bookId)) || pageKey(a.page) - pageKey(b.page) || a.at - b.at);
  copyCaptures(caps, $("toast2"));
});
$("sharePage").addEventListener("click", async () => {
  const { text } = buildCopy(shownCaptures());
  if (navigator.share) { try { await navigator.share({ text }); } catch { /* closed */ } }
  else copyCaptures(shownCaptures(), $("toast"));
});
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => { db.layout = b.dataset.layout; save(); renderLayout(); }));
document.addEventListener("visibilitychange", () => { if (camera) camera.pause(document.hidden || current !== "scan" || busy); });

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

renderScanBar();
initCamera();

// For tests: read a picture by URL without the camera.
window.marqitReadUrl = async (url) => {
  const blob = await (await fetch(url)).blob();
  readFiles([new File([blob], "test.jpg", { type: blob.type || "image/jpeg" })]);
};
