import { STYLES, formatCitation, hasSource, buildInsert } from "./src/citation.js";
import * as store from "./src/store.js";
import { demoCapture, receiveCapture, startBridge, stopBridge, bridgeStatus } from "./src/pen.js";

const $ = (id) => document.getElementById(id);
const el = {
  penStatus: $("penStatus"), battery: $("battery"), batteryText: $("batteryText"), batteryFill: $("batteryFill"),
  captureTime: $("captureTime"), citation: $("citation"), style: $("style"), styleLabel: $("styleLabel"),
  quote: $("quote"), empty: $("empty"), page: $("page"), insertState: $("insertState"),
  insert: $("insert"), undo: $("undo"), earlierWrap: $("earlierWrap"), earlier: $("earlier"),
  sheet: $("sheet"), sheetTitle: $("sheetTitle"), sourceForm: $("sourceForm"),
  autoInsert: $("autoInsert"), bridgeOn: $("bridgeOn"), bridgeUrl: $("bridgeUrl"), bridgeState: $("bridgeState"),
};

let state = { captures: [], source: null, settings: {} };
let usedDemo = false;
let seenTop = null;        // newest capture already handled, so old ones are not re-inserted
let lastInsert = null;     // { captureId, citedNow, ok }
let queue = Promise.resolve();

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const isMac = /Mac/.test(navigator.platform);
const key = (k) => (isMac ? `⌘${k}` : `Ctrl+${k}`);

// ---- Rendering ------------------------------------------------------------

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

function applyTheme(theme) {
  const light = theme === "light";
  document.documentElement.dataset.theme = light ? "light" : "dark";
  $("iconSun").toggleAttribute("hidden", light);   // the sun switches to light mode
  $("iconMoon").toggleAttribute("hidden", !light); // the moon switches back to dark
  const label = light ? "Switch to dark mode" : "Switch to light mode";
  $("theme").setAttribute("aria-label", label);
  $("theme").title = label;
}

function render() {
  const { source, settings } = state;
  applyTheme(settings.theme);
  const [cur, ...rest] = state.captures;

  // Citation
  if (hasSource(source)) {
    el.citation.innerHTML = formatCitation(source, settings.style).html;
    el.citation.classList.remove("placeholder");
  } else {
    el.citation.textContent = "No source yet. Click Edit to add one.";
    el.citation.classList.add("placeholder");
  }
  el.styleLabel.textContent = `${settings.style} ▾`;
  el.style.value = settings.style;

  // Transcribed text
  el.quote.hidden = !cur;
  el.empty.hidden = !!cur;
  el.captureTime.textContent = cur ? clock(cur.at) : "";
  if (cur && document.activeElement !== el.quote) el.quote.textContent = cur.text;

  // Page box
  if (document.activeElement !== el.page) el.page.value = settings.page || "";

  // Insert state
  const manual = !settings.autoInsert;
  el.insert.hidden = !manual || !cur;
  const mine = lastInsert && cur && lastInsert.captureId === cur.id;
  el.undo.hidden = !(mine && lastInsert.ok);
  if (!mine) setInsertState("");

  document.querySelectorAll("[data-layout]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.layout === settings.layout));
  });

  // Earlier
  el.earlierWrap.hidden = rest.length === 0;
  el.earlier.replaceChildren(
    ...rest.slice(0, 5).map((c) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = "Insert again";
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = c.text;
      const at = document.createElement("span");
      at.className = "at";
      at.textContent = c.page ? `p. ${c.page}` : clock(c.at);
      btn.append(t, at);
      btn.addEventListener("click", () => enqueueInsert(c));
      li.append(btn);
      return li;
    })
  );
}

function setInsertState(text, done = false) {
  el.insertState.textContent = text;
  el.insertState.classList.toggle("done", done);
}

async function refresh() {
  state = await store.load();
  render();
  renderStatus();
  // A new passage arrived while the panel is open: put it in the document.
  const top = state.captures[0];
  if (top && top.id !== seenTop) {
    seenTop = top.id;
    if (state.settings.autoInsert) enqueueInsert(top);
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

async function activeDocsTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !/^https:\/\/docs\.google\.com\/document\//.test(tab.url || "")) return null;
  return tab;
}

async function sendToTab(tab, msg) {
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch {
    // The tab was open before marqit was installed: add the script now.
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/docs.js"] });
    return chrome.tabs.sendMessage(tab.id, msg);
  }
}

function enqueueInsert(capture) {
  queue = queue.then(() => insertCapture(capture)).catch((e) => console.error(e));
  return queue;
}

async function insertCapture(capture) {
  const { source, settings } = await store.load();
  // The full citation goes in once, before the first passage from a source.
  const citeNow = !!(source && capture.sourceId === source.id && !source.cited && hasSource(source));
  const citation = citeNow ? formatCitation(store.strip(source), settings.style) : null;
  const payload = buildInsert({ quote: capture.text, page: capture.page, citation, layout: settings.layout });

  const copied = await copyToClipboard(payload);
  const tab = await activeDocsTab();
  let ok = false;
  if (tab) {
    try { const res = await sendToTab(tab, { type: "marqit-insert", ...payload }); ok = !!(res && res.ok); } catch { ok = false; }
  }
  if (citeNow && (ok || copied)) await store.markCited(source.id, true);
  lastInsert = { captureId: capture.id, citedNow: citeNow, ok };
  state = await store.load();
  render();

  if (ok) setInsertState("Inserted", true);
  else if (copied) setInsertState(tab ? `Copied. Press ${key("V")} in the doc.` : `Copied. Open a Google Doc and press ${key("V")}.`);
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
  if (lastInsert && lastInsert.citedNow && state.source) await store.markCited(state.source.id, false);
  lastInsert = null;
  el.undo.hidden = true;
  setInsertState(ok ? "Undone" : `Press ${key("Z")} in the doc to undo.`);
}

// ---- Citation sheet (Edit / New source) ------------------------------------

let sheetMode = "edit";

function showKind(kind) {
  el.sourceForm.querySelectorAll("[data-kind]").forEach((d) => {
    d.hidden = !d.dataset.kind.split(" ").includes(kind);
  });
}

function openSheet(mode) {
  sheetMode = mode;
  const src = mode === "new" ? { kind: (state.source && state.source.kind) || "book" } : state.source || { kind: "book" };
  const f = el.sourceForm;
  for (const input of f.querySelectorAll("input, select")) input.value = src[input.name] ?? "";
  f.kind.value = src.kind;
  showKind(src.kind);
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
  const isNew = sheetMode === "new" || !state.source;
  await store.setSource(hasSource(fields) ? fields : null, { isNew });
  if (isNew) await store.saveSettings({ page: "" });
  closeSheet();
  await refresh();
});
$("cancel").addEventListener("click", closeSheet);
$("edit").addEventListener("click", () => openSheet("edit"));
$("newSource").addEventListener("click", () => openSheet("new"));

// ---- Wiring ---------------------------------------------------------------

$("theme").addEventListener("click", async () => {
  await store.saveSettings({ theme: state.settings.theme === "light" ? "dark" : "light" });
  await refresh();
});

for (const s of STYLES) el.style.add(new Option(s, s));
el.style.addEventListener("change", async () => {
  await store.saveSettings({ style: el.style.value });
  await refresh();
});

document.querySelectorAll("[data-layout]").forEach((b) =>
  b.addEventListener("click", async () => {
    await store.saveSettings({ layout: b.dataset.layout });
    await refresh();
  })
);

el.page.addEventListener("input", () => store.saveSettings({ page: el.page.value.trim() }));

el.quote.addEventListener("blur", async () => {
  const cur = state.captures[0];
  const text = el.quote.textContent.trim();
  if (cur && text && text !== cur.text) {
    await store.updateCapture(cur.id, { text });
    await refresh();
  }
});

el.insert.addEventListener("click", () => state.captures[0] && enqueueInsert(state.captures[0]));
el.undo.addEventListener("click", undo);

async function runDemo() {
  usedDemo = true;
  await demoCapture();
  await refresh();
}
$("emptyDemo").addEventListener("click", runDemo);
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
  await store.clearCaptures();
  lastInsert = null;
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

// Captures added elsewhere (the bridge, another window) show up here too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.captures || changes.settings || changes.source)) refresh();
});

// A hook for developers: in the panel's DevTools console,
//   marqit.receive("Some text", { page: "12", source: { kind: "other", text: "Source" } })
window.marqit = {
  receive: async (text, opts) => { await receiveCapture(text, opts); await refresh(); },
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
