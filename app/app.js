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
// The new reader (PaddleOCR, see paddle.js) is loaded only when it is used.
const paddle = () => import("./paddle.js");

// The new reader runs in its own worker (readworker.js), so the camera and
// buttons keep moving while a page is read. If workers can't load modules
// (old browsers), it runs on the page as before.
let rw = null, rwId = 0, rwReady = null;
const rwJobs = new Map();
// The reader uses several processor cores where it can. If that fails to start
// on this phone, or the app dies in the middle of a page three times in a row,
// it uses one core from then on: slower, but it works.
const ONE_CORE = "marqit-one-core", UNFINISHED = "marqit-unfinished";
const oneCore = () => localStorage.getItem(ONE_CORE) === "1";
if (+localStorage.getItem(UNFINISHED) >= 3) localStorage.setItem(ONE_CORE, "1");

function readerWorker() {
  if (rw !== null) return rw;
  try {
    const w = rw = new Worker(new URL(`./readworker.js${oneCore() ? "?threads=1" : ""}`, import.meta.url), { type: "module" });
    rwReady = new Promise((ready) => {
      w.onmessage = (e) => {
        const { id, progress, result, error, warm, threads } = e.data;
        if (warm) {
          if (threads && !oneCore()) {
            localStorage.setItem(ONE_CORE, "1");
            w.terminate(); rw = null;
            readerWorker();
            return ready(rwReady);
          }
          return ready();
        }
        const job = rwJobs.get(id);
        if (!job) return;
        if (progress) return job.onProgress && job.onProgress(progress);
        rwJobs.delete(id);
        error ? job.reject(new Error(error)) : job.resolve(result);
      };
      w.onerror = () => { for (const j of rwJobs.values()) j.reject(new Error("worker failed")); rwJobs.clear(); rw = false; ready(); };
    });
    w.postMessage({ warm: true });
  } catch { rw = false; }
  return rw;
}
async function readInWorker(msg, transfer, onProgress, fallback) {
  if (readerWorker()) { onProgress && onProgress({ stage: "Starting the reader" }); await rwReady; }
  const w = rw;
  if (!w) return fallback();
  const id = ++rwId;
  if (!oneCore()) localStorage.setItem(UNFINISHED, String((+localStorage.getItem(UNFINISHED) || 0) + 1));
  try {
    return await new Promise((resolve, reject) => {
      rwJobs.set(id, { resolve, reject, onProgress });
      w.postMessage({ id, ...msg }, transfer);
    });
  } finally { localStorage.removeItem(UNFINISHED); }
}
import { formatCitation, hasSource } from "../extension/src/citation.js";
import { blocks, buildDoc, buildParas } from "./notes.js";
import * as gdocs from "./gdocs.js";
import { putImage, getImage, dropImage, toJpeg } from "./images.js";
import { startCamera } from "./camera.js";
import { startOverlay } from "./overlay.js";
import * as motion from "./motion.js";
import { barInFrame, readLine, appendLine } from "./line.js";
import * as ai from "../extension/src/ai.js";

const $ = (id) => document.getElementById(id);
const KEY = "marqit-app";
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// ---------- storage (this phone only) ----------

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "{}");
    const db = { books: [], activeBook: null, captures: [], layout: "bullets", ...d };
    // 0.9.2: notes are an outline, bullets by default (Noel's choice)
    if (!db.outline) { db.layout = "bullets"; db.outline = 1; }
    return db;
  } catch { return { books: [], activeBook: null, captures: [], layout: "bullets", outline: 1 }; }
}
let db = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(db));
const activeBook = () => db.books.find((b) => b.id === db.activeBook) || null;
const bookSource = (b) => (b ? { kind: "book", ...b } : null);
const citeOf = (b) => (b && hasSource(bookSource(b)) ? formatCitation(bookSource(b), b.style || "OSCOLA") : null);

// ---------- views ----------

// Four places, always one tap away in the bar at the bottom: Scan, Notes
// ("result" is what was just scanned, "notes" is everything), Library, Settings.
const views = ["scan", "result", "notes", "book", "settings", "doc"];
const TAB = { notes: "result", doc: "settings" };
let current = "scan";
function show(name) {
  const prev = current;
  current = name;
  // The camera stays where it is, under the other views.
  for (const v of views) if (v !== "scan") $(v).hidden = v !== name;
  if (name !== "scan" && name !== prev) motion.enterView($(name));
  document.querySelectorAll("#tabs [data-go]").forEach((b) => {
    if (b.dataset.go === (TAB[name] || name)) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (camera) camera.pause(name !== "scan");
  if (name === "result") { renderSession(); if (prev !== name) motion.stagger($("pages").children); }
  if (name === "notes") renderNotes();
  if (name === "book") renderBook();
  if (name === "settings") renderSettings();
  if (name === "doc") renderGdoc();
  if (name === "scan") renderScanBar();
}

// ---------- settings, and the words of the notes ----------

const press = (attr, value) => document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute(`data-${attr}`) === value)));
const rewriting = () => db.words === "rewritten" && !!db.aiKey;

function renderChoices() {
  press("layout", db.layout);
  press("words", db.words || "asis");
  const note = db.words !== "rewritten" ? ""
    : db.aiKey ? "Rewritten notes are marked “rewritten”, so you never quote them as the book’s own words."
    : `Rewriting needs AI, which is not switched on yet. Until you add a key ${$("setup").hidden ? "below" : "in Settings"}, the text stays as is.`;
  document.querySelectorAll("[data-words-note]").forEach((p) => { p.textContent = note; p.hidden = !note; });
}

function renderSettings() {
  renderChoices();
  renderCloud();
  const g = db.gdoc || {};
  $("docName").textContent = g.id ? (g.title || "Connected") : "Not connected";
  $("aiKey").value = db.aiKey || "";
  $("aiState").textContent = db.aiKey ? "On. AI reads your page photos, and marqit points out words where the ordinary reader disagrees." : "Off. Photos are read on this phone.";
  if (camera && camera.info) {
    const i = camera.info();
    $("camInfo").textContent = `Camera: ${i.width}×${i.height}, flash ${i.torch ? "yes" : "no"}, zoom ${i.zoom}${i.label ? `, ${i.label}` : ""}.${gdocs.why() ? ` Google sign-in: ${gdocs.why()}.` : ""}`;
  }
}

// Passages in plainer words, kept next to the book's own. Returns why not, if
// it couldn't be done: the notes then stay as is.
async function rewriteCaps(caps) {
  const list = caps.filter((c) => c && c.text && !c.isHeading && !c.rewritten);
  if (!rewriting() || !list.length) return "";
  try {
    const was = list.map((c) => c.text);
    const out = await ai.rewrite(db.aiKey, was);
    // corrected in the meantime: that rewriting no longer belongs to it
    list.forEach((c, i) => { if (c.text === was[i]) c.rewritten = out[i]; });
    save();
    return "";
  } catch (e) { return e.why || "the AI did not answer"; }
}
// The notes as they go out: rewritten when that is chosen, and saying so.
const asChosen = (caps) => (rewriting() ? caps.map((c) => (c.rewritten && !c.isHeading ? { ...c, text: `${c.rewritten} (rewritten)`, html: null } : c)) : caps);

// ---------- scan ----------
//
// Scanning never waits for reading: each capture joins a queue and is read
// in the background while you turn to the next page. The line above the
// shutter says how many pages are done; tap it to see the notes.

let camera = null;
let lastState = null;
const queue = [];          // jobs waiting: { pageRef, run }
let reading = null;        // the page being read now

function setHint(text, isReady = false) {
  motion.swapText($("hint"), text);
  $("info").classList.toggle("ready", isReady);
}
let overlayView = null;
let lastThumb = "";

function renderScanBar() {
  renderQueue();
}

function renderQueue() {
  keepSession();
  const done = session.filter((p) => p.state === "done" && p.kind !== "lines").length;
  const rows = session.filter((p) => p.kind === "lines").reduce((n, p) => n + p.ids.length, 0);
  const waiting = session.filter((p) => p.state === "reading" || p.state === "waiting").length;
  // The stack bottom left: the last page captured, with how many so far.
  const n = done + rows;
  const badge = $("stackCount");
  if (badge.textContent !== String(n) && n) { badge.hidden = false; badge.textContent = String(n); motion.pop(badge); }
  badge.hidden = !n;
  if (lastThumb) $("stackImg").src = lastThumb;
  $("reading").hidden = !waiting || mode === "line";
  $("reading").textContent = waiting > 1 ? `Reading ${waiting}` : "Reading";
}

// Auto: when the page is steady, sharp enough and has highlights for about
// two thirds of a second, it is captured by itself. It then waits for the
// picture to change (the page turned) before it captures again.
let auto = localStorage.getItem("marqit-auto") !== "off";
let armed = true;
let moved = 0;   // movement since the last capture
let shotBands = []; // where the highlights were in the last picture taken

// Is the camera now on other highlights than in the last picture? Moving
// from page 50 to the facing page 51 hardly changes the blurred picture,
// but the highlighted lines move away. The lines are followed from one
// look to the next (small shifts only: lines of text repeat, so a big shift
// would always line some of them up), and the shifts are added up. Gone
// more than a third of the view sideways or up/down: another page.
// Returns "same", "far" (followed there) or "other" (lost track).
let shotOff = { x: 0, y: 0 };
function otherView(bands, grid) {
  if (!bands || !bands.length || !shotBands.length || !grid) return "same";
  const overlap = (a, b) => {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w <= 0 || h <= -1) return 0;
    return w / Math.max(a.x1 - a.x0, b.x1 - b.x0);
  };
  const lim = { x: grid.w * 0.15, y: grid.h * 0.12 };
  const wide = (l) => [...l].sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0)).slice(0, 5);
  const shifts = [{ dx: 0, dy: 0 }];
  for (const b of wide(bands)) for (const o of wide(shotBands)) {
    for (const dx of [o.x0 - b.x0, o.x1 - b.x1]) {
      const dy = o.y0 - b.y0;
      if (Math.abs(dx) <= lim.x && Math.abs(dy) <= lim.y) shifts.push({ dx, dy });
    }
  }
  let best = null;
  for (const { dx, dy } of shifts) {
    const moved = bands.map((b) => ({ x0: b.x0 + dx, x1: b.x1 + dx, y0: b.y0 + dy - 2, y1: b.y1 + dy + 2 }));
    const near = moved.filter((b) => shotBands.some((o) => overlap(b, o) > 0.5)).length;
    const was = shotBands.filter((o) => moved.some((b) => overlap(b, o) > 0.5)).length;
    const score = Math.min(near / bands.length, was / shotBands.length);
    // most of what is seen now was there before, and most of what was there is still seen
    // (when lines leave or enter at the edge while moving, the smaller share counts less)
    const ok = (near >= 2 || bands.length === 1) && near / bands.length >= 0.5 && was / shotBands.length >= 0.35;
    if (ok && (!best || score > best.score || (score === best.score && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy)))) best = { dx, dy, score };
  }
  if (!best) return "other";
  shotOff.x += best.dx; shotOff.y += best.dy;
  shotBands = bands.slice();
  return Math.abs(shotOff.x) > grid.w * 0.33 || Math.abs(shotOff.y) > grid.h * 0.33 ? "far" : "same";
}
let readySince = 0;

function onLiveState(s) {
  lastState = s;
  if (current !== "scan") { readySince = 0; return; }
  if (mode === "line") { overlayView && overlayView.clear(); return onLineState(s); }
  const ready = s.highlights && s.steady && !s.dark;
  overlayView && overlayView.update({ ...s, ready: ready && armed });
  $("shutter").classList.toggle("ready", ready && armed);
  // Re-armed once the picture has changed enough since the last capture
  // (the page turned), counting all small movements together.
  moved += s.motion;
  if (!armed) {
    const ov = otherView(s.bands, s.grid);
    if (ov === "far" || (ov === "other" && s.steady)) armed = true;
  }
  if (moved > 60 || !s.highlights) armed = true;
  const lines = s.bands ? s.bands.length : 0;
  const found = `${lines} marked line${lines === 1 ? "" : "s"}`;
  if (s.dark) setHint("Too dark. Turn on a lamp");
  else if (!s.highlights) setHint(armed ? "Point at a marked page" : "Got it. Next page");
  else if (!armed) setHint("Got it. Next page");
  else if (!s.steady) setHint(`${found}. Hold still`);
  else setHint(auto ? `${found}. Scanning` : `${found}. Tap the button`, true);
  if (!auto || !ready || !armed) { readySince = 0; setProgress(0); return; }
  if (!readySince) { readySince = Date.now(); spin(); return; }
  if (Date.now() - readySince > 600) {
    readySince = 0;
    armed = false;
    setProgress(0);
    captureFromCamera();
  }
}

// The shutter ring fills while it gets ready to capture.
function setProgress(p) { $("shutter").style.setProperty("--p", String(p)); }
function spin() {
  if (!readySince) return setProgress(0);
  setProgress(Math.min(1, (Date.now() - readySince) / 600));
  requestAnimationFrame(spin);
}

async function initCamera() {
  camera = startCamera({ video: $("video"), overlay: $("overlay"), onState: onLiveState });
  overlayView = startOverlay($("overlay"), $("video"));
  try {
    const { width, height } = await camera.open();
    $("shutter").disabled = false;
    setHint("Point at a marked page");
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

// Where each unsure word is in its photographed line (kept while the app
// is open; the pictures are not stored).
const unsureAt = new Map();

// One entry per page in this session: { id, state, page, ids, error }.
// Kept for the tab's life, so a trip to Google's sign-in page loses nothing.
let session = [];
try { session = JSON.parse(sessionStorage.getItem("marqit-session") || "[]").filter((p) => p.state === "done"); } catch { session = []; }
const keepSession = () => sessionStorage.setItem("marqit-session", JSON.stringify(session.filter((p) => p.state === "done")));

const pictures = new Map(); // entry id -> the picture that was read (kept while the app is open)

// Photos for checking: every page photo and every line the bar read is
// kept on the phone (IndexedDB) until it has gone into the photos section
// at the bottom of the Google Doc. db.checks: [{ id, kind, page, at, label }]
const photosOn = () => !!(gdocOn() && db.gdoc.photos !== false);
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
async function keepCheck(kind, canvasOrBlob, page, label) {
  if (!photosOn() || !canvasOrBlob) return;
  try {
    let cv = canvasOrBlob;
    if (!(cv instanceof HTMLCanvasElement)) {
      const bm = await createImageBitmap(canvasOrBlob);
      cv = document.createElement("canvas"); cv.width = bm.width; cv.height = bm.height;
      cv.getContext("2d").drawImage(bm, 0, 0); bm.close && bm.close();
    }
    const blob = await toJpeg(cv, kind === "line" ? 1400 : 1600);
    const id = "chk-" + uid();
    await putImage(id, blob);
    db.checks = [...(db.checks || []), { id, kind, page: page || "", at: Date.now(), label }];
    save();
  } catch (e) { console.error("photo for checking not kept", e); }
}
const firstWords = (t) => { const w = String(t || "").split(/\s+/).slice(0, 6).join(" "); return w.length < String(t || "").length ? `${w} …` : w; };

function enqueue(run, picture) {
  const entry = { id: uid(), state: "waiting", page: "", ids: [], book: db.activeBook };
  if (picture) pictures.set(entry.id, picture);
  session.push(entry);
  queue.push({ entry, run });
  renderQueue();
  if (current === "result") renderSession();
  pump();
}

// The reader does one thing at a time: page reads and line reads take turns.
let chain = Promise.resolve();
function serial(fn) { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; }

async function pump() {
  if (reading || !queue.length) return;
  const job = queue.shift();
  reading = job.entry;
  job.entry.state = "reading";
  renderQueue();
  if (current === "result") renderSession();
  try {
    let t0 = 0;
    // AI reads the photo at the same time as the phone does
    const seeing = db.aiKey && pictures.has(job.entry.id)
      ? Promise.resolve(pictures.get(job.entry.id)).then((b) => ai.readPage(db.aiKey, b)).then((v) => ({ v }), (e) => ({ why: e.why || "the AI could not open the photo" })) : null;
    const own = serial(() => { t0 = performance.now(); return job.run(({ stage, progress: p }) => {
      job.entry.stage = stage;
      job.entry.progress = p != null ? Math.round(p * 100) : job.entry.progress;
    }); });
    const seen = seeing && await seeing;
    let r = await (seen && seen.v ? own.catch(() => ({ page: "", passages: [] })) : own);
    if (seen && seen.v) r = ai.compare(seen.v, r);
    job.entry.aiMissing = seen && seen.why;
    job.entry.ms = Math.round(performance.now() - t0);
    job.entry.engine = r.engine || "classic";
    job.entry.fellBack = !!r.fellBack;
    job.entry.cloudError = r.cloudError || null;
    keepPage(job.entry, r);
    job.entry.notRewritten = await rewriteCaps(job.entry.ids.map(capById));
    job.entry.state = "done";
    if (photosOn() && pictures.has(job.entry.id)) {
      const caps = job.entry.ids.map(capById).filter((c) => c && !c.isHeading);
      const n = caps.length;
      await keepCheck("page", await pictures.get(job.entry.id), job.entry.page,
        `${job.entry.page ? `s. ${job.entry.page}` : "Page"} · page photo · ${n} highlight${n === 1 ? "" : "s"}${n ? `, first: “${firstWords(caps[0].text)}”` : ""} · ${hhmm(Date.now())}`);
    }
    autoSend();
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
  // No page number found (many books print it only at the foot, or not on
  // a chapter's first page): the page after the one captured before it.
  let page = /^0+$/.test(r.page || "") ? "" : r.page || "";
  // A stray digit read as the page ("3" among pages 532–546): not believed
  // when two or more pages read before it are all far away.
  const others = session.filter((p) => p !== entry && p.book === entry.book && p.state === "done" && /^\d+$/.test(p.page || "")).map((p) => +p.page);
  if (page && page.length < 3 && others.length > 1 && others.every((n) => n - page > 100)) page = "";
  if (!page) {
    const prev = [...session].reverse().find((p) => p !== entry && p.state === "done" && /^\d+$/.test(p.page || ""));
    if (prev) page = String(+prev.page + 1);
  }
  entry.page = page;
  // The same the other way round: a stray digit on the first pages, seen for
  // what it is once two later pages agree. No number is better than a wrong one.
  if (page.length > 2 && others.some((n) => Math.abs(n - page) <= 100)) {
    for (const p of session) {
      if (p === entry || p.typed || p.book !== entry.book || p.state !== "done" || !/^\d{1,2}$/.test(p.page || "") || page - p.page <= 100) continue;
      p.page = "";
      for (const id of p.ids) { const c = capById(id); if (c) c.page = ""; }
    }
  }
  // The page's own headings go into the outline too, highlighted or not
  // ("3.2.2 Riksdagen" with nothing under it yet), in their place on the page.
  // The page number on its own is not a heading.
  const number = (h) => !!h && !!r.page && h.text.trim() === String(r.page);
  if (r.heads) r.heads = r.heads.filter((h) => !number(h));
  for (const p of r.passages) if (number(p.heading)) p.heading = null;
  let items = r.passages;
  if (r.heads && r.heads.length && r.passages.every((p) => p.y != null)) {
    items = [...r.heads.map((h) => ({ text: h.text, isHeading: h.level, y: h.y, colour: "yellow" })), ...r.passages].sort((a, b) => a.y - b.y);
  }
  items.forEach((p, order) => {
    const c = {
      id: uid(), bookId: entry.book, page: entry.page, at, order,
      text: p.text, html: p.html || null, colour: p.colour || "yellow",
      uncertain: p.uncertain || [], other: p.other || null, onlyBy: p.onlyBy || null, isHeading: p.isHeading || 0, heading: p.heading || null,
      chapter: r.chapter || null,
    };
    db.captures.push(c);
    entry.ids.push(c.id);
    if (p.unsureAt && p.unsureAt.length) unsureAt.set(c.id, p.unsureAt);
  });
  save();
}

// Which reader reads pages: "new" (PaddleOCR) or "classic" (Tesseract).
// If the new one fails (old phone, out of memory), the classic one takes over.
let reader = localStorage.getItem("marqit-reader") === "classic" ? "classic" : "new";
function readWith(newRun, classicRun) {
  if (reader !== "new" && !gdocs.cloudOn()) return async (onProgress) => ({ ...(await classicRun(onProgress)), engine: "classic" });
  return async (onProgress) => {
    try { return await newRun(onProgress); } catch (e) {
      console.error("new reader failed, using classic", e);
      return { ...(await classicRun(onProgress)), engine: "classic", fellBack: true };
    }
  };
}

// "Read with Google" (a test): the words are read by Google Cloud Vision, the
// highlights are still found on the phone. Google gives 1,000 pages a month
// for free; marqit stops at 900 and reads on the phone for the rest of it.
const CLOUD_MAX = 900;
const cloudUsed = () => { const [m, n] = (localStorage.getItem("marqit-cloud-used") || "").split(":"); return m === new Date().toISOString().slice(0, 7) ? +n || 0 : 0; };
// The key for one page, counted; or why this page is read on the phone.
function cloudKey() {
  if (!gdocs.cloudOn()) return {};
  const google = gdocs.visionToken();
  if (!google) return { why: "signed out of Google" };
  if (cloudUsed() >= CLOUD_MAX) return { why: `${CLOUD_MAX} pages used this month` };
  localStorage.setItem("marqit-cloud-used", `${new Date().toISOString().slice(0, 7)}:${cloudUsed() + 1}`);
  renderCloud();
  return { google };
}
async function readPage(msg, transfer, onProgress, fallback) {
  const { google, why } = cloudKey();
  const r = await readInWorker({ ...msg, google }, transfer, onProgress, () => fallback(google));
  if (why || r.cloudError) {
    r.cloudError = why || r.cloudError;
    const signin = /signed out|not allowed/.test(r.cloudError);
    docNote(`Read on the phone: ${r.cloudError}${signin ? ". Tap to sign in" : ""}`, true, signin ? signInAgain : null);
  }
  return r;
}
function renderCloud() {
  $("cloudBtn").setAttribute("aria-pressed", String(gdocs.cloudOn()));
  $("cloudNote").textContent = `Test. Sends each page photo to Google in the EU, which doesn’t store it.${gdocs.cloudOn() ? ` ${cloudUsed()} of ${CLOUD_MAX} pages used this month.` : ""}`;
}

// The small picture that flies into the counter.
function thumbOf(canvas) {
  const k = Math.min(1, 900 / Math.max(canvas.width, canvas.height)), c = document.createElement("canvas");
  c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.6);
}

async function captureFromCamera() {
  if (!camera) return;
  moved = 0;
  if (mode === "line") return captureLine();
  armed = false;
  shotBands = lastState && lastState.bands ? lastState.bands.slice() : [];
  shotOff = { x: 0, y: 0 };
  $("shutter").disabled = true;
  const shot = await camera.capture();
  $("shutter").disabled = false;
  captured(thumbOf(shot.canvas));
  setHint("Got it. Next page");
  const pic = new Promise((res) => shot.canvas.toBlob(res, "image/jpeg", 0.92));
  enqueue(readWith(
    async (onProgress) => {
      const bitmap = await createImageBitmap(shot.canvas);
      return readPage({ bitmap }, [bitmap], onProgress, async (google) => (await paddle()).readCanvasNew(shot.ctx, shot.w, shot.h, { onProgress, google }));
    },
    (onProgress) => readCanvas(shot.ctx, shot.w, shot.h, { bands: true, onProgress }),
  ), pic);
}

// The picture button: the whole view goes into the notes as a picture (a
// diagram, a table), not read as text. It lands where you are in the notes:
// under the page you scanned last.
async function captureImage() {
  if (!camera) return;
  armed = false; readySince = 0;
  shotBands = lastState && lastState.bands ? lastState.bands.slice() : [];
  shotOff = { x: 0, y: 0 };
  const shot = await camera.capture();
  const blob = await toJpeg(shot.canvas);
  const id = uid();
  await putImage(id, blob);
  const url = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  imageUrls.set(id, url);
  const last = [...session].reverse().find((p) => p.state === "done" && p.page);
  const c = { id: uid(), kind: "image", imageId: id, bookId: db.activeBook, page: last ? last.page : "", at: Date.now(), order: 0, text: "", colour: "yellow", uncertain: [] };
  db.captures.push(c);
  save();
  session.push({ id: uid(), state: "done", page: c.page, ids: [c.id], book: db.activeBook, kind: "image" });
  captured(url);
  setHint("Picture added");
  autoSend();
}

function readFiles(files) {
  for (const f of [...files]) enqueue(readWith(
    async (onProgress) => readPage({ blob: f }, [], onProgress, async (google) => (await paddle()).readPhotoNew(f, { onProgress, google })),
    (onProgress) => readPhoto(f, { onProgress }),
  ), Promise.resolve(f));
}

// ---------- capture feedback ----------
//
// Unmistakable: a white flash, a click, a tap of the phone (where iOS
// allows it), the picture shrinking into the counter, and the counter
// jumping.

let audio = null;
function click() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
    const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
    o.type = "square"; o.frequency.setValueAtTime(1800, t); o.frequency.exponentialRampToValueAtTime(400, t + 0.05);
    g.gain.setValueAtTime(0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.09);
  } catch { /* no sound */ }
}
// Wake the sound on the first touch (iOS only plays sound after one).
document.addEventListener("touchend", () => { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {} }, { once: true });

function buzz() {
  if (navigator.vibrate) { navigator.vibrate(40); return; }
  // iOS 18: a switch toggled through its label gives a light tap.
  try { $("hapticLabel").click(); } catch {}
}

function captured(thumbUrl) {
  click(); buzz();
  if (thumbUrl) lastThumb = thumbUrl;
  const sh = $("shutter"); sh.classList.remove("snap"); void sh.offsetWidth; sh.classList.add("snap");
  motion.ripple(sh);
  setTimeout(() => sh.classList.remove("snap"), 200);
  overlayView && overlayView.clear();
  const f = $("flashOverlay"); f.classList.remove("go"); void f.offsetWidth; f.classList.add("go");
  if (thumbUrl) {
    const t = $("flyThumb");
    t.src = thumbUrl; t.hidden = false; t.classList.remove("go"); void t.offsetWidth; t.classList.add("go");
    setTimeout(() => { t.hidden = true; t.classList.remove("go"); }, 800);
  }
  setTimeout(() => { renderQueue(); const q = $("queue"); q.classList.remove("bump"); void q.offsetWidth; q.classList.add("bump"); }, 650);
}

// ---------- line mode ----------
//
// Line up the bar with a line: when it is steady it is read and added to
// the row shown above the shutter. Move to the next line and it is added
// too. "New row" puts the row in the notes and starts a fresh one.

let mode = localStorage.getItem("marqit-mode") === "line" ? "line" : "page";
let row = "", rowColour = null, lineBusy = false, rowShots = [];

function setMode(m) {
  mode = m;
  localStorage.setItem("marqit-mode", m);
  const line = m === "line";
  $("lineBtn").setAttribute("aria-pressed", String(line));
  $("lineBar").hidden = !line;
  $("lineRow").hidden = !line || !row;
  $("newRow").hidden = !line;
  $("picBtn").hidden = line;
  $("photosBtn").hidden = line;
  armed = true; readySince = 0;
  setHint(line ? "Line up the bar with a line of text" : "Point at a marked page");
}

function onLineState(s) {
  moved += s.motion;
  if (moved > 12) armed = true;
  const ready = s.steady && !s.dark && !lineBusy;
  $("shutter").classList.toggle("ready", ready);
  if (s.dark) setHint("More light would help");
  else if (!s.steady) setHint("Hold still");
  else if (!armed) setHint("Move to the next line, or tap New row");
  else setHint(auto ? "Hold still…" : "Tap to read the line");
  if (!auto || !ready || !armed) { readySince = 0; return; }
  if (!readySince) { readySince = Date.now(); return; }
  if (Date.now() - readySince > 500) { readySince = 0; captureLine(); }
}

async function captureLine() {
  if (!camera || lineBusy) return;
  armed = false; lineBusy = true; moved = 0;
  const video = $("video");
  try {
    const r = barInFrame(video, $("lineBar"));
    // the line as the camera saw it, with a little of the lines around it
    let shot = null;
    if (photosOn()) {
      const vw = video.videoWidth, vh = video.videoHeight, pad = r.h * 0.75;
      const y0 = Math.max(0, r.y - pad), y1 = Math.min(vh, r.y + r.h + pad), x0 = Math.max(0, r.x), x1 = Math.min(vw, r.x + r.w);
      shot = document.createElement("canvas"); shot.width = Math.round(x1 - x0); shot.height = Math.round(y1 - y0);
      shot.getContext("2d").drawImage(video, x0, y0, x1 - x0, y1 - y0, 0, 0, shot.width, shot.height);
    }
    const res = await serial(() => readLine(video, r));
    if (res.text.replace(/[^\p{L}\p{N}]/gu, "").length >= 2) {
      row = appendLine(row, res.text);
      rowColour = rowColour || res.colour;
      if (shot) rowShots.push({ shot, text: res.text });
      $("lineText").textContent = row;
      $("lineRow").hidden = false;
      $("lineBar").classList.add("hit");
      captured(null);
      setTimeout(() => $("lineBar").classList.remove("hit"), 450);
    } else {
      setHint("Couldn’t read that line. Hold the phone a little further away so it’s sharp, then pinch to zoom.");
      armed = true;
    }
  } finally { lineBusy = false; }
}

function commitRow() {
  if (!row) return;
  const last = [...session].reverse().find((p) => p.state === "done");
  let entry = session[session.length - 1];
  if (!entry || entry.kind !== "lines") {
    entry = { id: uid(), kind: "lines", state: "done", page: last ? last.page : "", ids: [], book: db.activeBook };
    session.push(entry);
  }
  const c = {
    id: uid(), bookId: entry.book, page: entry.page, at: Date.now(), order: entry.ids.length,
    text: row, html: null, colour: rowColour || "yellow", uncertain: [], isHeading: 0, heading: null,
  };
  db.captures.push(c);
  entry.ids.push(c.id);
  save();
  const shots = rowShots; rowShots = [];
  (async () => {
    for (const s of shots) await keepCheck("line", s.shot, entry.page, `${entry.page ? `s. ${entry.page}` : "Line"} · line · “${firstWords(s.text)}” · ${hhmm(Date.now())}`);
    const why = await rewriteCaps([c]);
    if (why) docNote(`Kept as is, because ${why}.`, true);
    autoSend();
  })();
  row = ""; rowColour = null;
  $("lineText").textContent = "";
  $("lineRow").hidden = true;
  armed = true;
  renderQueue(); renderScanBar();
}

// ---------- session ----------

function capById(id) { return db.captures.find((c) => c.id === id); }

function passageHtml(c) {
  if (c.html) return c.html; // built from escaped text in photo.js
  let h = esc(c.text);
  for (const u of new Set(c.uncertain || [])) {
    if (u.length < 2) continue;
    const re = new RegExp(`(^|[\\s(«"”])(${esc(u).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[\\s,.;:!?)»"”])`, "g");
    h = h.replace(re, '$1<span class="unsure" contenteditable="false">$2</span>');
  }
  return h;
}

// Editing: the text is saved when you leave it; emptied, the passage goes.
function editable(el, c, after) {
  el.addEventListener("click", (e) => {
    const u = e.target.closest(".unsure");
    if (!u) return;
    e.preventDefault();
    openFix(c, u.textContent, after);
  });
  const before = el.innerText.replace(/\s+/g, " ").trim();
  el.addEventListener("blur", () => {
    const now = el.innerText.replace(/\s+/g, " ").trim();
    if (now === before) return;
    if (!now) db.captures = db.captures.filter((x) => x.id !== c.id);
    else { c.text = now; c.html = null; c.uncertain = []; c.rewritten = c.onlyBy = null; }
    save();
    after && after();
  });
}

// A picture you added: shown as it is, with Remove.
const imageUrls = new Map();   // imageId -> data: URL, for copying and showing
function imageItem(c, after) {
  const li = document.createElement("li");
  li.className = "picture";
  li.innerHTML = `<img alt="Picture"><div class="links"><button data-act="remove">Remove</button></div>`;
  const img = li.querySelector("img");
  if (imageUrls.has(c.imageId)) img.src = imageUrls.get(c.imageId);
  else getImage(c.imageId).then((b) => { if (!b) return; const r = new FileReader(); r.onload = () => { imageUrls.set(c.imageId, r.result); img.src = r.result; }; r.readAsDataURL(b); });
  const remove = () => { db.captures = db.captures.filter((x) => x.id !== c.id); save(); after && after(); };
  li.querySelector('[data-act="remove"]').addEventListener("click", remove);
  motion.swipeToRemove(li, remove);
  return li;
}

function passageItem(c, toast, after) {
  if (c.kind === "image") return imageItem(c, after);
  const li = document.createElement("li");
  li.dataset.colour = c.colour;
  const check = c.onlyBy === "ai" ? "Only the AI saw this. Check it against the book." : c.onlyBy === "device" ? "The AI missed this one. Check it against the book." : "";
  li.innerHTML = `<div class="quote" contenteditable="true" spellcheck="true" lang="sv"><span class="ink">${passageHtml(c)}</span></div>
    ${c.rewritten ? `<p class="plain"><b>Rewritten:</b> ${esc(c.rewritten)}</p>` : ""}${check ? `<p class="check">${check}</p>` : ""}
    <div class="links"><button data-act="copy">Copy</button><button data-act="remove">Remove</button></div>`;
  editable(li.querySelector(".quote"), c, after);
  li.querySelector('[data-act="copy"]').addEventListener("click", () => copyCaptures([c], toast));
  const remove = () => {
    db.captures = db.captures.filter((x) => x.id !== c.id); save();
    after && after();
  };
  li.querySelector('[data-act="remove"]').addEventListener("click", remove);
  motion.swipeToRemove(li, remove);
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
    : `<button class="link" id="addBookInline">Add the book</button> to get the source above your notes.`;
  $("resultSource").hidden = $("resultActions").hidden = !session.length;
  const add = $("addBookInline");
  if (add) add.addEventListener("click", () => show("book"));
  $("resultEmpty").hidden = session.length > 0;

  for (const pg of session) {
    const head = document.createElement("div");
    head.className = "pagehead";
    if (pg.state === "done") {
      const how = pg.ms ? `<span class="readinfo">${pg.engine === "ai" ? "AI, " : pg.engine === "google" ? "Google, " : ""}${(pg.ms / 1000).toFixed(1)} s</span>` : "";
      head.innerHTML = `<span>Page <input class="page" inputmode="numeric" placeholder="–" aria-label="Page number" value="${esc(pg.page)}"></span>${how}${pictures.has(pg.id) ? '<button class="link savepic">Save photo</button>' : ""}`;
      const sp = head.querySelector(".savepic");
      if (sp) sp.addEventListener("click", async () => {
        // The exact picture marqit read, to send along when something came out wrong.
        const blob = await pictures.get(pg.id);
        const file = new File([blob], `marqit-page-${pg.page || "x"}.jpg`, { type: "image/jpeg" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch {} }
        else { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
      });
      head.querySelector("input").addEventListener("change", (e) => {
        pg.page = e.target.value.trim();
        pg.typed = true;
        for (const id of pg.ids) { const c = capById(id); if (c) c.page = pg.page; }
        save();
      });
    } else {
      head.innerHTML = `<span>${pg.state === "failed" ? "Page not read" : pg.state === "reading" ? `${pg.stage && pg.stage.startsWith("Getting") ? "Getting the new reader (first time only)" : "Reading"}${pg.progress ? ` ${pg.progress}%` : ""}…` : "Waiting…"}</span>`;
    }
    box.appendChild(head);
    if (pg.state === "failed") { const p = document.createElement("p"); p.className = "failed"; p.textContent = pg.error; box.appendChild(p); continue; }
    if (pg.state !== "done") continue;
    const missing = [pg.aiMissing && `Read without AI, because ${pg.aiMissing}.`, pg.cloudError && `Read without Google, because: ${pg.cloudError}.`, pg.notRewritten && `Kept as is, because ${pg.notRewritten}.`].filter(Boolean).join(" ");
    if (missing) { const p = document.createElement("p"); p.className = "check"; p.textContent = missing; box.appendChild(p); }
    const caps = pg.ids.map(capById).filter(Boolean);
    if (!caps.length) { const p = document.createElement("p"); p.className = "failed"; p.textContent = "No marked lines found on this page."; box.appendChild(p); continue; }
    renderBlocks(box, caps, $("toast"), () => { renderSession(); renderScanBar(); });
  }
}

// ---------- fixing an unsure word ----------

let fixing = null;

function closeFix() { motion.closeCard($("fix")); fixing = null; }

async function openFix(c, word, after) {
  const info = (unsureAt.get(c.id) || []).find((u) => u.text === word);
  const opts = info ? info.options : c.other && c.other[word] ? [c.other[word]] : [];
  $("fixInput").value = word;
  const box = $("fixOptions");
  box.innerHTML = "";
  for (const o of [word, ...opts]) {
    const b = document.createElement("button");
    b.textContent = o;
    b.setAttribute("aria-pressed", String(o === word));
    b.addEventListener("click", () => {
      $("fixInput").value = o;
      box.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    });
    box.appendChild(b);
  }
  // The word as photographed, enlarged, with a little of what is around it.
  const cv = $("fixCrop");
  cv.hidden = !(info && info.picture && info.x0 != null);
  if (!cv.hidden) {
    const url = URL.createObjectURL(info.picture);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const pad = (img.height) * 1.2;
      const x0 = Math.max(0, info.x0 - pad), x1 = Math.min(img.width, info.x1 + pad);
      const sc = Math.max(1, 640 / (x1 - x0));
      cv.width = Math.round((x1 - x0) * sc); cv.height = Math.round(img.height * sc);
      const ctx = cv.getContext("2d");
      ctx.drawImage(img, x0, 0, x1 - x0, img.height, 0, 0, cv.width, cv.height);
      ctx.strokeStyle = "#0a0a0a"; ctx.lineWidth = 3;
      ctx.strokeRect((info.x0 - x0) * sc - 4, 4, (info.x1 - info.x0) * sc + 8, cv.height - 8);
    } finally { URL.revokeObjectURL(url); }
  }
  fixing = {
    done(val) {
      if (val && val !== word) {
        const re = new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^\\p{L}])`, "u");
        c.text = c.text.replace(re, `$1${val}`);
        c.html = null; c.rewritten = null;
      }
      c.uncertain = (c.uncertain || []).filter((u) => u !== word);
      save();
      closeFix();
      after && after();
    },
  };
  motion.openCard($("fix"));
}

// ---------- Google Doc ----------
//
// With a document chosen, each page (or row) goes to the end of it as soon
// as it is read: citation once per book, the page, headings, Key terms and
// passages. Passages already sent are not sent again.

// A short line on the camera screen, so you see the doc being written to
// without opening the notes.
let noteTimer = 0;
// The line over the shutter about the Google Doc. With onTap it stays until
// tapped (sign in again) or for a while (open the doc).
let noteTap = null;
function docNote(text, bad = false, onTap = null, ms = null) {
  const el = $("docNote");
  el.textContent = text;
  el.classList.toggle("bad", bad);
  el.classList.toggle("tap", !!onTap);
  el.hidden = false;
  noteTap = onTap;
  clearTimeout(noteTimer);
  const stay = ms != null ? ms : onTap && bad ? 0 : bad ? 8000 : 3000;
  if (stay) noteTimer = setTimeout(() => { el.hidden = true; noteTap = null; }, stay);
}
$("docNote").addEventListener("click", () => { if (noteTap) { const f = noteTap; noteTap = null; $("docNote").hidden = true; f(); } });
const docUrl = () => `https://docs.google.com/document/d/${db.gdoc.id}/edit`;
const docName = () => (db.gdoc.title ? `“${db.gdoc.title}”` : "your doc");
const openDoc = () => window.open(docUrl(), "_blank");
// Without a screen when Google allows it. If it just said no to that, the
// next tap goes to the ordinary sign-in instead of failing the same way again.
function signInAgain() { save(); gdocs.signIn({ quiet: gdocs.granted() && !gdocs.why() }); }
function askSignIn() {
  $("sendDoc").hidden = false;
  $("sendDoc").textContent = "Sign in to send";
  docNote("Not sent yet: Google signed you out. Tap here to sign in", true, signInAgain);
}

function gdocOn() { return gdocs.ready() && db.gdoc && db.gdoc.id; }

function autoSend() { if (gdocOn() && db.gdoc.auto !== false) sendToDoc(); }

let sending = false, sendAgain = false;
async function sendToDoc(fromTap = false, again = false) {
  if (!gdocOn()) return;
  // A page finished while the one before it was still being sent: send it
  // right after, instead of dropping it.
  if (sending) { sendAgain = true; return; }
  // Everything not sent yet from this session (also pages scanned before the
  // doc was connected), and anything newer than when the doc was chosen.
  const inSession = new Set(session.flatMap((p) => p.ids || []));
  // again: this session's pages once more, headings and all (when they
  // didn't turn up in the doc)
  const caps = again ? db.captures.filter((c) => inSession.has(c.id))
    : db.captures.filter((c) => !c.sent && (inSession.has(c.id) || c.at >= (db.gdoc.since || 0)));
  const checks = photosOn() ? (db.checks || []).slice() : [];
  if (!caps.length && !checks.length) {
    if (fromTap) {
      $("toast").textContent = `Already sent. New notes go at the very end of ${docName()}.`;
      docNote(`Already in ${docName()}, at the end. Tap to open`, false, openDoc, 6000);
    }
    return;
  }
  if (!gdocs.token()) {
    if (fromTap) { signInAgain(); return; }
    askSignIn();
    return;
  }
  sending = true;
  docNote(`Sending to ${db.gdoc.title || "your doc"}…`);
  try {
    db.gdoc.cited = db.gdoc.cited || {};
    const books = [...new Set(caps.map((c) => c.bookId))];
    const seen = new Set(again ? [] : db.gdoc.heads || []);
    const paras = [];
    for (const b of books) {
      const list = asChosen(caps.filter((c) => c.bookId === b));
      paras.push(...buildParas(list, (id) => citeOf(db.books.find((x) => x.id === id)), db.layout, { withCitation: again || !db.gdoc.cited[b], seen }));
    }
    // Pictures you added: through your Drive for a moment (see gdocs.js).
    const ups = [];
    try {
      for (const p of paras) {
        if (!p.image) continue;
        const blob = await getImage(p.image);
        if (!blob) { p.image = null; p.text = "[Picture not found on this phone]"; continue; }
        const up = await gdocs.uploadImage(blob);
        ups.push({ p, up });
        p.image = up.uris[0];
      }
      try { await gdocs.appendNotes(db.gdoc.id, paras); }
      catch (e) {
        if (!ups.length || e.signin || e.status === 404) throw e;
        // Docs couldn't open the picture at the first address: the second, then a link
        try { for (const { p, up } of ups) p.image = up.uris[1]; await gdocs.appendNotes(db.gdoc.id, paras); }
        catch (e2) {
          if (e2.signin) throw e2;
          for (const { p, up } of ups) { p.image = null; p.text = `Picture: ${up.link}`; up.keep = true; }
          await gdocs.appendNotes(db.gdoc.id, paras);
        }
      }
    } finally {
      for (const { up } of ups) up.keep ? up.revoke() : up.remove();
    }
    for (const b of books) db.gdoc.cited[b] = true;
    db.gdoc.heads = [...new Set([...(db.gdoc.heads || []), ...seen])].slice(-300);
    for (const c of caps) c.sent = true;
    save();
    if (checks.length) {
      docNote(`Adding ${checks.length} photo${checks.length === 1 ? "" : "s"} to check against…`);
      await sendChecks(checks);
    }
    $("sendDoc").textContent = "Send to Doc";
    $("toast").textContent = `Added at the end of ${docName()}.`;
    setTimeout(() => { $("toast").textContent = ""; }, 3500);
    docNote(`Added at the end of ${docName()}. Tap to open`, false, openDoc, 4000);
  } catch (e) {
    console.error(e, e.detail);
    let msg;
    if (e.signin || (e.status === 401 && !e.drive)) { sending = false; askSignIn(); return; }
    else if (e.status === 404) msg = "Not sent: that Google Doc wasn’t found. Check the link in Settings.";
    else if (e.drive && (e.status === 403 || e.status === 401)) msg = "Picture not sent: tap Connect Google again to allow pictures (and turn on the Google Drive API).";
    else if (e.status === 403) msg = "Not sent: Google refused (403). Is the Docs API on, and is the doc yours?";
    else msg = `Not sent to Google Docs (${e.status || e.message}). Tap Send to Doc to try again.`;
    $("toast").textContent = msg;
    docNote(msg, true);
  } finally {
    sending = false;
    if (sendAgain) { sendAgain = false; setTimeout(() => sendToDoc(), 300); }
  }
}

// The photos section at the bottom of the doc: each photo with a grey line
// saying which page and which highlight it is, through Drive like the
// picture button.
async function sendChecks(checks) {
  const paras = [], ups = [], done = [];
  try {
    for (const k of checks) {
      const blob = await getImage(k.id);
      done.push(k);
      if (!blob) continue;
      const up = await gdocs.uploadImage(blob, `marqit ${k.kind} ${k.page || ""}.jpg`);
      const img = { text: "", image: up.uris[0] };
      ups.push({ p: img, up });
      paras.push({ text: k.label, small: true }, img);
    }
    try { await gdocs.appendPhotos(db.gdoc.id, paras); }
    catch (e) {
      if (!ups.length || e.signin || e.status === 404) throw e;
      try { for (const { p, up } of ups) p.image = up.uris[1]; await gdocs.appendPhotos(db.gdoc.id, paras); }
      catch (e2) {
        if (e2.signin) throw e2;
        for (const { p, up } of ups) { p.image = null; p.text = `Photo: ${up.link}`; up.keep = true; }
        await gdocs.appendPhotos(db.gdoc.id, paras);
      }
    }
    const ids = new Set(done.map((k) => k.id));
    db.checks = (db.checks || []).filter((k) => !ids.has(k.id));
    save();
    for (const k of done) dropImage(k.id).catch(() => {});
  } finally {
    for (const { up } of ups) up.keep ? up.revoke() : up.remove();
  }
}

function renderGdoc() {
  const box = $("gdocState");
  if (!gdocs.ready()) {
    box.textContent = "Needs a one-time Google setup before it can be switched on.";
    $("gdocConnect").disabled = true; $("gdocLink").disabled = true;
    return;
  }
  const g = db.gdoc || {};
  $("gdocLink").value = g.link || "";
  $("gdocAutoRow").setAttribute("aria-pressed", String(g.auto !== false));
  $("gdocPhotosRow").setAttribute("aria-pressed", String(g.photos !== false));
  $("gdocPhotosRow").hidden = $("gdocAutoRow").hidden = $("gdocSendNow").hidden = $("gdocWhere").hidden = $("gdocAgain").hidden = !g.id;
  if (g.id) $("gdocOpen").href = `https://docs.google.com/document/d/${g.id}/edit`;
  const signed = !!gdocs.token();
  box.textContent = g.id
    ? `Writing into ${g.title ? `“${g.title}”` : "your doc"}${signed ? "." : ". Tap Connect Google to send."}`
    : "Paste the link to the Google Doc your notes should go into.";
  // stays tappable: signing in again also allows pictures for older sign-ins
  $("gdocConnect").textContent = signed ? "Signed in. Connect again" : "Connect Google";
}

// ---------- copying ----------

function buildCopy(caps) {
  return buildDoc(asChosen(caps), (bookId) => citeOf(db.books.find((b) => b.id === bookId)), db.layout, (c) => imageUrls.get(c.imageId));
}

async function copyCaptures(caps, toast, foot = "") {
  if (!caps.length) { toast.textContent = "Nothing to copy yet."; return; }
  let { text, html } = buildCopy(caps);
  if (foot) { text += `\n\n${foot}`; html += `<p>${esc(foot)}</p>`; }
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
    g.className = "bookgroup";
    const cite = citeOf(book);
    g.innerHTML = `<h2>${esc(book ? book.title || book.authors || "Book" : "No book")}</h2>${cite ? `<p class="cite">${cite.html}</p>` : ""}`;
    const pages = new Map();
    for (const c of cs) { if (!pages.has(c.page)) pages.set(c.page, []); pages.get(c.page).push(c); }
    const keys = [...pages.keys()].sort((a, b) => (parseInt(a, 10) || 1e9) - (parseInt(b, 10) || 1e9));
    for (const k of keys) {
      const h = document.createElement("h3"); h.className = "pagehead";
      h.textContent = k ? `Page ${k}` : "No page number";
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
  $("bookHead").textContent = b ? "Reading now" : "What are you reading?";
  $("bookListBox").hidden = !db.books.length;
  const ul = $("bookList");
  ul.innerHTML = "";
  for (const bk of db.books) {
    const li = document.createElement("li");
      const n = db.captures.filter((c) => c.bookId === bk.id).length;
    li.innerHTML = `<button>${bk.id === db.activeBook ? '<span class="cur">Reading now</span><br>' : ""}${esc(bk.title || bk.authors || "Not named yet")}<small>${n ? `${n} marked` : "Nothing marked yet"}</small></button><button class="del link">Delete</button>`;
    li.querySelector("button").addEventListener("click", () => { db.activeBook = bk.id; save(); renderBook(); });
    const del = li.querySelector(".del");
    del.addEventListener("click", () => {
      if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Delete the book?"; return; }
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
$("picBtn").addEventListener("click", captureImage);
$("lineBtn").addEventListener("click", () => { if (mode === "line") commitRow(); setMode(mode === "line" ? "page" : "line"); });
$("newRow").addEventListener("click", commitRow);
$("sendDoc").addEventListener("click", () => sendToDoc(true));
$("gdocLink").addEventListener("change", async (e) => {
  const id = gdocs.docId(e.target.value);
  if (!id) { $("gdocState").textContent = "That doesn’t look like a Google Doc link."; return; }
  db.gdoc = { ...(db.gdoc || {}), link: e.target.value.trim(), id, since: Date.now(), cited: {}, heads: [] };
  save();
  if (gdocs.token()) { try { db.gdoc.title = await gdocs.docTitle(id); save(); } catch { /* shown on send */ } }
  renderGdoc();
});
$("gdocAutoRow").addEventListener("click", () => { db.gdoc = { ...(db.gdoc || {}), auto: !(db.gdoc && db.gdoc.auto === false) ? false : true }; save(); renderGdoc(); });
$("gdocSendNow").addEventListener("click", () => sendToDoc(true));
$("gdocPhotosRow").addEventListener("click", () => {
  const on = !(db.gdoc && db.gdoc.photos === false);
  db.gdoc = { ...(db.gdoc || {}), photos: !on };
  // switched off: the photos waiting on the phone are let go
  if (on) { for (const k of db.checks || []) dropImage(k.id).catch(() => {}); db.checks = []; }
  save(); renderGdoc();
});
$("gdocAgain").addEventListener("click", () => sendToDoc(true, true));
$("toDoc").addEventListener("click", () => show("doc"));
$("docBack").addEventListener("click", () => show("settings"));
document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => show(b.dataset.go)));
$("gdocConnect").addEventListener("click", () => { save(); gdocs.signIn({ choose: true }); });
const showReader = () => {
  $("readerBtn").setAttribute("aria-pressed", String(reader === "new"));
};
showReader();
renderCloud();
$("cloudBtn").addEventListener("click", () => {
  localStorage.setItem("marqit-cloud", gdocs.cloudOn() ? "0" : "1");
  renderCloud();
  // the first time: Google asks you to allow it
  if (gdocs.cloudOn() && !gdocs.visionToken()) signInAgain();
});
$("readerBtn").addEventListener("click", () => {
  reader = reader === "new" ? "classic" : "new";
  localStorage.setItem("marqit-reader", reader);
  showReader();

});
$("autoBtn").setAttribute("aria-pressed", String(auto));
$("autoBtn").addEventListener("click", () => {
  auto = !auto;
  localStorage.setItem("marqit-auto", auto ? "on" : "off");
  $("autoBtn").setAttribute("aria-pressed", String(auto));
  armed = true;
});
$("torchBtn").addEventListener("click", async () => {
  const on = $("torchBtn").getAttribute("aria-pressed") !== "true";
  if (camera && await camera.setTorch(on)) $("torchBtn").setAttribute("aria-pressed", String(on));
  else setHint("Safari doesn’t let web apps use the flash on this iPhone. Turn on a lamp, or use Photos → Take Photo with the flash.");
});

// Pinch to zoom on the camera.
{
  let start = null, zoom = 1, base = 1, labelTimer = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  $("scan").addEventListener("touchstart", (e) => { if (e.touches.length === 2) { start = dist(e.touches); base = zoom; } }, { passive: true });
  $("scan").addEventListener("touchmove", async (e) => {
    if (e.touches.length !== 2 || !start || !camera) return;
    e.preventDefault();
    zoom = Math.min(3, Math.max(1, base * dist(e.touches) / start));
    const z = await camera.setZoom(zoom);
    $("zoomLabel").hidden = false;
    $("zoomLabel").textContent = `${z.toFixed(1)}×`;
    clearTimeout(labelTimer);
    labelTimer = setTimeout(() => { $("zoomLabel").hidden = true; }, 900);
  }, { passive: false });
  $("scan").addEventListener("touchend", () => { start = null; });
}

$("fixCancel").addEventListener("click", closeFix);
$("fix").addEventListener("click", (e) => { if (e.target === $("fix")) closeFix(); });
$("fixSave").addEventListener("click", () => { if (fixing) fixing.done($("fixInput").value.trim()); });
$("queue").addEventListener("click", () => show("result"));
$("takePhoto").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; show("result"); });
$("pickPhotos").addEventListener("change", (e) => { readFiles(e.target.files); e.target.value = ""; });
$("newSession").addEventListener("click", () => {
  // Clears this list only; everything stays in Notes.
  session = session.filter((p) => p.state === "reading" || p.state === "waiting");
  renderSession(); renderQueue();
});
$("bookNew").addEventListener("click", () => { db.activeBook = null; save(); renderBook(); $("bookForm").elements.title.focus(); });
$("bookForm").addEventListener("input", onBookInput);
$("bookForm").addEventListener("submit", (e) => { e.preventDefault(); show("scan"); });
$("search").addEventListener("input", renderNotes);
// While "Read with Google" is on: who read each page goes along with the copied
// notes, so a page read on the phone is never taken for Google's work.
function whoRead() {
  if (!gdocs.cloudOn()) return "";
  const done = session.filter((p) => p.state === "done" && p.ms), g = done.filter((p) => p.engine === "google").length;
  const why = [...new Set(done.map((p) => p.cloudError).filter(Boolean))];
  return `[marqit ${$("version").textContent}: Google read ${g} of ${done.length} page${done.length === 1 ? "" : "s"}${why.length ? `; on the phone because: ${why.join(", ")}` : ""}]`;
}
$("copyPage").addEventListener("click", () => copyCaptures(sessionCaptures(), $("toast"), whoRead()));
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
for (const name of ["layout", "words"]) document.querySelectorAll(`[data-${name}]`).forEach((b) => b.addEventListener("click", () => { db[name] = b.dataset[name]; save(); renderChoices(); }));
$("aiKey").addEventListener("change", (e) => { db.aiKey = e.target.value.trim(); save(); renderSettings(); });

// First start: a few questions, one at a time. The camera is asked for after them.
let step = 0;
function showStep(n) {
  step = n;
  document.querySelectorAll("[data-step]").forEach((d) => { d.hidden = Number(d.dataset.step) !== n; });
  $("setup").hidden = false;
  $("setup").scrollTop = 0;
  renderChoices();
}
document.querySelectorAll("[data-next]").forEach((b) => b.addEventListener("click", () => showStep(step + 1)));
document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => showStep(step - 1)));
function endSetup(next) {
  db.setup = 1; save();
  $("setup").hidden = true;
  show(next);
  if (!camera) initCamera();
}
$("setupBook").addEventListener("click", () => endSetup("book"));
$("setupScan").addEventListener("click", () => endSetup("scan"));
$("showSetup").addEventListener("click", () => showStep(0));
// Follows the phone's own light or dark setting.
const night = matchMedia("(prefers-color-scheme: dark)");
const applyNight = () => { if (night.matches) document.documentElement.dataset.theme = "dark"; else delete document.documentElement.dataset.theme; };
night.addEventListener("change", applyNight);
applyNight();
document.addEventListener("visibilitychange", () => { if (camera) camera.pause(document.hidden || current !== "scan"); });
// Choosing photos can look like leaving the app: never sign in under it.
let picking = false;
$("pickPhotos").addEventListener("click", () => { picking = true; });
for (const ev of ["change", "cancel"]) $("pickPhotos").addEventListener(ev, () => { picking = false; });
// Back in the app with the key run out or nearly: fetch a new one now, while
// nothing is being read and no pages are waiting to be copied.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || reading || queue.length || session.length || sending || row || picking) return;
  if ((gdocOn() || gdocs.cloudOn()) && gdocs.minutesLeft() < 15 && gdocs.granted() && !gdocs.why()) signInAgain();
});

const hadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch(() => {});
  // A new version took over: reload once so it is the one on screen.
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    location.reload();
  });
}

// Back from Google's sign-in: send what is waiting.
const back = gdocs.takeTokenFromUrl();
if (back === "token" && gdocOn()) {
  gdocs.docTitle(db.gdoc.id).then((t) => { db.gdoc.title = t; save(); }).catch(() => {});
  sendToDoc();
} else if (back === "consent" && gdocOn()) {
  askSignIn();
} else if (gdocOn() && db.gdoc.auto !== false && !gdocs.token() && gdocs.granted() && !gdocs.why() && !gdocs.triedThisLaunch()) {
  // Google's key lasts an hour: fetch a new one now, before you start
  // scanning, so every page goes into the doc as it is read.
  signInAgain();
}
else if (!back && gdocs.cloudOn() && !gdocs.visionToken() && gdocs.granted() && !gdocs.why() && !gdocs.triedThisLaunch()) signInAgain();
if (back && gdocs.cloudOn() && !gdocs.visionToken()) docNote("Google reading is not allowed yet. Tap to sign in and tick every box", true, () => { save(); gdocs.signIn({ consent: true }); });
$("sendDoc").hidden = !gdocOn();

show("scan");
setMode(mode);
if (db.setup) initCamera(); else showStep(0);
// Get the reader ready while you find the page, so the first page is as quick
// as the rest. After the camera, which matters more at launch.
if (reader === "new" || gdocs.cloudOn()) setTimeout(readerWorker, 800);

// For tests: read a picture by URL without the camera.
window.marqitReadUrl = async (url) => {
  const blob = await (await fetch(url)).blob();
  readFiles([new File([blob], "test.jpg", { type: blob.type || "image/jpeg" })]);
};
window.marqitSession = () => session;
