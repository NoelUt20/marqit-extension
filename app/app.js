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
import { formatCitation, hasSource } from "../extension/src/citation.js";
import { blocks, buildDoc } from "./notes.js";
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
  if (camera) camera.pause(name !== "scan");
  if (name === "result") renderSession();
  if (name === "notes") renderNotes();
  if (name === "book") renderBook();
  if (name === "scan") renderScanBar();
}

// ---------- scan ----------
//
// Scanning never waits for reading: each capture joins a queue and is read
// in the background while you turn to the next page. The line above the
// shutter says how many pages are done; tap it to see the notes.

let camera = null;
let lastState = null;
const queue = [];          // jobs waiting: { pageRef, run }
let reading = null;        // the page being read now

function setHint(text) { $("hint").textContent = text; }

function renderScanBar() {
  const b = activeBook();
  $("bookName").textContent = b ? (b.title || b.authors || "Book") : "Add book";
  const n = db.captures.length;
  $("noteCount").textContent = n ? String(n) : "";
  renderQueue();
}

function renderQueue() {
  const done = session.filter((p) => p.state === "done").length;
  const waiting = session.filter((p) => p.state === "reading" || p.state === "waiting").length;
  const el = $("queue");
  el.hidden = !session.length;
  const parts = [];
  if (done) parts.push(`${done} page${done === 1 ? "" : "s"} read`);
  if (waiting) parts.push(`reading ${waiting}…`);
  el.textContent = parts.join(" · ") || "";
}

function onLiveState(s) {
  lastState = s;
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
    if (Math.max(width, height) < 1800) setHint("Tip: for small print, Photos → Take Photo gives a sharper picture.");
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

// One entry per page in this session: { id, state, page, ids, error }
let session = [];

function enqueue(run) {
  const entry = { id: uid(), state: "waiting", page: "", ids: [], book: db.activeBook };
  session.push(entry);
  queue.push({ entry, run });
  renderQueue();
  if (current === "result") renderSession();
  pump();
}

async function pump() {
  if (reading || !queue.length) return;
  const job = queue.shift();
  reading = job.entry;
  job.entry.state = "reading";
  renderQueue();
  if (current === "result") renderSession();
  try {
    const r = await job.run(({ stage, progress: p }) => {
      job.entry.progress = stage === "Reading" && p != null ? Math.round(p * 100) : job.entry.progress;
    });
    keepPage(job.entry, r);
    job.entry.state = "done";
  } catch (e) {
    console.error(e);
    job.entry.state = "failed";
    job.entry.error = e.userMessage || "Couldn’t read this page. Try again with the page flat and in good light.";
  }
  reading = null;
  renderQueue();
  renderScanBar();
  if (current === "result") renderSession();
  pump();
}

// Save what was read straight away, so nothing is lost.
function keepPage(entry, r) {
  const at = Date.now();
  entry.page = r.page || "";
  r.passages.forEach((p, order) => {
    const c = {
      id: uid(), bookId: entry.book, page: entry.page, at, order,
      text: p.text, html: p.html || null, colour: p.colour || "yellow",
      uncertain: p.uncertain || [], isHeading: p.isHeading || 0, heading: p.heading || null,
    };
    db.captures.push(c);
    entry.ids.push(c.id);
  });
  save();
}

async function captureFromCamera() {
  if (!camera) return;
  $("shutter").disabled = true;
  const shot = await camera.capture();
  $("shutter").disabled = false;
  $("scan").classList.remove("flash"); void $("scan").offsetWidth; $("scan").classList.add("flash");
  setHint("Captured. Turn the page.");
  enqueue((onProgress) => readCanvas(shot.ctx, shot.w, shot.h, { bands: true, onProgress }));
}

function readFiles(files) {
  for (const f of [...files]) enqueue((onProgress) => readPhoto(f, { onProgress }));
}

// ---------- session ----------

function capById(id) { return db.captures.find((c) => c.id === id); }

function passageHtml(c) {
  if (c.html) return c.html; // built from escaped text in photo.js
  let h = esc(c.text);
  for (const u of new Set(c.uncertain || [])) {
    if (u.length < 2) continue;
    const re = new RegExp(`(^|[\\s(«"”])(${esc(u).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[\\s,.;:!?)»"”])`, "g");
    h = h.replace(re, '$1<span class="unsure">$2</span>');
  }
  return h;
}

// Editing: the text is saved when you leave it; emptied, the passage goes.
function editable(el, c, after) {
  const before = el.innerText.replace(/\s+/g, " ").trim();
  el.addEventListener("blur", () => {
    const now = el.innerText.replace(/\s+/g, " ").trim();
    if (now === before) return;
    if (!now) db.captures = db.captures.filter((x) => x.id !== c.id);
    else { c.text = now; c.html = null; c.uncertain = []; }
    save();
    after && after();
  });
}

function passageItem(c, toast, after) {
  const li = document.createElement("li");
  li.innerHTML = `<div class="quote" contenteditable="true" spellcheck="true" lang="sv">${passageHtml(c)}</div>
    <div class="links"><span class="mark ${esc(c.colour)}"></span><button data-act="copy">Copy</button><button data-act="remove">Remove</button></div>`;
  editable(li.querySelector(".quote"), c, after);
  li.querySelector('[data-act="copy"]').addEventListener("click", () => copyCaptures([c], toast));
  li.querySelector('[data-act="remove"]').addEventListener("click", () => {
    db.captures = db.captures.filter((x) => x.id !== c.id); save();
    after && after();
  });
  return li;
}

// Notes on screen, in the same structure as they are copied.
function renderBlocks(box, caps, toast, after) {
  let ol = null;
  for (const b of blocks(caps)) {
    if (b.kind === "heading") {
      ol = null;
      const h = document.createElement("p");
      h.className = `nh l${b.level}`;
      h.textContent = b.text;
      box.appendChild(h);
    } else if (b.kind === "terms") {
      ol = null;
      const p = document.createElement("p");
      p.className = "terms";
      p.innerHTML = "<b>Key terms</b>";
      b.caps.forEach((c, i) => {
        if (i) { const s = document.createElement("span"); s.className = "sep"; s.textContent = " · "; p.appendChild(s); }
        const t = document.createElement("span");
        t.className = "term"; t.contentEditable = "true"; t.lang = "sv";
        t.innerHTML = passageHtml(c);
        editable(t, c, after);
        p.appendChild(t);
      });
      box.appendChild(p);
    } else {
      if (!ol) { ol = document.createElement("ol"); ol.className = "passages"; box.appendChild(ol); }
      ol.appendChild(passageItem(b.caps[0], toast, after));
    }
  }
}

function renderSession() {
  const box = $("pages");
  box.innerHTML = "";
  const cite = citeOf(activeBook());
  $("resultSource").innerHTML = cite
    ? cite.html
    : `No book set. <button class="plain" id="addBookInline" style="text-decoration:underline">Add book</button> for the citation.`;
  const add = $("addBookInline");
  if (add) add.addEventListener("click", () => show("book"));
  $("resultEmpty").hidden = session.length > 0;

  for (const pg of session) {
    const head = document.createElement("div");
    head.className = "pagehead";
    if (pg.state === "done") {
      head.innerHTML = `<span>Page <input class="page" inputmode="numeric" placeholder="–" aria-label="Page number" value="${esc(pg.page)}"></span>`;
      head.querySelector("input").addEventListener("change", (e) => {
        pg.page = e.target.value.trim();
        for (const id of pg.ids) { const c = capById(id); if (c) c.page = pg.page; }
        save();
      });
    } else {
      head.innerHTML = `<span>${pg.state === "failed" ? "Page not read" : pg.state === "reading" ? `Reading${pg.progress ? ` ${pg.progress}%` : ""}…` : "Waiting…"}</span>`;
    }
    box.appendChild(head);
    if (pg.state === "failed") { const p = document.createElement("p"); p.className = "failed"; p.textContent = pg.error; box.appendChild(p); continue; }
    if (pg.state !== "done") continue;
    const caps = pg.ids.map(capById).filter(Boolean);
    if (!caps.length) { const p = document.createElement("p"); p.className = "failed"; p.textContent = "No highlights found on this page."; box.appendChild(p); continue; }
    renderBlocks(box, caps, $("toast"), () => { renderSession(); renderScanBar(); });
  }
  renderLayout();
}

function renderLayout() {
  document.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layout === db.layout)));
}

// ---------- copying ----------

function buildCopy(caps) {
  return buildDoc(caps, (bookId) => citeOf(db.books.find((b) => b.id === bookId)), db.layout);
}

async function copyCaptures(caps, toast) {
  if (!caps.length) { toast.textContent = "Nothing to copy yet."; return; }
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
    toast.textContent = caps.length === 1 ? "Copied. Paste it into your document." : `${caps.length} passages copied as notes. Paste them into your document.`;
  } catch {
    toast.textContent = "Couldn’t copy. Try Share instead.";
  }
  setTimeout(() => { toast.textContent = ""; }, 3500);
}

function sessionCaptures() {
  return session.flatMap((p) => p.ids.map(capById).filter(Boolean));
}

// ---------- notes (everything kept) ----------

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
    const pages = new Map();
    for (const c of cs) { if (!pages.has(c.page)) pages.set(c.page, []); pages.get(c.page).push(c); }
    const keys = [...pages.keys()].sort((a, b) => (parseInt(a, 10) || 1e9) - (parseInt(b, 10) || 1e9));
    for (const k of keys) {
      const h = document.createElement("h4");
      h.textContent = k ? `Page ${k}` : "No page";
      g.appendChild(h);
      renderBlocks(g, pages.get(k), $("toast2"), () => { renderNotes(); renderScanBar(); });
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
$("queue").addEventListener("click", () => show("result"));
$("takePhoto").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; show("result"); });
$("pickPhotos").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; });
$("toNotes").addEventListener("click", () => show("notes"));
$("toBook").addEventListener("click", () => show("book"));
$("resultBack").addEventListener("click", () => show("scan"));
$("newSession").addEventListener("click", () => {
  // Clears this list only; everything stays in Notes.
  session = session.filter((p) => p.state === "reading" || p.state === "waiting");
  renderSession(); renderQueue();
});
$("notesBack").addEventListener("click", () => show("scan"));
$("bookBack").addEventListener("click", () => show("scan"));
$("bookNew").addEventListener("click", () => { db.activeBook = null; save(); renderBook(); $("bookForm").elements.title.focus(); });
$("bookForm").addEventListener("input", onBookInput);
$("bookForm").addEventListener("submit", (e) => { e.preventDefault(); show("scan"); });
$("search").addEventListener("input", renderNotes);
$("copyPage").addEventListener("click", () => copyCaptures(sessionCaptures(), $("toast")));
$("notesCopy").addEventListener("click", () => {
  const q = $("search").value.trim().toLowerCase();
  copyCaptures(db.captures.filter((c) => !q || c.text.toLowerCase().includes(q)), $("toast2"));
});
$("sharePage").addEventListener("click", async () => {
  const caps = sessionCaptures();
  if (!caps.length) return;
  const { text } = buildCopy(caps);
  if (navigator.share) { try { await navigator.share({ text }); } catch { /* closed */ } }
  else copyCaptures(caps, $("toast"));
});
document.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => { db.layout = b.dataset.layout; save(); renderLayout(); }));
document.addEventListener("visibilitychange", () => { if (camera) camera.pause(document.hidden || current !== "scan"); });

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
window.marqitSession = () => session;
