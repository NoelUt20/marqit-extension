// Everything marqit keeps is stored locally in this browser (chrome.storage.local).
// Nothing is sent anywhere.

const DEFAULTS = {
  captures: [], // newest first: { id, text, page, source, sourceId, at }
  // The source you are reading now. `cited` turns true once its citation has
  // gone into the document, so it is only inserted once.
  source: null, // { id, kind, ...fields, cited }
  settings: {
    style: "Bluebook",
    theme: "dark",
    layout: "running",
    page: "",
    autoInsert: true,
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

// Replace the current source. isNew gives it a new id, so its citation is
// inserted again before the next passage.
export async function setSource(fields, { isNew = false } = {}) {
  const { source } = await load();
  const keep = !isNew && source && source.id;
  const next = fields
    ? { ...fields, id: keep ? source.id : crypto.randomUUID(), cited: keep ? !!source.cited : false }
    : null;
  await chrome.storage.local.set({ source: next });
  return next;
}

export async function markCited(sourceId, cited) {
  const { source } = await load();
  if (source && source.id === sourceId) await chrome.storage.local.set({ source: { ...source, cited } });
}

export async function addCapture({ text, page, source, at }) {
  const data = await load();
  let current = data.source;
  // Text from the bridge may say which source it is from.
  if (source && source.kind) {
    const same = current && sameSource(current, source);
    if (!same) current = await setSource(strip(source), { isNew: true });
  }
  const hasPage = page != null && page !== "";
  // A page sent with the text (the pen, the demo) becomes the page in the box.
  if (hasPage && String(page) !== data.settings.page) await saveSettings({ page: String(page) });
  const capture = {
    id: crypto.randomUUID(),
    text: String(text).trim(),
    page: hasPage ? String(page) : data.settings.page,
    source: current ? strip(current) : null,
    sourceId: current ? current.id : null,
    at: at || Date.now(),
  };
  await chrome.storage.local.set({ captures: [capture, ...data.captures].slice(0, MAX_CAPTURES) });
  return capture;
}

export async function updateCapture(id, patch) {
  const { captures } = await load();
  await chrome.storage.local.set({ captures: captures.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
}

export async function clearCaptures() {
  await chrome.storage.local.set({ captures: [] });
}

export async function setBridgeCursor(n) {
  await chrome.storage.local.set({ bridgeCursor: n });
}

function sameSource(a, b) {
  const x = strip(a), y = strip(b);
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].every((k) => String(x[k] ?? "") === String(y[k] ?? ""));
}

// Source fields without bookkeeping (and without a page: that is per passage).
export function strip(source) {
  if (!source) return null;
  const { id, cited, pin, ...rest } = source;
  return rest;
}
