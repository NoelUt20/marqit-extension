// Where captured text comes from.
//
// The marqit pen does not exist yet, so there are four ways in today
// (a photo of a highlighted page is the fourth, see photo.js):
//   1. Demo pen      - built-in sample passages (simulated).
//   2. By hand       - paste or type text in Settings (real, manual).
//   3. Pen bridge    - a small local program (bridge/marqit_bridge.py) that the
//                      DIY prototype or any script can send text to. The panel
//                      polls it while it is open. This is the hook the real pen
//                      will use later.
//
// All three end in the same call: receiveCapture(text, { page, source }).

import { addCapture, load, setBridgeCursor } from "./store.js";

export const MARBURY = {
  kind: "case",
  name: "Marbury v. Madison",
  volume: "5",
  reporter: "U.S.",
  nominative: "1 Cranch",
  firstPage: "137",
  year: "1803",
};

// Sample passages from Marbury v. Madison. The pinpoint pages are placeholders
// for the demo and have not been checked against the reporter.
const DEMO = [
  {
    text: "His right originates in an act of congress passed in February 1801, concerning the district of Columbia.",
    pin: "155",
  },
  {
    text: "…he is entitled to the possession of those evidences of office, which, being completed, became his property.",
    pin: "156",
  },
  {
    text: "The last act to be done by the president, is the signature of the commission. He has then acted on the advice and consent of the senate to his own nomination. The time for deliberation has then passed. He has decided.",
    pin: "157",
  },
  {
    text: "The very essence of civil liberty certainly consists in the right of every individual to claim the protection of the laws, whenever he receives an injury.",
    pin: "163",
  },
  {
    text: "It is emphatically the province and duty of the judicial department to say what the law is.",
    pin: "177",
  },
];

let demoIndex = 0;

// page and source are optional: without them the page box and the current
// source are used.
export async function receiveCapture(text, { page, source, colour, uncertain, onlyBy, html, isHeading, heading } = {}) {
  if (!text || !String(text).trim()) return null;
  return addCapture({ text, page, source, colour, uncertain, onlyBy, html, isHeading, heading });
}

export async function demoCapture() {
  const d = DEMO[demoIndex % DEMO.length];
  demoIndex += 1;
  return receiveCapture(d.text, { page: d.pin, source: MARBURY });
}

// ---- Pen bridge -----------------------------------------------------------

let timer = null;
let lastStatus = { reachable: false, pen: null };

export function bridgeStatus() {
  return lastStatus;
}

async function pollOnce(onChange) {
  const { settings, bridgeCursor } = await load();
  const base = settings.bridgeUrl.replace(/\/+$/, "");
  let changed = false;
  try {
    const res = await fetch(`${base}/captures?after=${encodeURIComponent(bridgeCursor)}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    // If the bridge was restarted its counter starts again from 0.
    if (typeof body.latest === "number" && body.latest < bridgeCursor) {
      await setBridgeCursor(0);
    }
    for (const c of body.captures || []) {
      await receiveCapture(c.text, { page: c.page, source: c.source });
      await setBridgeCursor(c.id);
      changed = true;
    }
    const next = { reachable: true, pen: body.pen || null };
    if (JSON.stringify(next) !== JSON.stringify(lastStatus)) changed = true;
    lastStatus = next;
  } catch {
    if (lastStatus.reachable) changed = true;
    lastStatus = { reachable: false, pen: null };
  }
  if (changed) onChange();
}

export function startBridge(onChange) {
  stopBridge();
  pollOnce(onChange);
  timer = setInterval(() => pollOnce(onChange), 1500);
}

export function stopBridge() {
  if (timer) clearInterval(timer);
  timer = null;
  lastStatus = { reachable: false, pen: null };
}
