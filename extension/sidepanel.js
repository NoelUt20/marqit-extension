import { STYLES, formatCitation, hasSource, buildInsert } from "./src/citation.js";
import * as store from "./src/store.js";
import { demoCapture, receiveCapture, startBridge, stopBridge, bridgeStatus } from "./src/pen.js";
import { readPhoto } from "./src/photo.js";
import { readPdf } from "./src/pdf.js";
import { readStroke } from "./src/stroke.js";
import * as ai from "./src/ai.js";

// The panel has three views (Notes, Library, Settings), a few questions the
// first time (Setup), and a sheet for a book's or case's details.

const $ = (id) => document.getElementById(id);
const el = {
  penStatus: $("penStatus"),
  citation: $("citation"), style: $("style"), page: $("page"), passages: $("passages"),
  captureState: $("captureState"), liveText: $("liveText"), liveSub: $("liveSub"),
  insert: $("insert"), undo: $("undo"), pause: $("pause"),
  sourceList: $("sourceList"), search: $("search"), hits: $("searchHits"),
  sheet: $("sheet"), sheetTitle: $("sheetTitle"), sourceForm: $("sourceForm"),
  autoInsert: $("autoInsert"), bridgeOn: $("bridgeOn"), bridgeUrl: $("bridgeUrl"), bridgeState: $("bridgeState"),
};

let state = { sources: [], activeId: null, captures: [], settings: {} };
let view = "notes";          // notes | library | settings | setup
let seenTop = null;          // newest capture already handled, so old ones are not re-inserted
let lastInsert = null;       // { captureId, sourceId, citedNow, ok }
let queue = Promise.resolve();
const status = new Map();    // capture id -> inserted | waiting | copied | failed | undone (this session)
let insertMsg = "";          // the last thing that happened, shown in the black bar
let insertMsgAt = 0;
let docLabel = null;         // name of the document passages go into, or null

const isMac = /Mac/.test(navigator.platform);
const key = (k) => (isMac ? `⌘${k}` : `Ctrl+${k}`);
const make = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function ago(t) {
  const d = new Date(t), now = new Date();
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

// ---- Views ----------------------------------------------------------------

function showView(v) {
  view = v;
  for (const [id, name] of [["viewSetup", "setup"], ["viewNotes", "notes"], ["viewLibrary", "library"], ["viewSettings", "settings"]]) $(id).hidden = v !== name;
  document.querySelector(".views").hidden = v === "setup";
  document.querySelectorAll("[data-view]").forEach((b) => {
    if (b.dataset.view === v) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  render();
}

const aiKey = () => state.settings.aiKey || "";
const rewriting = (settings = state.settings) => settings.words === "rewritten" && !!settings.aiKey;

function renderPen() {
  const b = bridgeStatus();
  const connected = !!state.settings.bridgeOn && b.reachable && !(b.pen && b.pen.connected === false);
  el.penStatus.hidden = !connected;
  if (connected) el.penStatus.textContent = `Pen connected${b.pen && typeof b.pen.battery === "number" ? `, ${Math.round(b.pen.battery)}% battery` : ""}`;
  if (!state.settings.bridgeOn) el.bridgeState.textContent = "Off";
  else el.bridgeState.textContent = b.reachable ? "Listening" : "Nothing answers at the address below";
}

// ---- Notes ------------------------------------------------------------------

function passageMeta(cap) {
  const meta = make("div", "meta");
  const words = { inserted: "In your document", waiting: "Waiting for your document", copied: "Copied", failed: "Not put in", undone: "Taken out" };
  const st = status.get(cap.id);
  if (st) meta.append(make("span", null, words[st]));
  if (cap.onlyBy === "ai") meta.append(make("span", "check", "Only the AI saw this. Check it against the book."));
  if (cap.onlyBy === "device") meta.append(make("span", "check", "The AI missed this one. Check it against the book."));
  if (cap.uncertain && cap.uncertain.length) meta.append(make("span", "check", `Check: ${cap.uncertain.join(", ")}`));
  const again = make("button", "link", st === "inserted" ? "Put in again" : "Put in document");
  again.type = "button";
  again.addEventListener("click", () => enqueueInsert(cap));
  meta.append(again);
  return meta;
}

function renderPassages(src, mine) {
  const box = el.passages;
  const known = hasSource(src && src.fields);
  if (!mine.length) {
    const empty = make("div", "empty");
    empty.append(make("h2", null, "Nothing marked yet"));
    empty.append(make("p", null, "Mark some lines in your book, then add a photo of the page. You can also drop a PDF here."));
    if (!known) {
      const b = make("button", "link", "Try an example");
      b.type = "button";
      b.addEventListener("click", runDemo);
      empty.append(b);
    }
    box.replaceChildren(empty);
    return;
  }
  const out = [];
  for (const sec of [...src.sections].reverse()) { // current page first
    const items = mine.filter((c) => c.sectionId === sec.id);
    if (!items.length) continue;
    const list = make("ol");
    for (const cap of items) {
      const li = make("li", "passage" + (cap.isHeading && state.settings.autoFormat !== false ? " heading" : ""));
      if (cap.colour) li.dataset.colour = cap.colour;
      const q = make("p", "q");
      const mark = make("span", "ink");
      if (cap.html) mark.innerHTML = cap.html; // built from escaped text, see photo.js styledHtml
      else mark.textContent = cap.text;
      q.append(mark);
      q.contentEditable = "plaintext-only";
      q.spellcheck = false;
      q.title = "Click to correct";
      q.setAttribute("aria-label", "Marked text, click to correct");
      q.addEventListener("blur", async () => {
        const text = q.textContent.trim();
        // corrected: the old rewriting no longer belongs to it
        if (text && text !== cap.text) await store.updateCapture(cap.id, { text, html: null, rewritten: null, uncertain: null, onlyBy: null });
        await refresh();
      });
      li.append(q);
      if (cap.rewritten) {
        const plain = make("p", "plain");
        plain.append(make("b", null, "Rewritten: "), cap.rewritten);
        li.append(plain);
      }
      li.append(passageMeta(cap));
      list.append(li);
    }
    out.push(make("h2", "page-head", sec.page ? `Page ${sec.page}` : "No page number"), list);
  }
  box.replaceChildren(...out);
}

function renderLive() {
  const auto = !!state.settings.autoInsert;
  if (!auto) el.liveText.textContent = "Paused";
  else el.liveText.textContent = docLabel ? `Writing into ${docLabel}` : "Open a Google Doc to start";
  const fresh = insertMsg && Date.now() - insertMsgAt < 8000;
  const s = state.settings;
  el.liveSub.textContent = fresh ? insertMsg : `${s.layout === "bullets" ? "Bullet points" : "Running text"}, ${rewriting() ? "rewritten" : "as is"}.`;
  $("toLook").hidden = !!fresh;
  el.pause.textContent = auto ? "Pause" : "Resume";
  const cur = state.captures[0];
  el.insert.hidden = auto || !cur;
  el.undo.hidden = !(lastInsert && lastInsert.ok && cur && lastInsert.captureId === cur.id);
}

function renderNotes() {
  const src = store.active(state);
  const mine = state.captures.filter((c) => src && c.sourceId === src.id);
  const cite = src && hasSource(src.fields) ? formatCitation(src.fields, state.settings.style) : null;
  $("readingTitle").textContent = cite ? store.tabTitle(src) : "What are you reading?";
  el.citation.innerHTML = cite ? cite.html : "";
  el.citation.hidden = !cite || cite.text === store.tabTitle(src);
  $("addFirst").hidden = !!cite;
  $("editSource").hidden = $("pageField").hidden = !cite;
  $("switchSource").hidden = !cite || state.sources.length < 2;
  const sec = src && src.sections[src.sections.length - 1];
  if (document.activeElement !== el.page) el.page.value = (sec && sec.page) || "";
  renderPassages(src, mine);
  renderLive();
}

// ---- Library ----------------------------------------------------------------

function sourceSummary(src) {
  const caps = state.captures.filter((c) => c.sourceId === src.id);
  const pages = [...new Set(caps.map((c) => parseInt(c.page, 10)).filter((n) => !Number.isNaN(n)))].sort((a, b) => a - b);
  let s = caps.length ? `${caps.length} marked` : "Nothing marked yet";
  if (pages.length) s += pages.length === 1 ? `, page ${pages[0]}` : `, pages ${pages[0]}–${pages[pages.length - 1]}`;
  const last = caps.reduce((m, c) => Math.max(m, c.at), 0);
  if (last) s += `, ${ago(last)}`;
  return { s, last };
}

function renderLibrary() {
  const q = el.search.value.trim().toLowerCase();
  const rows = state.sources
    .filter((src) => hasSource(src.fields) || state.captures.some((c) => c.sourceId === src.id))
    .map((src) => ({ src, title: store.tabTitle(src), cite: hasSource(src.fields) ? formatCitation(src.fields, state.settings.style).text : "", ...sourceSummary(src) }))
    .filter((r) => !q || r.cite.toLowerCase().includes(q) || r.title.toLowerCase().includes(q))
    .sort((a, b) => (b.src.id === state.activeId) - (a.src.id === state.activeId) || b.last - a.last);

  el.sourceList.replaceChildren(...rows.map(({ src, title, s }) => {
    const li = make("li");
    const b = make("button", "source-item");
    b.type = "button";
    if (src.id === state.activeId) b.append(make("span", "cur", "Reading now"));
    b.append(make("span", "t", title), make("span", "s", s));
    b.addEventListener("click", async () => { await store.setActive(src.id); state = await store.load(); showView("notes"); });
    li.append(b);
    return li;
  }));

  // Marked text that matches the search
  const hits = q.length >= 2 ? state.captures.filter((c) => c.text.toLowerCase().includes(q)).slice(0, 30) : [];
  if (!rows.length && !hits.length) el.sourceList.replaceChildren(make("li", "muted", q ? "Nothing matches." : "Your books and cases show up here."));
  el.hits.hidden = !hits.length;
  if (hits.length) {
    const nodes = [make("h2", null, "In your notes")];
    for (const c of hits) {
      const src = state.sources.find((x) => x.id === c.sourceId);
      const b = make("button", "hit");
      b.type = "button";
      const qn = make("span", "q");
      const i = c.text.toLowerCase().indexOf(q);
      const from = Math.max(0, i - 60);
      qn.append((from ? "…" : "") + c.text.slice(from, i));
      qn.append(make("mark", null, c.text.slice(i, i + q.length)));
      qn.append(c.text.slice(i + q.length, i + q.length + 80) + (i + q.length + 80 < c.text.length ? "…" : ""));
      b.append(qn, make("span", "s", `${store.tabTitle(src)}${c.page ? `, p. ${c.page}` : ""}`));
      b.addEventListener("click", async () => { if (src) { await store.setActive(src.id); state = await store.load(); } showView("notes"); });
      nodes.push(b);
    }
    el.hits.replaceChildren(...nodes);
  }
}

// ---- Render ---------------------------------------------------------------

const press = (attr, value) => document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute(`data-${attr}`) === value)));

function render() {
  const s = state.settings;
  if (s.theme === "dark") document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  renderPen();
  if (view === "notes") renderNotes();
  if (view === "library") renderLibrary();
  press("layout", s.layout);
  press("words", s.words);
  press("theme-choice", s.theme);
  const note = s.words !== "rewritten" ? ""
    : s.aiKey ? "Rewritten notes are marked “rewritten”, so you never quote them as the book’s own words."
    : `Rewriting needs AI, which is not switched on yet. Until you add a key ${view === "setup" ? "in Settings" : "below"}, the text goes in as is.`;
  document.querySelectorAll("[data-words-note]").forEach((p) => { p.textContent = note; p.hidden = !note; });
  $("aiState").textContent = s.aiKey ? "On. AI reads your page photos, and marqit points out words where the ordinary reader disagrees." : "Off. Photos are read on this computer.";
  $("autoFormat").checked = s.autoFormat !== false;
  if (el.style.options.length !== STYLES.length) el.style.replaceChildren(...STYLES.map((x) => new Option(x, x)));
  el.style.value = s.style;
}

function setInsertState(text) {
  insertMsg = text;
  insertMsgAt = Date.now();
  renderLive();
  setTimeout(renderLive, 8100);
}

async function updateDocLabel() {
  const doc = await activeDoc();
  const next = doc ? `${docName(doc.tab)}${doc.app === "word" ? " (Word)" : ""}` : null;
  if (next !== docLabel) { docLabel = next; renderLive(); }
}

let refreshing = false;
let again = false;
async function refresh() {
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    state = await store.load();
    if (!state.sources.length) { await store.addSource(null); state = await store.load(); }
    // Someone correcting a passage keeps the cursor: the list waits.
    if (!(document.activeElement && document.activeElement.isContentEditable)) render();
    updateDocLabel();
    // New passages: put them in the document, oldest first.
    const top = state.captures[0];
    if (top && top.id !== seenTop) {
      const idx = seenTop ? state.captures.findIndex((c) => c.id === seenTop) : -1;
      const fresh = (idx === -1 ? [top] : state.captures.slice(0, idx)).reverse();
      seenTop = top.id;
      if (state.settings.autoInsert) fresh.forEach((c) => enqueueInsert(c));
    }
  } finally {
    refreshing = false;
    if (again) { again = false; refresh(); }
  }
}

// ---- Insert into the document -------------------------------------------

async function copyToClipboard({ text, html }) {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    return true;
  } catch {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  }
}

const DOCS_URL = /^https:\/\/docs\.google\.com\/document\//;
// Word for the web lives on several addresses (personal OneDrive, school or
// work SharePoint, the newer cloud.microsoft). This list is a best guess.
const WORD_URL = /^https:\/\/([^/]+\.)?(onedrive\.live\.com|sharepoint\.com|officeapps\.live\.com|cloud\.microsoft)\//;

// The document to write into: { tab, app: "docs" | "word" } or null.
// The tab in front if it is a document. Otherwise the document you last had
// in front, or the most recently used one that is open. So passages keep
// going into your notes while a PDF, the casebook or anything else is in front.
const docApp = (url) => (DOCS_URL.test(url || "") ? "docs" : WORD_URL.test(url || "") ? "word" : null);
let lastDocTabId = null;

async function activeDoc() {
  const [front] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (front && docApp(front.url)) { lastDocTabId = front.id; return { tab: front, app: docApp(front.url) }; }
  const all = (await chrome.tabs.query({})).filter((t) => docApp(t.url));
  if (!all.length) return null;
  const tab = all.find((t) => t.id === lastDocTabId) || all.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  return { tab, app: docApp(tab.url) };
}

// Remember the document you were last in.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const t = await chrome.tabs.get(tabId);
    if (docApp(t.url)) { lastDocTabId = tabId; flushPending(); }
  } catch { /* tab gone */ }
});
chrome.tabs.onUpdated.addListener((tabId, info, t) => {
  if (info.status === "complete" && docApp(t.url)) flushPending();
});

// Passages that arrived with no document open wait here, and go in as soon
// as one is opened. Only while the panel stays open.
const pending = [];
function flushPending() {
  if (!pending.length || !state.settings.autoInsert) return;
  const waiting = pending.splice(0);
  waiting.forEach((c) => enqueueInsert(c));
}

const docName = (tab) => (tab.title || "your document").replace(/ - Google (Docs|Dokument)$/, "").replace(/\.docx$/, "");

async function activeDocsTab() {
  const doc = await activeDoc();
  return doc && doc.app === "docs" ? doc.tab : null;
}

async function sendToTab(tab, msg) {
  let res = null;
  try { res = await chrome.tabs.sendMessage(tab.id, msg); } catch { res = null; }
  if (res) return res;
  // Nothing answered. Either the tab was open before MarqIt was installed, or
  // MarqIt was updated, reloaded or restarted since the tab opened, which cuts
  // the old script off. Add a fresh copy and try once more.
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/docs.js"] });
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch (e) {
    console.warn("MarqIt couldn't reach the Google Doc", e);
    return null;
  }
}

// Word: the editor sits in a frame, and only that frame answers. If the tab
// was open before MarqIt was installed, the script is added to every frame
// MarqIt is allowed into, then the message is sent again.
async function sendToWord(tab, msg) {
  try {
    const res = await chrome.tabs.sendMessage(tab.id, msg);
    if (res) return res;
  } catch { /* no frame answered */ }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content/word.js"] });
  } catch { /* some frames are off limits; that's fine */ }
  try { return await chrome.tabs.sendMessage(tab.id, msg); } catch { return null; }
}

function enqueueInsert(capture) {
  queue = queue.then(() => insertCapture(capture)).catch((e) => console.error(e));
  return queue;
}

// The passage in plainer words, made once and kept with it. Returns why not,
// if it couldn't be done: the passage then goes in as is.
async function ensureRewritten(capture, settings) {
  if (!rewriting(settings) || capture.isHeading || capture.rewritten) return "";
  setInsertState("Rewriting…");
  try {
    const [rewritten] = await ai.rewrite(settings.aiKey, [capture.text]);
    capture.rewritten = rewritten;
    await store.updateCapture(capture.id, { rewritten });
    return "";
  } catch (e) { return e.why || "the AI did not answer"; }
}

async function insertCapture(queued) {
  let data = await store.load();
  // as it is now: it may have been corrected while it waited
  const capture = data.captures.find((c) => c.id === queued.id) || queued;
  const notRewritten = await ensureRewritten(capture, data.settings);
  data = await store.load();
  const plain = rewriting(data.settings) && !capture.isHeading && capture.rewritten;
  const src = data.sources.find((s) => s.id === capture.sourceId);
  // The full citation goes in once, before the first passage from a source.
  const citeNow = !!(src && !src.cited && hasSource(src.fields));
  const citation = citeNow ? formatCitation(src.fields, data.settings.style) : null;
  // Auto format: a heading from the page goes in once, above the first
  // passage under it (a new source starts afresh).
  const auto = data.settings.autoFormat !== false;
  const prevHeading = citeNow || !src ? null : await store.lastHeading(src.id);
  const headingBefore = auto && !capture.isHeading && capture.heading && capture.heading.text !== prevHeading ? capture.heading : null;
  const payload = buildInsert({
    quote: plain || capture.text, quoteHtml: plain ? null : capture.html, rewritten: !!plain, page: capture.page, citation, layout: data.settings.layout,
    auto, isHeading: auto && capture.isHeading, headingBefore,
  });
  const headingNow = auto ? (capture.isHeading ? capture.text : headingBefore ? headingBefore.text : null) : null;

  const copied = await copyToClipboard(payload);
  const doc = await activeDoc();
  const tab = doc && doc.tab;
  let ok = false;
  if (doc) {
    const msg = { type: "marqit-insert", ...payload };
    try {
      const res = doc.app === "word" ? await sendToWord(tab, msg) : await sendToTab(tab, msg);
      ok = !!(res && res.ok);
    } catch { ok = false; }
  }
  // Couldn't go in yet (no document open, or the document is in a background
  // tab that didn't take it): it waits and goes in when you get to the document.
  const waits = !ok && data.settings.autoInsert && (!doc || !doc.tab.active);
  if (waits && !pending.some((c) => c.id === capture.id)) pending.push(capture);
  if (citeNow && (ok || (copied && !waits))) await store.markCited(src.id, true);
  if (src && headingNow && (ok || (copied && !waits))) await store.setLastHeading(src.id, headingNow);
  lastInsert = { captureId: capture.id, sourceId: capture.sourceId, citedNow: citeNow, ok };
  status.set(capture.id, ok ? "inserted" : waits ? "waiting" : copied ? "copied" : "failed");
  await refresh();

  if (ok && notRewritten) setInsertState(`Put in as is, because ${notRewritten}.`);
  else if (ok) setInsertState(doc.tab.active ? "Put in." : `Put into ${docName(doc.tab)}.`);
  else if (waits && !doc) setInsertState(pending.length === 1 ? "Goes in when you open a Google Doc." : `${pending.length} passages go in when you open a Google Doc.`);
  else if (waits) setInsertState(`${pending.length === 1 ? "Goes" : `${pending.length} passages go`} in when you switch to ${docName(doc.tab)}.`);
  else if (copied) setInsertState(tab ? `Copied. Press ${key("V")} in the document.` : `Copied. Open a document and press ${key("V")}.`);
  else setInsertState("Couldn’t put it in or copy it.");
}

// Docs reads keyCode, which a content script can't set on an event, so the
// Cmd/Ctrl+Z press is sent from the page's own context.
function pressUndoInPage() {
  const frame = document.querySelector("iframe.docs-texteventtarget-iframe");
  const doc = frame && frame.contentDocument;
  const target = doc && (doc.querySelector("[contenteditable=true]") || doc.body);
  if (!target) return false;
  const mac = /Mac/.test(navigator.platform);
  for (const type of ["keydown", "keyup"]) {
    const ev = new KeyboardEvent(type, { key: "z", code: "KeyZ", bubbles: true, cancelable: true, metaKey: mac, ctrlKey: !mac });
    Object.defineProperty(ev, "keyCode", { get: () => 90 });
    Object.defineProperty(ev, "which", { get: () => 90 });
    target.dispatchEvent(ev);
  }
  return true;
}

async function undo() {
  const lastUndoId = lastInsert && lastInsert.captureId;
  const tab = await activeDocsTab();
  let ok = false;
  if (tab) {
    try {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: pressUndoInPage });
      ok = !!(r && r.result);
    } catch { ok = false; }
  }
  // If the citation went in with this passage, it was undone too.
  if (lastInsert && lastInsert.citedNow) await store.markCited(lastInsert.sourceId, false);
  lastInsert = null;
  if (ok && lastUndoId) status.set(lastUndoId, "undone");
  setInsertState(ok ? "Taken out." : `Press ${key("Z")} in the document to undo.`);
  await refresh();
}

// ---- Source sheet ---------------------------------------------------------

let sheetMode = "edit";
let removeArmed = false;

function showKind(kind) {
  el.sourceForm.querySelectorAll("[data-kind]").forEach((d) => {
    d.hidden = !d.dataset.kind.split(" ").includes(kind);
  });
}
const formKind = () => (el.sourceForm.querySelector('input[name="kind"]:checked') || {}).value || "book";

function openSheet(mode) {
  sheetMode = mode;
  const src = store.active(state);
  const prevKind = (src && src.fields && src.fields.kind) || "book";
  const fields = mode === "new" ? { kind: prevKind } : (src && src.fields) || { kind: "book" };
  const f = el.sourceForm;
  for (const input of f.querySelectorAll('input:not([type="radio"])')) input.value = fields[input.name] ?? "";
  f.querySelectorAll('input[name="kind"]').forEach((r) => { r.checked = r.value === fields.kind; });
  showKind(fields.kind);
  el.sheetTitle.textContent = mode !== "new" && hasSource(fields) ? "Edit" : "What are you reading?";
  removeArmed = false;
  $("removeSource").textContent = "Remove";
  $("removeSource").hidden = mode === "new" || state.sources.length < 2;
  el.sheet.hidden = false;
  f.querySelector("[data-kind]:not([hidden]) input")?.focus();
}

function closeSheet() { el.sheet.hidden = true; }

el.sourceForm.addEventListener("change", (e) => { if (e.target.name === "kind") showKind(formKind()); });
el.sourceForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const kind = formKind();
  const fields = { kind };
  el.sourceForm.querySelectorAll("[data-kind]").forEach((d) => {
    if (!d.dataset.kind.split(" ").includes(kind)) return;
    d.querySelectorAll("input").forEach((i) => { if (i.value.trim()) fields[i.name] = i.value.trim(); });
  });
  const src = store.active(state);
  const blank = src && !hasSource(src.fields) && !state.captures.some((c) => c.sourceId === src.id);
  if (sheetMode === "new" && !blank) await store.addSource(hasSource(fields) ? fields : null);
  else if (src) await store.setFields(src.id, hasSource(fields) ? fields : null);
  closeSheet();
  state = await store.load();
  showView("notes");
  refresh();
});
$("cancel").addEventListener("click", closeSheet);
$("removeSource").addEventListener("click", async () => {
  if (!removeArmed) { removeArmed = true; $("removeSource").textContent = "Remove it and its notes?"; return; }
  await store.closeSource(state.activeId);
  closeSheet();
  await refresh();
});

// ---- Wiring ---------------------------------------------------------------

document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("editSource").addEventListener("click", () => openSheet("edit"));
$("addFirst").addEventListener("click", () => openSheet("edit"));
$("switchSource").addEventListener("click", () => showView("library"));
$("newSource").addEventListener("click", () => openSheet("new"));
$("toLook").addEventListener("click", () => showView("settings"));
$("pickFile").addEventListener("click", () => $("photoInput").click());
el.search.addEventListener("input", renderLibrary);

el.style.addEventListener("change", async () => { await store.saveSettings({ style: el.style.value }); await refresh(); });
// A new page number starts a new page when something is already noted on this one.
el.page.addEventListener("change", async () => {
  const src = store.active(state);
  if (!src) return;
  const page = el.page.value.trim();
  let sec = src.sections[src.sections.length - 1];
  if (page === sec.page) return;
  if (sec.page && state.captures.some((c) => c.sectionId === sec.id)) {
    await store.addSection(src.id);
    sec = store.active(await store.load()).sections.at(-1);
  }
  await store.setSectionPage(src.id, sec.id, page);
  await refresh();
});
el.page.addEventListener("keydown", (e) => { if (e.key === "Enter") el.page.blur(); });

for (const [attr, name] of [["layout", "layout"], ["words", "words"], ["theme-choice", "theme"]]) {
  document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.addEventListener("click", async () => {
    await store.saveSettings({ [name]: b.getAttribute(`data-${attr}`) });
    await refresh();
  }));
}
$("autoFormat").addEventListener("change", async (e) => { await store.saveSettings({ autoFormat: e.target.checked }); await refresh(); });
$("aiKey").addEventListener("change", async (e) => { await store.saveSettings({ aiKey: e.target.value.trim() }); await refresh(); });

el.insert.addEventListener("click", () => state.captures[0] && enqueueInsert(state.captures[0]));
el.undo.addEventListener("click", undo);
el.pause.addEventListener("click", async () => {
  const on = !state.settings.autoInsert;
  await store.saveSettings({ autoInsert: on });
  el.autoInsert.checked = on;
  await refresh();
  if (on) flushPending();
});

async function runDemo() {
  await demoCapture();
  showView("notes");
  await refresh();
}
$("demo").addEventListener("click", runDemo);

$("manualAdd").addEventListener("click", async () => {
  const text = $("manualText").value.trim();
  if (!text) return;
  $("manualText").value = "";
  await receiveCapture(text);
  showView("notes");
  await refresh();
});

$("clear").addEventListener("click", async () => {
  if ($("clear").dataset.armed !== "1") { $("clear").dataset.armed = "1"; $("clear").textContent = "Delete all books and notes?"; return; }
  $("clear").dataset.armed = "";
  $("clear").textContent = "Delete everything";
  await store.clearAll();
  lastInsert = null;
  status.clear();
  await refresh();
});

$("pdfText").addEventListener("change", async (e) => { await store.saveSettings({ pdfText: e.target.checked }); });
el.autoInsert.addEventListener("change", async () => {
  await store.saveSettings({ autoInsert: el.autoInsert.checked });
  await refresh();
  if (el.autoInsert.checked) flushPending();
});
el.bridgeOn.addEventListener("change", async () => {
  applyBridge(await store.saveSettings({ bridgeOn: el.bridgeOn.checked }));
});
el.bridgeUrl.addEventListener("change", async () => {
  applyBridge(await store.saveSettings({ bridgeUrl: el.bridgeUrl.value.trim() || "http://127.0.0.1:8765" }));
});

function applyBridge(settings) {
  state.settings = settings;
  if (settings.bridgeOn) startBridge(() => refresh());
  else { stopBridge(); renderPen(); }
}

// ---- First start ------------------------------------------------------------

let step = 0;
function showStep(n) {
  step = n;
  document.querySelectorAll("[data-step]").forEach((d) => { d.hidden = Number(d.dataset.step) !== n; });
  $("viewSetup").scrollTop = 0;
}
document.querySelectorAll("[data-next]").forEach((b) => b.addEventListener("click", () => showStep(step + 1)));
document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => showStep(step - 1)));
async function endSetup() {
  await store.saveSettings({ setup: 1 });
  state = await store.load();
  showView("notes");
}
$("setupSource").addEventListener("click", async () => { await endSetup(); if (!hasSource((store.active(state) || {}).fields)) openSheet("edit"); });
$("setupDemo").addEventListener("click", async () => { await endSetup(); await runDemo(); });
$("showSetup").addEventListener("click", () => { showStep(0); showView("setup"); });

// Changes from elsewhere (the bridge, another window) show up here too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.captures || changes.settings || changes.sources || changes.activeId)) refresh();
});

// ---- Photo or PDF of a highlighted page -----------------------------------

let photoState = "";
let photoBusy = false;

function setPhotoState(text, busy = photoBusy) {
  photoState = text;
  photoBusy = busy;
  el.captureState.textContent = text || "";
  el.captureState.classList.toggle("busy", busy);
  if (!busy && text) setTimeout(() => { if (!photoBusy && photoState === text) setPhotoState(""); }, 10000);
}
const isPdf = (f) => f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
const isImage = (f) => f && (f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name || ""));

// A photo read by AI and by the ordinary reader at the same time, and compared.
// Without a key, or if the AI fails, it is the ordinary reader's text.
async function readBoth(file, opts) {
  if (!aiKey()) return readPhoto(file, opts);
  const [seen, device] = await Promise.allSettled([ai.readPage(aiKey(), file), readPhoto(file, opts)]);
  if (seen.status === "fulfilled") return ai.compare(seen.value, device.status === "fulfilled" ? device.value : { page: "", passages: [] });
  if (device.status === "rejected") throw device.reason;
  return { ...device.value, aiMissing: seen.reason.why || "the AI could not open the photo" };
}

// A photo of a page, or a PDF with highlights in it.
async function handlePhoto(file) {
  if (!file || photoBusy) return;
  const pdf = isPdf(file);
  setPhotoState(pdf ? "Opening PDF…" : "Opening photo…", true);
  try {
    const opts = {
      lang: state.settings.ocrLang || "swe+eng",
      onProgress: ({ stage, progress }) => {
        if (stage === "Starting the reader") setPhotoState("Getting ready…", true);
        else if (stage.startsWith("Reading page")) setPhotoState(`${stage}…`, true);
        else if (stage === "Reading highlighted lines") setPhotoState("Reading the highlighted lines…", true);
        else if (stage === "Reading" && progress != null) setPhotoState(`Reading… ${Math.round(progress * 100)}%`, true);
      },
    };
    let pages;
    let truncated = false;
    let aiMissing = "";
    if (pdf) ({ pages, truncated } = await readPdf(file, { ...opts, visual: !state.settings.pdfText }));
    else {
      const r = await readBoth(file, opts);
      aiMissing = r.aiMissing || "";
      pages = r.passages.length ? [{ page: r.page, passages: r.passages }] : [];
    }
    if (!pages.length) {
      setPhotoState(pdf ? "No highlighted text found in that PDF." : "No highlighted text found in that photo.", false);
      return;
    }
    let total = 0;
    for (const pg of pages) {
      // A new page starts a new section.
      const data = await store.load();
      const src = store.active(data);
      if (src && pg.page) {
        const sec = src.sections[src.sections.length - 1];
        const used = data.captures.some((c) => c.sectionId === sec.id);
        if (used && sec.page && sec.page !== pg.page) await store.addSection(src.id);
      }
      for (const p of pg.passages) {
        await receiveCapture(p.text, { page: pg.page || undefined, colour: p.colour, uncertain: p.uncertain, onlyBy: p.onlyBy, html: p.html, isHeading: p.isHeading, heading: p.heading });
        total += 1;
      }
    }
    const where = pages.length > 1
      ? `${pages.length} pages`
      : pages[0].page ? `page ${pages[0].page}` : pdf ? "the PDF" : "the photo";
    let msg = `${total} passage${total === 1 ? "" : "s"} from ${where}.`;
    if (aiMissing) msg += ` Read without AI, because ${aiMissing}.`;
    if (truncated) msg += " Only the first 400 pages were read.";
    setPhotoState(msg, false);
    showView("notes");
    await refresh();
  } catch (e) {
    console.error(e);
    setPhotoState(e.userMessage || (pdf ? "Couldn’t read that PDF." : "Couldn’t read that photo."), false);
  }
}

// Several close-up pictures of one highlighted line, as the pen takes them
// while it moves: they are joined back into the line and read once.
async function handleBurst(files) {
  if (photoBusy) return;
  const sorted = [...files].sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
  setPhotoState(`Joining ${sorted.length} pictures…`, true);
  try {
    const { strokes } = await readStroke(sorted, {
      lang: state.settings.ocrLang || "swe+eng",
      onProgress: ({ stage }) => { if (stage === "Starting the reader") setPhotoState("Getting ready…", true); },
    });
    if (!strokes.length) {
      // Not a pen burst (e.g. photos of whole pages): read them one by one.
      setPhotoState("", false);
      for (const f of sorted) await handlePhoto(f);
      return;
    }
    for (const st of strokes) await receiveCapture(st.text, { colour: st.colour });
    const n = strokes.length;
    setPhotoState(`${n} passage${n === 1 ? "" : "s"} from ${sorted.length} pictures.`, false);
    showView("notes");
    await refresh();
  } catch (e) {
    console.error(e);
    setPhotoState("Couldn’t join those pictures.", false);
  }
}

function handleFiles(list) {
  const files = [...(list || [])].filter((x) => isImage(x) || isPdf(x));
  if (!files.length) return false;
  const images = files.filter(isImage);
  if (images.length > 1) handleBurst(images);
  else handlePhoto(files[0]);
  return true;
}

$("photoInput").addEventListener("change", (e) => {
  const files = e.target.files;
  handleFiles(files);
  e.target.value = "";
});

// Drop a photo anywhere on the panel.
document.addEventListener("dragover", (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
  e.preventDefault();
  $("dropHint").hidden = false;
});
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget == null) $("dropHint").hidden = true;
});
document.addEventListener("drop", (e) => {
  $("dropHint").hidden = true;
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
  if (!files.some((x) => isImage(x) || isPdf(x))) return;
  e.preventDefault();
  handleFiles(files);
});

// Paste a screenshot or copied photo with Cmd/Ctrl+V.
document.addEventListener("paste", (e) => {
  if (e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) return;
  const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((x) => x.type.startsWith("image/"));
  if (!item) return;
  e.preventDefault();
  handlePhoto(item.getAsFile());
});

// A hook for developers: in the panel's DevTools console,
//   marqit.receive("Some text", { page: "12", source: { kind: "other", text: "Source" } })
window.marqit = {
  receive: async (text, opts) => { await receiveCapture(text, opts); await refresh(); },
  photo: handlePhoto,
  burst: handleBurst,
};

(async function init() {
  $("version").textContent = chrome.runtime.getManifest().version;
  state = await store.load();
  seenTop = state.captures[0] ? state.captures[0].id : null; // don't re-insert what was there before
  el.autoInsert.checked = !!state.settings.autoInsert;
  $("pdfText").checked = !!state.settings.pdfText;
  el.bridgeOn.checked = !!state.settings.bridgeOn;
  el.bridgeUrl.value = state.settings.bridgeUrl;
  $("aiKey").value = aiKey();
  showView(state.settings.setup ? "notes" : "setup");
  await refresh();
  applyBridge(state.settings);
})();

// Keep "Writing into …" up to date as documents are opened, renamed or closed.
chrome.tabs.onActivated.addListener(() => updateDocLabel());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.title || info.url || info.status === "complete") updateDocLabel(); });
chrome.tabs.onRemoved.addListener(() => setTimeout(updateDocLabel, 100));
