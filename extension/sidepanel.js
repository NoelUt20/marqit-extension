import { STYLES, formatCitation, hasSource, buildInsert } from "./src/citation.js";
import * as store from "./src/store.js";
import { demoCapture, receiveCapture, startBridge, stopBridge, bridgeStatus } from "./src/pen.js";
import { readPhoto } from "./src/photo.js";
import { readPdf } from "./src/pdf.js";

const $ = (id) => document.getElementById(id);
const el = {
  tabs: $("tabs"), sections: $("sections"), tpl: $("sectionTpl"),
  penStatus: $("penStatus"), battery: $("battery"), batteryText: $("batteryText"), batteryFill: $("batteryFill"),
  captureTime: $("captureTime"), insertState: $("insertState"), insert: $("insert"), undo: $("undo"),
  sheet: $("sheet"), sheetTitle: $("sheetTitle"), sourceForm: $("sourceForm"),
  autoInsert: $("autoInsert"), bridgeOn: $("bridgeOn"), bridgeUrl: $("bridgeUrl"), bridgeState: $("bridgeState"),
};

let state = { sources: [], activeId: null, captures: [], settings: {} };
let usedDemo = false;
let seenTop = null;        // newest capture already handled, so old ones are not re-inserted
let lastInsert = null;     // { captureId, sourceId, citedNow, ok }
let queue = Promise.resolve();

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const isMac = /Mac/.test(navigator.platform);
const key = (k) => (isMac ? `⌘${k}` : `Ctrl+${k}`);
const make = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

// ---- Rendering ------------------------------------------------------------

function applyTheme(theme) {
  const light = theme === "light";
  document.documentElement.dataset.theme = light ? "light" : "dark";
  $("iconSun").toggleAttribute("hidden", light);   // the sun switches to light mode
  $("iconMoon").toggleAttribute("hidden", !light); // the moon switches back to dark
  const label = light ? "Switch to dark mode" : "Switch to light mode";
  $("theme").setAttribute("aria-label", label);
  $("theme").title = label;
}

function renderStatus() {
  const b = bridgeStatus();
  let label = "Pen not connected";
  let battery = null;
  if (state.settings.bridgeOn && b.reachable) {
    label = b.pen && b.pen.connected === false ? "Bridge running, pen not connected" : "Pen connected";
    if (b.pen && typeof b.pen.battery === "number") battery = b.pen.battery;
  } else if (usedDemo) {
    label = "Demo pen";
    battery = 82; // simulated
  }
  el.penStatus.textContent = label;
  el.battery.hidden = battery === null;
  if (battery !== null) {
    el.batteryText.textContent = `${Math.round(battery)}%`;
    el.batteryFill.setAttribute("width", String(Math.max(1, (11 * battery) / 100)));
  }
  if (!state.settings.bridgeOn) el.bridgeState.textContent = "Off.";
  else el.bridgeState.textContent = b.reachable ? "Listening. The bridge is running." : "Can’t reach the bridge at this address.";
}

function renderTabs() {
  el.tabs.replaceChildren(
    ...state.sources.map((src) => {
      const tab = make("div", "tab");
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(src.id === state.activeId));
      tab.tabIndex = 0;
      tab.title = store.tabTitle(src);
      tab.append(make("span", "name", store.tabTitle(src)));
      tab.addEventListener("click", async () => { await store.setActive(src.id); await refresh(); });
      tab.addEventListener("keydown", async (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); await store.setActive(src.id); await refresh(); }
      });
      if (state.sources.length > 1) {
        const x = make("button", "close");
        x.type = "button";
        x.setAttribute("aria-label", `Close ${store.tabTitle(src)}`);
        x.innerHTML = '<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1L1 7" stroke="currentColor" stroke-width="1.4"/></svg>';
        x.addEventListener("click", async (e) => { e.stopPropagation(); await store.closeSource(src.id); await refresh(); });
        tab.append(x);
      }
      return tab;
    })
  );
  const sel = el.tabs.querySelector('[aria-selected="true"]');
  if (sel) sel.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderSections() {
  const src = store.active(state);
  const { settings } = state;
  const focused = document.activeElement;
  const keepFocus = focused && focused.classList.contains("page-input") ? focused.dataset.section : null;
  const newest = state.captures[0];
  el.captureTime.textContent = newest ? clock(newest.at) : "";

  if (!src) { el.sections.replaceChildren(); return; }
  const cite = hasSource(src.fields) ? formatCitation(src.fields, settings.style) : null;
  const mine = state.captures.filter((c) => c.sourceId === src.id).reverse(); // oldest first

  el.sections.replaceChildren(
    ...src.sections.map((sec, i) => {
      const isLast = i === src.sections.length - 1;
      const box = el.tpl.content.firstElementChild.cloneNode(true);

      const c = box.querySelector(".citation");
      if (cite) c.innerHTML = cite.html;
      else { c.textContent = "No source yet. Click Edit to add one."; c.classList.add("placeholder"); }
      box.querySelector(".edit").addEventListener("click", () => openSheet("edit"));

      const select = box.querySelector("select");
      for (const s of STYLES) select.add(new Option(s, s));
      select.value = settings.style;
      select.addEventListener("change", async () => { await store.saveSettings({ style: select.value }); await refresh(); });
      box.querySelector(".style-label").textContent = `${settings.style} ▾`;

      // Passages in this section
      const items = mine.filter((x) => x.sectionId === sec.id);
      const tree = box.querySelector(".tree");
      tree.replaceChildren(
        ...items.map((cap) => {
          const li = make("li");
          if (cap.colour) { li.dataset.colour = cap.colour; li.append(make("span", "dot")); li.lastChild.title = `${cap.colour[0].toUpperCase()}${cap.colour.slice(1)} highlight`; }
          if (cap === mine[mine.length - 1]) {
            const q = make("p", "quote", cap.text);
            q.contentEditable = "plaintext-only";
            q.spellcheck = false;
            q.setAttribute("aria-label", "Transcribed text");
            q.addEventListener("blur", async () => {
              const text = q.textContent.trim();
              if (text && text !== cap.text) { await store.updateCapture(cap.id, { text }); await refresh(); }
            });
            li.append(q);
          } else {
            const b = make("button", "older", cap.text);
            b.type = "button";
            b.title = "Insert again";
            if (cap.page && cap.page !== sec.page) b.append(make("span", "p", `p. ${cap.page}`));
            b.addEventListener("click", () => enqueueInsert(cap));
            li.append(b);
          }
          return li;
        })
      );
      box.querySelector(".empty").hidden = !(isLast && items.length === 0);
      box.querySelector(".demo").addEventListener("click", runDemo);

      // Photo of a highlighted page (only in the last box)
      const drop = box.querySelector(".drop");
      if (isLast) {
        drop.querySelector(".pick").addEventListener("click", () => $("photoInput").click());
        drop.querySelector(".photo-state").textContent = photoState;
        drop.classList.toggle("busy", photoBusy);
      } else drop.remove();

      // Page
      const input = box.querySelector(".page-input");
      input.value = sec.page || "";
      input.dataset.section = sec.id;
      input.setAttribute("aria-label", "Page you are reading");
      input.addEventListener("input", () => store.setSectionPage(src.id, sec.id, input.value.trim()));
      const np = box.querySelector(".new-page");
      if (isLast) np.addEventListener("click", async () => {
        await store.addSection(src.id);
        state = await store.load();
        render();
        focusLastPage();
      });
      else np.remove();
      return box;
    })
  );
  if (keepFocus) {
    const again = el.sections.querySelector(`.page-input[data-section="${keepFocus}"]`);
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  }
}

function focusLastPage() {
  const inputs = el.sections.querySelectorAll(".page-input");
  const last = inputs[inputs.length - 1];
  if (last) { last.focus(); last.scrollIntoView({ block: "nearest" }); }
}

function render() {
  const { settings } = state;
  applyTheme(settings.theme);
  renderTabs();
  renderSections();

  const cur = state.captures[0];
  el.insert.hidden = settings.autoInsert || !cur;
  const mine = lastInsert && cur && lastInsert.captureId === cur.id && lastInsert.sourceId === state.activeId;
  el.undo.hidden = !(mine && lastInsert.ok);
  if (!mine) setInsertState("");

  document.querySelectorAll("[data-layout]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.layout === settings.layout));
  });
}

function setInsertState(text, done = false) {
  el.insertState.textContent = text;
  el.insertState.classList.toggle("done", done);
}

let refreshing = false;
let again = false;
async function refresh() {
  // Typing in a page box saves on every key; don't rebuild the box under the cursor.
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    state = await store.load();
    if (!state.sources.length) { await store.addSource(null); state = await store.load(); }
    const typing = document.activeElement && document.activeElement.classList.contains("page-input");
    if (!typing) render(); else { renderTabs(); }
    renderStatus();
    // A new passage arrived while the panel is open: put it in the document.
    // Several can arrive at once (one photo can hold several highlights):
    // insert every new one, oldest first.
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
  const payload = buildInsert({ quote: capture.text, page: capture.page, citation, layout: data.settings.layout });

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
  lastInsert = { captureId: capture.id, sourceId: capture.sourceId, citedNow: citeNow, ok };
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
  el.undo.hidden = true;
  setInsertState(ok ? "Undone" : `Press ${key("Z")} in the doc to undo.`);
}

// ---- Citation sheet (Edit / new tab) ------------------------------------------

let sheetMode = "edit";

function showKind(kind) {
  el.sourceForm.querySelectorAll("[data-kind]").forEach((d) => {
    d.hidden = !d.dataset.kind.split(" ").includes(kind);
  });
}

function openSheet(mode) {
  sheetMode = mode;
  const src = store.active(state);
  const prevKind = (src && src.fields && src.fields.kind) || "book";
  const fields = mode === "new" ? { kind: prevKind } : (src && src.fields) || { kind: "book" };
  const f = el.sourceForm;
  for (const input of f.querySelectorAll("input, select")) input.value = fields[input.name] ?? "";
  f.kind.value = fields.kind;
  showKind(fields.kind);
  el.sheetTitle.textContent = mode === "new" ? "New source" : "Citation";
  $("settings").hidden = mode === "new";
  el.sheet.hidden = false;
  f.querySelector("[data-kind]:not([hidden]) input")?.focus();
}

function closeSheet() { el.sheet.hidden = true; }

el.sourceForm.kind.addEventListener("change", (e) => showKind(e.target.value));
el.sourceForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = el.sourceForm;
  const kind = f.kind.value;
  const fields = { kind };
  f.querySelectorAll("[data-kind]").forEach((d) => {
    if (!d.dataset.kind.split(" ").includes(kind)) return;
    d.querySelectorAll("input").forEach((i) => { if (i.value.trim()) fields[i.name] = i.value.trim(); });
  });
  const src = store.active(state);
  const blank = src && !hasSource(src.fields) && !state.captures.some((c) => c.sourceId === src.id);
  if (sheetMode === "new" && !blank) await store.addSource(hasSource(fields) ? fields : null);
  else if (src) await store.setFields(src.id, hasSource(fields) ? fields : null);
  closeSheet();
  await refresh();
});
$("cancel").addEventListener("click", closeSheet);
$("addTab").addEventListener("click", () => openSheet("new"));

// ---- Wiring ---------------------------------------------------------------

$("theme").addEventListener("click", async () => {
  await store.saveSettings({ theme: state.settings.theme === "light" ? "dark" : "light" });
  await refresh();
});

document.querySelectorAll("[data-layout]").forEach((b) =>
  b.addEventListener("click", async () => {
    await store.saveSettings({ layout: b.dataset.layout });
    await refresh();
  })
);

el.insert.addEventListener("click", () => state.captures[0] && enqueueInsert(state.captures[0]));
el.undo.addEventListener("click", undo);

async function runDemo() {
  usedDemo = true;
  await demoCapture();
  await refresh();
}
$("demo").addEventListener("click", async () => { closeSheet(); await runDemo(); });

$("manualAdd").addEventListener("click", async () => {
  const text = $("manualText").value.trim();
  if (!text) return;
  $("manualText").value = "";
  closeSheet();
  await receiveCapture(text);
  await refresh();
});

$("clear").addEventListener("click", async () => {
  await store.clearAll();
  lastInsert = null;
  closeSheet();
  await refresh();
});

el.autoInsert.addEventListener("change", async () => {
  await store.saveSettings({ autoInsert: el.autoInsert.checked });
  await refresh();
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

// Changes from elsewhere (the bridge, another window) show up here too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.captures || changes.settings || changes.sources || changes.activeId)) refresh();
});
// When you leave a page box, redraw everything.
document.addEventListener("focusout", (e) => {
  if (e.target.classList && e.target.classList.contains("page-input")) setTimeout(refresh, 0);
});

// ---- Photo of a highlighted page ----------------------------------------

let photoState = "";
let photoBusy = false;

function setPhotoState(text, busy = photoBusy) {
  photoState = text;
  photoBusy = busy;
  const box = el.sections.querySelector(".drop");
  if (box) {
    box.querySelector(".photo-state").textContent = text;
    box.classList.toggle("busy", busy);
  }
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
      lang: state.settings.ocrLang || "eng+swe",
      onProgress: ({ stage, progress }) => {
        if (stage === "Starting the reader") setPhotoState("Getting ready…", true);
        else if (stage.startsWith("Reading page")) setPhotoState(`${stage}…`, true);
        else if (stage === "Reading" && progress != null) setPhotoState(`Reading… ${Math.round(progress * 100)}%`, true);
      },
    };
    let pages;
    let truncated = false;
    if (pdf) ({ pages, truncated } = await readPdf(file, opts));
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
      // A new page starts a new grey box.
      const data = await store.load();
      const src = store.active(data);
      if (src && pg.page) {
        const sec = src.sections[src.sections.length - 1];
        const used = data.captures.some((c) => c.sectionId === sec.id);
        if (used && sec.page && sec.page !== pg.page) await store.addSection(src.id);
      }
      for (const p of pg.passages) {
        await receiveCapture(p.text, { page: pg.page || undefined, colour: p.colour, uncertain: p.uncertain });
        total += 1;
      }
    }
    const where = pages.length > 1
      ? `${pages.length} pages`
      : pages[0].page ? `page ${pages[0].page}` : pdf ? "the PDF" : "the photo";
    let msg = `${total} passage${total === 1 ? "" : "s"} from ${where}.`;
    if (truncated) msg += " Only the first 400 pages were read.";
    setPhotoState(msg, false);
    await refresh();
  } catch (e) {
    console.error(e);
    setPhotoState(e.userMessage || (pdf ? "Couldn’t read that PDF." : "Couldn’t read that photo."), false);
  }
}

$("photoInput").addEventListener("change", (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = "";
  handlePhoto(f);
});

// Drop a photo anywhere on the panel.
document.addEventListener("dragover", (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
  e.preventDefault();
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget == null) document.body.classList.remove("dragging");
});
document.addEventListener("drop", (e) => {
  document.body.classList.remove("dragging");
  const f = [...(e.dataTransfer ? e.dataTransfer.files : [])].find((x) => isImage(x) || isPdf(x));
  if (!f) return;
  e.preventDefault();
  handlePhoto(f);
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
};

(async function init() {
  $("version").textContent = chrome.runtime.getManifest().version;
  state = await store.load();
  seenTop = state.captures[0] ? state.captures[0].id : null; // don't re-insert what was there before
  await refresh();
  el.autoInsert.checked = !!state.settings.autoInsert;
  el.bridgeOn.checked = !!state.settings.bridgeOn;
  el.bridgeUrl.value = state.settings.bridgeUrl;
  applyBridge(state.settings);
})();
