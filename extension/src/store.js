// Everything MarqIt keeps is stored locally in this browser (chrome.storage.local).
// Nothing is sent anywhere, except page photos and marked text to the AI once a
// key is added in Settings (see ai.js).
//
// sources:  one per tab. { id, fields: { kind, ... }, cited, sections: [{ id, page }] }
//           `cited` turns true once the source's citation is in the document,
//           so it is only inserted once. Each section is one grey box.
// captures: newest first. { id, text, page, sourceId, sectionId, at, colour?, uncertain? }
//           colour is the highlighter colour when the text came from a photo.
//           rewritten is the passage in plainer words; text is always the book's own.
//           html is the text with <b>, <i> and light parts seen in the picture.

const DEFAULTS = {
  sources: [],
  activeId: null,
  captures: [],
  settings: {
    style: "Bluebook",
    theme: "light",
    words: "asis",       // "asis" | "rewritten"
    aiKey: "",           // AI is on when there is one, see ai.js
    layout: "bullets",
    autoFormat: true,
    autoInsert: true,
    bridgeOn: false,
    bridgeUrl: "http://127.0.0.1:8765",
  },
  bridgeCursor: 0,
};

const MAX_CAPTURES = 500;
const uid = () => crypto.randomUUID();
const newSection = (page = "") => ({ id: uid(), page });

export async function load() {
  const data = await chrome.storage.local.get({ ...DEFAULTS, source: null });
  // Before 0.9 every panel had "dark" saved; it now starts light, like marqit.se.
  if (!data.settings.words) delete data.settings.theme;
  data.settings = { ...DEFAULTS.settings, ...data.settings };
  // Data from version 0.2 had a single source.
  if (!data.sources.length && data.source) {
    const { id, cited, ...fields } = data.source;
    const sec = newSection(data.settings.page || "");
    data.sources = [{ id, fields, cited: !!cited, sections: [sec] }];
    data.activeId = id;
    data.captures = data.captures.map((c) => ({ ...c, sourceId: c.sourceId || id, sectionId: sec.id }));
    await chrome.storage.local.set({ sources: data.sources, activeId: id, captures: data.captures });
    await chrome.storage.local.remove("source");
  }
  if (!data.sources.find((s) => s.id === data.activeId)) data.activeId = data.sources[0] ? data.sources[0].id : null;
  return data;
}

export function active(data) {
  return data.sources.find((s) => s.id === data.activeId) || null;
}

export async function saveSettings(patch) {
  const { settings } = await load();
  const next = { ...settings, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function saveSources(sources, activeId) {
  const patch = { sources };
  if (activeId !== undefined) patch.activeId = activeId;
  await chrome.storage.local.set(patch);
}

function mapSource(sources, id, fn) {
  return sources.map((s) => (s.id === id ? fn(s) : s));
}

// A new tab.
export async function addSource(fields = null) {
  const { sources } = await load();
  const src = { id: uid(), fields: fields || null, cited: false, sections: [newSection()] };
  await saveSources([...sources, src], src.id);
  return src;
}

export async function setActive(id) {
  await chrome.storage.local.set({ activeId: id });
}

export async function closeSource(id) {
  const { sources, activeId, captures } = await load();
  const i = sources.findIndex((s) => s.id === id);
  const rest = sources.filter((s) => s.id !== id);
  const nextActive = activeId === id ? (rest[Math.min(i, rest.length - 1)] || {}).id || null : activeId;
  await saveSources(rest, nextActive);
  await chrome.storage.local.set({ captures: captures.filter((c) => c.sourceId !== id) });
}

export async function setFields(id, fields) {
  const { sources } = await load();
  await saveSources(mapSource(sources, id, (s) => ({ ...s, fields })));
}

export async function markCited(id, cited) {
  const { sources } = await load();
  await saveSources(mapSource(sources, id, (s) => ({ ...s, cited })));
}

// Auto format: the heading last put in for each source, so it goes in once.
// Kept apart from the sources so it can't race with page changes.
export async function lastHeading(id) {
  const { lastHeadings = {} } = await chrome.storage.local.get("lastHeadings");
  return lastHeadings[id] || null;
}
export async function setLastHeading(id, text) {
  const { lastHeadings = {} } = await chrome.storage.local.get("lastHeadings");
  lastHeadings[id] = text || null;
  await chrome.storage.local.set({ lastHeadings });
}

// "New page": a new grey box under the others.
export async function addSection(sourceId) {
  const { sources } = await load();
  await saveSources(mapSource(sources, sourceId, (s) => ({ ...s, sections: [...s.sections, newSection()] })));
}

export async function setSectionPage(sourceId, sectionId, page) {
  const { sources } = await load();
  await saveSources(mapSource(sources, sourceId, (s) => ({
    ...s, sections: s.sections.map((x) => (x.id === sectionId ? { ...x, page } : x)),
  })));
}

export async function addCapture({ text, page, source, colour, uncertain, onlyBy, html, isHeading, heading }) {
  let data = await load();
  let target = active(data);
  // Text from the bridge (or the demo) may say which source it is from.
  if (source && source.kind) {
    if (target && !hasFields(target.fields)) {
      await setFields(target.id, strip(source));
    } else if (!target || !sameFields(target.fields, source)) {
      const existing = data.sources.find((s) => sameFields(s.fields, source));
      if (existing) await setActive(existing.id);
      else await addSource(strip(source));
    }
  } else if (!target) {
    await addSource(null);
  }
  data = await load();
  target = active(data);
  const section = target.sections[target.sections.length - 1];
  const hasPage = page != null && page !== "";
  if (hasPage && String(page) !== section.page) await setSectionPage(target.id, section.id, String(page));
  const capture = {
    id: uid(),
    text: String(text).trim(),
    page: hasPage ? String(page) : section.page,
    sourceId: target.id,
    sectionId: section.id,
    at: Date.now(),
  };
  if (colour) capture.colour = colour;
  if (uncertain && uncertain.length) capture.uncertain = uncertain;
  if (onlyBy) capture.onlyBy = onlyBy;
  if (html) capture.html = html;
  if (isHeading) capture.isHeading = isHeading;
  if (heading && heading.text) capture.heading = heading;
  data = await load();
  await chrome.storage.local.set({ captures: [capture, ...data.captures].slice(0, MAX_CAPTURES) });
  return capture;
}

export async function updateCapture(id, patch) {
  const { captures } = await load();
  await chrome.storage.local.set({ captures: captures.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
}

export async function clearAll() {
  await chrome.storage.local.set({ captures: [], sources: [], activeId: null, lastHeadings: {} });
}

export async function setBridgeCursor(n) {
  await chrome.storage.local.set({ bridgeCursor: n });
}

function hasFields(f) {
  return !!(f && f.kind && Object.keys(f).length > 1);
}

function sameFields(a, b) {
  if (!a || !b) return false;
  const x = strip(a), y = strip(b);
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].every((k) => String(x[k] ?? "") === String(y[k] ?? ""));
}

export function strip(fields) {
  if (!fields) return null;
  const { id, cited, pin, ...rest } = fields;
  return rest;
}

// A short name for the tab.
export function tabTitle(src) {
  const f = (src && src.fields) || {};
  if (f.kind === "case" && f.name) return f.name;
  if (f.kind === "book" && (f.title || f.authors)) return f.title || f.authors;
  if (f.kind === "other" && f.text) return f.text;
  return "Not named yet";
}
