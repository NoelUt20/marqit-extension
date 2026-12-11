import { STYLES, formatCitation, hasSource, buildInsert } from "./src/citation.js";
import * as store from "./src/store.js";
import { demoCapture, receiveCapture, startBridge, stopBridge, bridgeStatus } from "./src/pen.js";
import { readPhoto } from "./src/photo.js";
import { readPdf } from "./src/pdf.js";
import { readStroke } from "./src/stroke.js";

// The panel has three views (Capture, Sources, Settings), an introduction the
// first time, and a sheet for a source's details.

const $ = (id) => document.getElementById(id);
const el = {
  penStatus: $("penStatus"), battery: $("battery"), batteryText: $("batteryText"), batteryFill: $("batteryFill"),
  citation: $("citation"), style: $("style"), page: $("page"), passages: $("passages"),
  captureState: $("captureState"), liveDot: $("liveDot"), liveText: $("liveText"), liveSub: $("liveSub"),
  insert: $("insert"), undo: $("undo"), pause: $("pause"),
  sourceList: $("sourceList"), search: $("search"), hits: $("searchHits"),
  sheet: $("sheet"), sheetTitle: $("sheetTitle"), sourceForm: $("sourceForm"),
  autoInsert: $("autoInsert"), bridgeOn: $("bridgeOn"), bridgeUrl: $("bridgeUrl"), bridgeState: $("bridgeState"),
};

let state = { sources: [], activeId: null, captures: [], settings: {} };
let view = "capture";        // capture | sources | settings | welcome
let usedDemo = false;
let seenTop = null;          // newest capture already handled, so old ones are not re-inserted
let lastInsert = null;       // { captureId, sourceId, citedNow, ok }
let queue = Promise.resolve();
const status = new Map();    // capture id -> inserted | waiting | copied | failed | undone (this session)
let insertMsg = "";          // the last thing that happened, shown under "Writing into …"
let insertMsgAt = 0;
let docLabel = null;         // name of the document passages go into, or null

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const isMac = /Mac/.test(navigator.platform);
const key = (k) => (isMac ? `⌘${k}` : `Ctrl+${k}`);
const make = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const KIND = { case: "Case", book: "Book", other: "Other" };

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
  $("viewWelcome").hidden = v !== "welcome";
  $("viewCapture").hidden = v !== "capture";
  $("viewSources").hidden = v !== "sources";
  $("viewSettings").hidden = v !== "settings";
  document.querySelector(".views").hidden = v === "welcome";
  document.querySelectorAll("[data-view]").forEach((b) => {
    if (b.dataset.view === v) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  render();
}

function applyTheme(theme) {
  const light = theme === "light";
  document.documentElement.dataset.theme = light ? "light" : "dark";
  $("iconSun").toggleAttribute("hidden", light);
  $("iconMoon").toggleAttribute("hidden", !light);
  const label = light ? "Switch to dark mode" : "Switch to light mode";
  $("theme").setAttribute("aria-label", label);
  $("theme").title = label;
}

function renderStatus() {
  const b = bridgeStatus();
  let label = "No pen connected";
  let battery = null;
  if (state.settings.bridgeOn && b.reachable) {
    label = b.pen && b.pen.connected === false ? "Bridge on, no pen" : "Pen connected";
    if (b.pen && typeof b.pen.battery === "number") battery = b.pen.battery;
  } else if (usedDemo) {
    label = "Example pen";
    battery = 82; // simulated
  }
  el.penStatus.textContent = label;
  el.battery.hidden = battery === null;
  if (battery !== null) {
    el.batteryText.textContent = `${Math.round(battery)}%`;
    el.batteryFill.setAttribute("width", String(Math.max(1, (11 * battery) / 100)));
  }
  if (!photoBusy && !photoState) {
    el.captureState.textContent = label === "Pen connected" ? "Listening for the pen" : "Highlight with the pen, or add a page";
  }
  if (!state.settings.bridgeOn) el.bridgeState.textContent = "Off.";
  else el.bridgeState.textContent = b.reachable ? "Listening. The bridge is running." : "Can’t reach the bridge at this address.";
}

// ---- Capture view ---------------------------------------------------------

function renderSteps(src, mine) {
  const now = !src || !hasSource(src.fields) ? 1 : mine.length ? 3 : 2;
  document.querySelectorAll(".steps li").forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle("done", n < now);
    li.classList.toggle("now", n === now);
  });
}

function passageMeta(cap, isNewest) {
  const meta = make("div", "meta");
  const st = status.get(cap.id);
  const words = { inserted: "Inserted", waiting: "Waiting for your document", copied: "Copied", failed: "Not inserted", undone: "Undone" };
  meta.append(make("span", null, st ? `${words[st]} ${clock(cap.at)}` : clock(cap.at)));
  if (cap.page) meta.append(make("span", null, `p. ${cap.page}`));
  if (cap.uncertain && cap.uncertain.length) {
    const u = make("span", null, "Check the wording");
    u.title = `Hard to read: ${cap.uncertain.join(", ")}`;
    meta.append(u);
  }
  const again = make("button", "link", st === "inserted" ? "Insert again" : "Insert");
  again.type = "button";
  again.addEventListener("click", () => enqueueInsert(cap));
  meta.append(again);
  if (isNewest) meta.append(make("span", null, "Click the text to correct it"));
  return meta;
}

function renderPassages(src, mine) {
  const box = el.passages;
  if (!mine.length) {
    const empty = make("div", "empty");
    empty.append(make("p", null, hasSource(src && src.fields)
      ? "Highlight a line with the pen, or add a photo or PDF of a highlighted page."
      : "Start by adding what you’re reading, so the citation is right."));
    const b = make("button", "link", hasSource(src && src.fields) ? "Add an example passage" : "Add a source");
    b.type = "button";
    b.addEventListener("click", () => (hasSource(src && src.fields) ? runDemo() : openSheet("edit")));
    empty.append(b);
    box.replaceChildren(empty);
    return;
  }
  const newest = mine[0];
  const sections = [...src.sections].reverse(); // current page first
  const out = [];
  for (const sec of sections) {
    const items = mine.filter((c) => c.sectionId === sec.id);
    if (!items.length) continue;
    const head = make("div", "page-head");
    head.append(make("span", null, sec.page ? `Page ${sec.page}` : "No page number"));
    head.append(make("span", null, `${items.length} passage${items.length === 1 ? "" : "s"}`));
    const list = make("ol", "plist");
    for (const cap of items) {
      const li = make("li", "passage" + (cap === newest ? "" : " old") + (cap.isHeading && state.settings.autoFormat !== false ? " heading" : ""));
      if (cap.colour) li.dataset.colour = cap.colour;
      const q = make("p", "q");
      const mark = make("span", "mark");
      if (cap.html) mark.innerHTML = cap.html; // built from escaped text, see photo.js styledHtml
      else mark.textContent = cap.text;
      q.append(mark);
      if (cap === newest) {
        q.contentEditable = "plaintext-only";
        q.spellcheck = false;
        q.setAttribute("aria-label", "Newest passage, click to correct");
        q.addEventListener("blur", async () => {
          const text = q.textContent.trim();
          if (text && text !== cap.text) { await store.updateCapture(cap.id, { text, html: null }); await refresh(); }
        });
      }
      li.append(q, passageMeta(cap, cap === newest));
      list.append(li);
    }
    out.push(head, list);
  }
  box.replaceChildren(...out);
}

function renderLive() {
  const auto = !!state.settings.autoInsert;
  el.liveDot.classList.toggle("on", auto && !!docLabel);
  if (!auto) el.liveText.textContent = "Paused. Passages wait here.";
  else el.liveText.textContent = docLabel ? `Writing into ${docLabel}` : "Open a Google Doc to start writing";
  const fresh = insertMsg && Date.now() - insertMsgAt < 8000;
  el.liveSub.textContent = fresh ? insertMsg
    : auto ? (docLabel ? "Each highlight goes in as you make it" : "Passages wait until a document is open")
    : "Click Insert to put the newest one in";
  el.pause.textContent = auto ? "Pause" : "Resume";
  el.insert.hidden = auto || !state.captures.length;
  const cur = state.captures[0];
  el.undo.hidden = !(lastInsert && lastInsert.ok && cur && lastInsert.captureId === cur.id);
}

function renderCapture() {
  const src = store.active(state);
  const mine = state.captures.filter((c) => src && c.sourceId === src.id);
  renderSteps(src, mine);
  const cite = src && hasSource(src.fields) ? formatCitation(src.fields, state.settings.style) : null;
  if (cite) { el.citation.innerHTML = cite.html; el.citation.classList.remove("placeholder"); }
  else { el.citation.textContent = "Nothing yet"; el.citation.classList.add("placeholder"); }
  $("changeSource").textContent = cite ? "Change" : "Add";
  if (el.style.options.length !== STYLES.length) el.style.replaceChildren(...STYLES.map((s) => new Option(s, s)));
  el.style.value = state.settings.style;
  const sec = src && src.sections[src.sections.length - 1];
  if (document.activeElement !== el.page) el.page.value = (sec && sec.page) || "";
  $("newPage").hidden = !(sec && mine.some((c) => c.sectionId === sec.id));
  renderPassages(src, mine);
  renderLive();
}

// ---- Sources view ---------------------------------------------------------

function sourceSummary(src) {
  const caps = state.captures.filter((c) => c.sourceId === src.id);
  const pages = [...new Set(caps.map((c) => parseInt(c.page, 10)).filter((n) => !Number.isNaN(n)))].sort((a, b) => a - b);
  let s = `${caps.length} passage${caps.length === 1 ? "" : "s"}`;
  if (pages.length) s += pages.length === 1 ? `, page ${pages[0]}` : `, pages ${pages[0]}–${pages[pages.length - 1]}`;
  const last = caps.reduce((m, c) => Math.max(m, c.at), 0);
  if (last) s += ` · ${ago(last)}`;
  return { s, last };
}

function renderSources() {
  const q = el.search.value.trim().toLowerCase();
  const rows = state.sources
    .map((src) => {
      const cite = hasSource(src.fields) ? formatCitation(src.fields, state.settings.style).text : "New source, no details yet";
      return { src, cite, ...sourceSummary(src) };
    })
    .filter((r) => !q || r.cite.toLowerCase().includes(q) || store.tabTitle(r.src).toLowerCase().includes(q))
    .sort((a, b) => (b.src.id === state.activeId) - (a.src.id === state.activeId) || b.last - a.last);

  el.sourceList.replaceChildren(...rows.map(({ src, cite, s }) => {
    const li = make("li");
    const b = make("button", "source-item");
    b.type = "button";
    const k = make("span", "k");
    k.append(make("span", null, KIND[src.fields && src.fields.kind] || "Source"));
    if (src.id === state.activeId) k.append(make("span", "cur", "Current"));
    b.append(k, make("span", "t", cite), make("span", "s", s));
    b.addEventListener("click", async () => { await store.setActive(src.id); state = await store.load(); showView("capture"); });
    li.append(b);
    return li;
  }));
  if (!rows.length) {
    const li = make("li");
    li.append(make("p", "muted", q ? "No source matches." : "No sources yet."));
    el.sourceList.replaceChildren(li);
  }

  // Passages that match the search
  const hits = q.length >= 2 ? state.captures.filter((c) => c.text.toLowerCase().includes(q)).slice(0, 30) : [];
  el.hits.hidden = !hits.length;
  if (hits.length) {
    const nodes = [make("h2", null, `Passages (${hits.length})`)];
    for (const c of hits) {
      const src = state.sources.find((s) => s.id === c.sourceId);
      const b = make("button", "hit");
      b.type = "button";
      const qn = make("span", "q");
      const i = c.text.toLowerCase().indexOf(q);
      const from = Math.max(0, i - 60);
      qn.append((from ? "…" : "") + c.text.slice(from, i));
      qn.append(make("mark", null, c.text.slice(i, i + q.length)));
      qn.append(c.text.slice(i + q.length, i + q.length + 80) + (i + q.length + 80 < c.text.length ? "…" : ""));
      b.append(qn, make("span", "s", `${store.tabTitle(src)}${c.page ? `, p. ${c.page}` : ""}`));
      b.addEventListener("click", async () => { if (src) { await store.setActive(src.id); state = await store.load(); } showView("capture"); });
      nodes.push(b);
    }
    el.hits.replaceChildren(...nodes);
  }
}

// ---- Render ---------------------------------------------------------------

function render() {
  applyTheme(state.settings.theme);
  renderStatus();
  if (view === "capture") renderCapture();
  if (view === "sources") renderSources();
  document.querySelectorAll("[data-layout]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.layout === state.settings.layout)));
  const autoFmt = state.settings.autoFormat !== false;
  document.querySelectorAll("[data-format]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.format === "auto") === autoFmt)));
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
    render();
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

async function insertCapture(capture) {
  const data = await store.load();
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
    quote: capture.text, quoteHtml: capture.html, page: capture.page, citation, layout: data.settings.layout,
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

  if (ok) setInsertState(doc.tab.active ? "Inserted" : `Inserted into ${docName(doc.tab)}`, true);
  else if (waits && !doc) setInsertState(pending.length === 1 ? "Open a Google Doc and this passage goes in by itself." : `Open a Google Doc and the ${pending.length} passages go in by themselves.`);
  else if (waits) setInsertState(`${pending.length === 1 ? "Goes" : `${pending.length} passages go`} into ${docName(doc.tab)} when you switch to it.`);
  else if (copied) setInsertState(tab ? `Copied. Press ${key("V")} in the doc.` : `Copied. Open a Google Doc or Word document and press ${key("V")}.`);
  else setInsertState("Couldn’t insert or copy.");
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
  setInsertState(ok ? "Undone" : `Press ${key("Z")} in the doc to undo.`);
  renderCapture();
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
  el.sheetTitle.textContent = mode === "new" ? "New source" : hasSource(fields) ? "Source" : "What are you reading?";
  removeArmed = false;
  $("removeSource").textContent = "Remove this source";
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
  showView("capture");
  refresh();
});
$("cancel").addEventListener("click", closeSheet);
$("removeSource").addEventListener("click", async () => {
  if (!removeArmed) { removeArmed = true; $("removeSource").textContent = "Click again to remove it and its passages"; return; }
  await store.closeSource(state.activeId);
  closeSheet();
  await refresh();
});

// ---- Wiring ---------------------------------------------------------------

document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
$("changeSource").addEventListener("click", () => openSheet("edit"));
$("newSource").addEventListener("click", () => openSheet("new"));
$("pickFile").addEventListener("click", () => $("photoInput").click());
el.search.addEventListener("input", renderSources);

el.style.addEventListener("change", async () => { await store.saveSettings({ style: el.style.value }); await refresh(); });
el.page.addEventListener("input", async () => {
  const src = store.active(state);
  if (!src) return;
  const sec = src.sections[src.sections.length - 1];
  await store.setSectionPage(src.id, sec.id, el.page.value.trim());
});
$("newPage").addEventListener("click", async () => {
  const src = store.active(state);
  if (!src) return;
  await store.addSection(src.id);
  await refresh();
  el.page.focus();
});

$("theme").addEventListener("click", async () => {
  await store.saveSettings({ theme: state.settings.theme === "light" ? "dark" : "light" });
  await refresh();
});
document.querySelectorAll("[data-layout]").forEach((b) =>
  b.addEventListener("click", async () => {
    await store.saveSettings({ layout: b.dataset.layout });
    await refresh();
    setInsertState(b.dataset.layout === "bullets" ? "Next passages go in as bullet points" : "Next passages go in as running text");
  })
);

document.querySelectorAll("[data-format]").forEach((b) =>
  b.addEventListener("click", async () => {
    const on = b.dataset.format === "auto";
    await store.saveSettings({ autoFormat: on });
    await refresh();
    setInsertState(on ? "Headings and lists from the page are kept" : "Passages go in exactly as highlighted");
  })
);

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
  usedDemo = true;
  await demoCapture();
  showView("capture");
  await refresh();
}
$("demo").addEventListener("click", runDemo);

$("manualAdd").addEventListener("click", async () => {
  const text = $("manualText").value.trim();
  if (!text) return;
  $("manualText").value = "";
  await receiveCapture(text);
  showView("capture");
  await refresh();
});

$("clear").addEventListener("click", async () => {
  if ($("clear").dataset.armed !== "1") { $("clear").dataset.armed = "1"; $("clear").textContent = "Click again to delete everything"; return; }
  $("clear").dataset.armed = "";
  $("clear").textContent = "Clear all sources and passages";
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
  else { stopBridge(); renderStatus(); }
}

// Introduction
$("welcomeStart").addEventListener("click", async () => {
  await store.saveSettings({ onboarded: true });
  state = await store.load();
  showView("capture");
  openSheet("edit");
});
$("welcomeDemo").addEventListener("click", async () => {
  await store.saveSettings({ onboarded: true });
  await runDemo();
});
$("showWelcome").addEventListener("click", () => showView("welcome"));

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
  if (!text) renderStatus();
  if (!busy && text) setTimeout(() => { if (!photoBusy && photoState === text) setPhotoState(""); }, 10000);
}
const isPdf = (f) => f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name || ""));
const isImage = (f) => f && (f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name || ""));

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
    if (pdf) ({ pages, truncated } = await readPdf(file, { ...opts, visual: !state.settings.pdfText }));
    else {
      const r = await readPhoto(file, opts);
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
        await receiveCapture(p.text, { page: pg.page || undefined, colour: p.colour, uncertain: p.uncertain, html: p.html, isHeading: p.isHeading, heading: p.heading });
        total += 1;
      }
    }
    const where = pages.length > 1
      ? `${pages.length} pages`
      : pages[0].page ? `page ${pages[0].page}` : pdf ? "the PDF" : "the photo";
    let msg = `${total} passage${total === 1 ? "" : "s"} from ${where}.`;
    if (truncated) msg += " Only the first 400 pages were read.";
    setPhotoState(msg, false);
    showView("capture");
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
    showView("capture");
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
  const fresh = !state.settings.onboarded && !state.captures.length && !state.sources.some((s) => hasSource(s.fields));
  showView(fresh ? "welcome" : "capture");
  await refresh();
  applyBridge(state.settings);
})();

// Keep "Writing into …" up to date as documents are opened, renamed or closed.
chrome.tabs.onActivated.addListener(() => updateDocLabel());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.title || info.url || info.status === "complete") updateDocLabel(); });
chrome.tabs.onRemoved.addListener(() => setTimeout(updateDocLabel, 100));
