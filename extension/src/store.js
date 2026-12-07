// Everything marqit keeps is stored locally in this browser (chrome.storage.local).
// Nothing is sent anywhere.

const DEFAULTS = {
  captures: [], // newest first: { id, text, source, at }
  settings: {
    style: "Bluebook",
    layout: "running",
    bridgeOn: false,
    bridgeUrl: "http://127.0.0.1:8765",
  },
  bridgeCursor: 0,
};

const MAX_CAPTURES = 200;

export async function load() {
  const data = await chrome.storage.local.get(DEFAULTS);
  data.settings = { ...DEFAULTS.settings, ...data.settings };
  return data;
}

export async function saveSettings(patch) {
  const { settings } = await load();
  const next = { ...settings, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export async function addCapture({ text, source, at }) {
  const { captures } = await load();
  // A new capture keeps the source of the one before it: you usually mark
  // several passages in the same book.
  // The page number is left out, since it is probably a different page.
  let inherited = null;
  if (!source && captures[0] && captures[0].source) {
    const { pin, ...rest } = captures[0].source;
    inherited = rest;
  }
  const capture = {
    id: crypto.randomUUID(),
    text: String(text).trim(),
    source: source || inherited,
    at: at || Date.now(),
  };
  const next = [capture, ...captures].slice(0, MAX_CAPTURES);
  await chrome.storage.local.set({ captures: next });
  return capture;
}

export async function updateCapture(id, patch) {
  const { captures } = await load();
  const next = captures.map((c) => (c.id === id ? { ...c, ...patch } : c));
  await chrome.storage.local.set({ captures: next });
}

export async function bringToTop(id) {
  const { captures } = await load();
  const hit = captures.find((c) => c.id === id);
  if (!hit) return;
  await chrome.storage.local.set({ captures: [hit, ...captures.filter((c) => c.id !== id)] });
}

export async function clearCaptures() {
  await chrome.storage.local.set({ captures: [] });
}

export async function setBridgeCursor(n) {
  await chrome.storage.local.set({ bridgeCursor: n });
}
