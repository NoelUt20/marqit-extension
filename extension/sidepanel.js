import { STYLES, formatCitation, hasSource, buildInsert } from "./src/citation.js";
import * as store from "./src/store.js";
import { demoCapture, receiveCapture, startBridge, stopBridge, bridgeStatus } from "./src/pen.js";

const $ = (id) => document.getElementById(id);
const el = {
  penStatus: $("penStatus"), battery: $("battery"), batteryText: $("batteryText"), batteryFill: $("batteryFill"),
  captureTime: $("captureTime"), empty: $("empty"), current: $("current"), quote: $("quote"),
  citation: $("citation"), style: $("style"), styleLabel: $("styleLabel"),
  sourceForm: $("sourceForm"), insert: $("insert"), undo: $("undo"), hint: $("hint"),
  earlierWrap: $("earlierWrap"), earlier: $("earlier"), settings: $("settings"),
  bridgeOn: $("bridgeOn"), bridgeUrl: $("bridgeUrl"), bridgeState: $("bridgeState"),
};

let state = { captures: [], settings: {} };
let usedDemo = false;
let hintTimer = null;

const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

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

function renderCurrent() {
  const [cur, ...rest] = state.captures;
  el.empty.hidden = !!cur;
  el.current.hidden = !cur;
  el.captureTime.textContent = cur ? clock(cur.at) : "";

  if (cur) {
    if (document.activeElement !== el.quote) el.quote.textContent = cur.text;
    const cite = formatCitation(cur.source, state.settings.style);
    if (hasSource(cur.source)) {
      el.citation.innerHTML = cite.html;
      el.citation.classList.remove("placeholder");
    } else {
      el.citation.textContent = "Add source";
      el.citation.classList.add("placeholder");
    }
  }

  el.styleLabel.textContent = `${state.settings.style} ▾`;
  el.style.value = state.settings.style;

  document.querySelectorAll("[data-layout]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.layout === state.settings.layout));
  });

  el.earlierWrap.hidden = rest.length === 0;
  el.earlier.replaceChildren(
    ...rest.slice(0, 5).map((c) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.title = "Use this one";
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = c.text;
      const at = document.createElement("span");
      at.className = "at";
      at.textContent = clock(c.at);
      btn.append(t, at);
      btn.addEventListener("click", async () => {
        await store.bringToTop(c.id);
        resetInsert();
        await refresh();
      });
      li.append(btn);
      return li;
    })
  );
}

async function refresh() {
  state = await store.load();
  renderCurrent();
  renderStatus();
}

function showHint(text, ms = 6000) {
  el.hint.textContent = text;
  clearTimeout(hintTimer);
  if (ms) hintTimer = setTimeout(() => (el.hint.textContent = ""), ms);
}

function resetInsert() {
  el.insert.textContent = "Insert";
  el.undo.hidden = true;
  el.hint.textContent = "";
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

async function insert() {
  const cur = state.captures[0];
  if (!cur) return;
  const cite = hasSource(cur.source) ? formatCitation(cur.source, state.settings.style) : { text: "", html: "" };
  const payload = buildInsert(cur.text, cite, state.settings.layout);
  const copied = await copyToClipboard(payload);
  const paste = /Mac/.test(navigator.platform) ? "⌘V" : "Ctrl+V";

  const tab = await activeDocsTab();
  if (!tab) {
    el.insert.textContent = copied ? "Copied" : "Insert";
    showHint(copied ? `Open a Google Doc, or paste it anywhere with ${paste}.` : "Couldn’t copy. Select the text above and copy it.");
    return;
  }
  let res = null;
  try { res = await sendToTab(tab, { type: "marqit-insert", ...payload }); } catch { res = null; }
  if (res && res.ok) {
    el.insert.textContent = "Inserted";
    el.undo.hidden = false;
    showHint("");
  } else {
    el.insert.textContent = copied ? "Copied" : "Insert";
    showHint(copied ? `Click in the document and press ${paste}.` : "Couldn’t insert or copy.");
  }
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
  resetInsert();
  if (!ok) showHint(`Press ${/Mac/.test(navigator.platform) ? "⌘Z" : "Ctrl+Z"} in the document to undo.`);
}

// ---- Source editor --------------------------------------------------------

function openSourceForm() {
  const cur = state.captures[0];
  const src = (cur && cur.source) || { kind: "case" };
  const f = el.sourceForm;
  for (const input of f.querySelectorAll("input, select")) input.value = src[input.name] ?? "";
  f.kind.value = src.kind || "case";
  showKind(f.kind.value);
  f.hidden = false;
  el.citation.parentElement.hidden = true;
  f.querySelector("[data-kind]:not([hidden]) input")?.focus();
}

function closeSourceForm() {
  el.sourceForm.hidden = true;
  el.citation.parentElement.hidden = false;
}

function showKind(kind) {
  el.sourceForm.querySelectorAll("[data-kind]").forEach((d) => {
    d.hidden = !d.dataset.kind.split(" ").includes(kind);
  });
}

el.sourceForm.kind.addEventListener("change", (e) => showKind(e.target.value));
el.sourceForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = el.sourceForm;
  const kind = f.kind.value;
  const source = { kind };
  f.querySelectorAll("[data-kind]").forEach((d) => {
    if (!d.dataset.kind.split(" ").includes(kind)) return;
    d.querySelectorAll("input").forEach((i) => { if (i.value.trim()) source[i.name] = i.value.trim(); });
  });
  await store.updateCapture(state.captures[0].id, { source });
  closeSourceForm();
  resetInsert();
  await refresh();
});
$("sourceCancel").addEventListener("click", closeSourceForm);
el.citation.addEventListener("click", openSourceForm);

// ---- Wiring ---------------------------------------------------------------

for (const s of STYLES) el.style.add(new Option(s, s));
el.style.addEventListener("change", async () => {
  await store.saveSettings({ style: el.style.value });
  resetInsert();
  await refresh();
});

document.querySelectorAll("[data-layout]").forEach((b) =>
  b.addEventListener("click", async () => {
    await store.saveSettings({ layout: b.dataset.layout });
    resetInsert();
    await refresh();
  })
);

el.quote.addEventListener("blur", async () => {
  const cur = state.captures[0];
  const text = el.quote.textContent.trim();
  if (cur && text && text !== cur.text) {
    await store.updateCapture(cur.id, { text });
    resetInsert();
    await refresh();
  }
});

el.insert.addEventListener("click", insert);
el.undo.addEventListener("click", undo);

async function runDemo() {
  usedDemo = true;
  await demoCapture();
  resetInsert();
  await refresh();
}
$("emptyDemo").addEventListener("click", runDemo);
$("demo").addEventListener("click", async () => { await runDemo(); el.settings.hidden = true; });

$("openSettings").addEventListener("click", () => { el.settings.hidden = false; });
$("closeSettings").addEventListener("click", () => { el.settings.hidden = true; });

$("manualAdd").addEventListener("click", async () => {
  const text = $("manualText").value.trim();
  if (!text) return;
  await receiveCapture(text);
  $("manualText").value = "";
  el.settings.hidden = true;
  resetInsert();
  await refresh();
});

$("clear").addEventListener("click", async () => {
  await store.clearCaptures();
  resetInsert();
  await refresh();
});

el.bridgeOn.addEventListener("change", async () => {
  const s = await store.saveSettings({ bridgeOn: el.bridgeOn.checked });
  applyBridge(s);
});
el.bridgeUrl.addEventListener("change", async () => {
  const s = await store.saveSettings({ bridgeUrl: el.bridgeUrl.value.trim() || "http://127.0.0.1:8765" });
  applyBridge(s);
});

function applyBridge(settings) {
  state.settings = settings;
  if (settings.bridgeOn) startBridge(() => { resetInsert(); refresh(); });
  else { stopBridge(); renderStatus(); }
}

// Captures added elsewhere (another window, the bridge) show up here too.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.captures || changes.settings)) refresh();
});

// A hook for developers: in the panel's DevTools console,
//   marqit.receive("Some text", { kind: "other", text: "Source" })
window.marqit = {
  receive: async (text, source) => { await receiveCapture(text, source); await refresh(); },
};

(async function init() {
  $("version").textContent = chrome.runtime.getManifest().version;
  await refresh();
  el.bridgeOn.checked = !!state.settings.bridgeOn;
  el.bridgeUrl.value = state.settings.bridgeUrl;
  applyBridge(state.settings);
})();
