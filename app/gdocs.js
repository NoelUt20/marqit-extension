// Sends notes straight to the end of one Google Doc, from the phone.
//
// Sign-in is Google's own page (OAuth, "token" flow): marqit gets a key that
// lets it edit Google Docs for about an hour, kept only in this tab. Nothing
// goes through any server of ours. The key is only used to add text to the
// end of the document you chose.
//
// CLIENT_ID comes from Noel's own Google Cloud project (see README).

export const CLIENT_ID = "338011403465-piclhmfgepgm1g78601aq4gpqqup5otm.apps.googleusercontent.com";
// documents: add text to your doc. drive.file: put a picture you took in
// your Drive just long enough for Google Docs to copy it into the doc (the
// app can only see files it made itself).
const SCOPE = "https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/drive.file";
// cloud-vision: only asked for when "Read with Google" is switched on.
const VISION = "https://www.googleapis.com/auth/cloud-vision";
export const cloudOn = () => localStorage.getItem("marqit-cloud") === "1";
const KEY = "marqit-gdoc";

export const ready = () => !!CLIENT_ID;

// Kept until it runs out (about an hour), also when the app is closed and
// opened again from the home screen.
const TRY = "marqit-gsi-try", TRIED = "marqit-gsi-tried", GRANTED = "marqit-gsi-granted", WHO = "marqit-gsi-who", WHY = "marqit-gsi-why";
function store() { try { return JSON.parse(localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || "{}"); } catch { return {}; } }
function keep(v) { localStorage.setItem(KEY, JSON.stringify(v)); }

// The document's id from a link (…/document/d/<id>/edit) or a bare id.
export function docId(link) {
  const m = /\/document\/d\/([a-zA-Z0-9_-]{20,})/.exec(link || "") || /^([a-zA-Z0-9_-]{20,})$/.exec((link || "").trim());
  return m ? m[1] : null;
}

export function token() {
  const t = store();
  return t.token && t.until > Date.now() + 60000 ? t.token : null;
}

// The key, if it also allows reading photos (you can say no to that part).
export function visionToken() { return (store().scope || "").split(" ").includes(VISION) ? token() : null; }

// Back from Google's sign-in page: the key is in the address (#access_token=…).
// Returns "token", "consent" (a quiet sign-in needs you to tap Allow
// again) or false.
export function takeTokenFromUrl() {
  const tried = sessionStorage.getItem(TRY);
  sessionStorage.removeItem(TRY);
  if (location.hash.includes("access_token=")) {
    const p = new URLSearchParams(location.hash.slice(1));
    keep({ token: p.get("access_token"), until: Date.now() + (Number(p.get("expires_in")) || 3600) * 1000, scope: p.get("scope") || "" });
    localStorage.setItem(GRANTED, "1");
    localStorage.removeItem(WHY);
    // what has been allowed so far, so a later sign-in need not ask again
    if (cloudOn()) localStorage.setItem(ALLOWED, visionToken() ? "1" : "0");
    remember();
    history.replaceState(null, "", location.pathname + location.search);
    return "token";
  }
  if (location.hash.includes("error=")) {
    // Google's own word for why it had to ask ("login_required", …)
    if (tried === "quiet") localStorage.setItem(WHY, new URLSearchParams(location.hash.slice(1)).get("error") || "");
    history.replaceState(null, "", location.pathname + location.search);
    return tried === "quiet" ? "consent" : false;
  }
  return false;
}

// Which Google account it was. Without this, a phone with two accounts gets
// asked to choose one every time. Kept on this phone only.
async function remember() {
  try {
    const d = await drive("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)");
    if (d.user && d.user.emailAddress) localStorage.setItem(WHO, d.user.emailAddress);
  } catch { /* the sign-in works without it */ }
}
export const why = () => localStorage.getItem(WHY) || "";
export function minutesLeft() { return token() ? (store().until - Date.now()) / 60000 : 0; }

// Everything asked for now was allowed before on this phone: a new key can be
// fetched without asking.
const ALLOWED = "marqit-gsi-vision";
export function granted() { return (localStorage.getItem(GRANTED) === "1" || !!store().token) && (!cloudOn() || localStorage.getItem(ALLOWED) === "1" || !!visionToken()); }
// Also remembered by the clock: should the browser forget this tab's own notes
// on the way back from Google, the app must not go straight there again.
export function triedThisLaunch() { return !!sessionStorage.getItem(TRIED) || Math.abs(Date.now() - (+localStorage.getItem(TRIED) || 0)) < 120000; }

// Go to Google's sign-in page; it comes back to the app.
// quiet: no questions if you allowed it before (Google's key lasts an hour;
// this fetches a new one in a second or two, with no screen to tap through).
export function signIn({ quiet = false, consent = false, choose = false } = {}) {
  const redirect = location.origin + location.pathname;
  const q = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirect, response_type: "token", scope: cloudOn() ? `${SCOPE} ${VISION}` : SCOPE,
    include_granted_scopes: "true",   });
  // quiet: no screen at all. Otherwise Google asks only for what is new;
  // the full consent screen comes back only if a box was left unticked.
  if (quiet) q.set("prompt", "none"); else if (consent) q.set("prompt", "consent");
  const who = localStorage.getItem(WHO);
  if (who && !choose) q.set("login_hint", who);
  if (choose) q.set("prompt", "select_account");
  sessionStorage.setItem(TRY, quiet ? "quiet" : "consent");
  sessionStorage.setItem(TRIED, "1");
  localStorage.setItem(TRIED, String(Date.now()));
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}

async function api(path, opts = {}) {
  const t = token();
  if (!t) throw Object.assign(new Error("signin"), { signin: true });
  const res = await fetch(`https://docs.googleapis.com/v1/documents/${path}`, {
    ...opts, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
  });
  if (res.status === 401) { keep({}); throw Object.assign(new Error("signin"), { signin: true }); }
  if (!res.ok) throw Object.assign(new Error(`docs ${res.status}`), { status: res.status, detail: await res.text() });
  return res.json();
}

async function drive(url, opts = {}) {
  const t = token();
  if (!t) throw Object.assign(new Error("signin"), { signin: true });
  const res = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${t}`, ...(opts.headers || {}) } });
  if (res.status === 401) { keep({}); throw Object.assign(new Error("signin"), { signin: true }); }
  if (!res.ok) throw Object.assign(new Error(`drive ${res.status}`), { status: res.status, drive: true, detail: await res.text() });
  return res.status === 204 ? null : res.json();
}

// Google Docs only takes a picture from an address it can open itself. So
// the picture is put in your Drive, opened to "anyone with the link" for the
// few seconds it takes Docs to copy it, and then deleted from Drive again.
export async function uploadImage(blob, name = "marqit picture.jpg") {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ name, mimeType: blob.type || "image/jpeg" })], { type: "application/json" }));
  form.append("file", blob);
  const f = await drive("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", body: form });
  await drive(`https://www.googleapis.com/drive/v3/files/${f.id}/permissions`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "reader", type: "anyone" }),
  });
  return {
    uris: [`https://drive.google.com/uc?export=download&id=${f.id}`, `https://lh3.googleusercontent.com/d/${f.id}`],
    link: `https://drive.google.com/file/d/${f.id}/view`,
    revoke: () => drive(`https://www.googleapis.com/drive/v3/files/${f.id}/permissions/anyoneWithLink`, { method: "DELETE" }).catch(() => {}),
    remove: () => drive(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: "DELETE" }).catch(() => {}),
  };
}

export async function docTitle(id) {
  const d = await api(`${id}?fields=title`);
  return d.title;
}

// paras: [{ text, style: "NORMAL_TEXT" | "HEADING_2" | "HEADING_3", bullet, bold: [[from, to]], italic: [[from, to]], image: uri }]
const CM = 28.3465;   // points in a centimetre
const pt = (n) => ({ magnitude: Math.round(n * 100) / 100, unit: "PT" });
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return { color: { rgbColor: { red: (n >> 16) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 } } }; };
const HEAD = { 1: { size: 16, above: 18 }, 2: { size: 13, above: 12 }, 3: { size: 11, above: 12 } };

// The heading of the photos section at the bottom of the doc. Notes go in
// just above it, so the photos stay last.
export const PHOTOS = "Captures (marqit)";

async function photosAt(id) {
  const doc = await api(`${id}?fields=body(content(startIndex,endIndex,paragraph(elements(textRun(content)))))`);
  const content = doc.body.content || [];
  let at = null;
  for (const el of content) {
    if (!el.paragraph) continue;
    const t = (el.paragraph.elements || []).map((e) => (e.textRun && e.textRun.content) || "").join("").trim();
    if (t === PHOTOS) at = el.startIndex;
  }
  return { at, end: content.length ? content[content.length - 1].endIndex - 1 : 1 };
}

// Notes: at the end of the doc, or just above the photos section.
export async function appendNotes(id, paras) {
  if (!paras.length) return;
  const { at, end } = await photosAt(id);
  return at == null ? append(id, paras, { end }) : append(id, paras, { before: at });
}

// Photos to check against: at the very end, under their own heading.
export async function appendPhotos(id, paras) {
  if (!paras.length) return;
  const { at, end } = await photosAt(id);
  if (at == null) paras = [{ text: PHOTOS, style: "HEADING_1" }, { text: "The photos marqit read, to check the notes against. New notes go in above this heading.", small: true }, ...paras];
  return append(id, paras, { end });
}

export async function append(id, paras, where = {}) {
  if (!paras.length) return;
  let end = where.end;
  if (where.before == null && end == null) {
    const doc = await api(`${id}?fields=body(content(endIndex))`);
    const content = doc.body.content || [];
    end = content.length ? content[content.length - 1].endIndex - 1 : 1;
  }
  // before a heading: the new paragraphs go in front of it, each with its own end
  const mid = where.before != null;
  const text = mid ? paras.map((p) => p.text).join("\n") + "\n" : "\n" + paras.map((p) => p.text).join("\n");
  const requests = [{ insertText: { location: { index: mid ? where.before : end }, text } }], images = [];
  let at = mid ? where.before : end + 1;
  for (const p of paras) {
    const range = { startIndex: at, endIndex: at + p.text.length + 1 };
    const plain = { startIndex: at, endIndex: at + p.text.length };
    const level = /^HEADING_(\d)$/.exec(p.style || "");
    const h = level ? HEAD[level[1]] || HEAD[3] : null;
    requests.push({ updateParagraphStyle: { range, paragraphStyle: { namedStyleType: p.style || "NORMAL_TEXT" }, fields: "namedStyleType" } });
    requests.push(p.bullet
      ? { createParagraphBullets: { range, bulletPreset: "BULLET_DISC_CIRCLE_SQUARE" } }
      : { deleteParagraphBullets: { range } });
    // Noel's layout: Arial 10 pt at 1.5 lines; headings bold black, 16/13/11 pt,
    // kept with what follows; the page line grey 8 pt; bullets indented 0.75 cm
    // with a navy marker.
    const para = h
      ? { lineSpacing: 115, spaceAbove: pt(h.above), spaceBelow: pt(4), keepWithNext: true, indentStart: pt(0), indentFirstLine: pt(0) }
      : p.small
        ? { lineSpacing: 115, spaceAbove: pt(0), spaceBelow: pt(2), keepWithNext: true, indentStart: pt(0), indentFirstLine: pt(0) }
        : p.bullet
          ? { lineSpacing: 150, spaceAbove: pt(0), spaceBelow: pt(0), indentStart: pt(CM * 0.75), indentFirstLine: pt(CM * 0.2) }
          : { lineSpacing: 150, spaceAbove: pt(3), spaceBelow: pt(0), indentStart: pt(0), indentFirstLine: pt(0) };
    requests.push({ updateParagraphStyle: { range, paragraphStyle: para, fields: Object.keys(para).join(",") } });
    const text = {
      weightedFontFamily: { fontFamily: "Arial" },
      fontSize: pt(h ? h.size : p.small ? 8 : 10),
      foregroundColor: rgb(p.small ? "#707070" : "#000000"),
      bold: !!h, italic: false,
    };
    // the whole paragraph, its end included: a list marker takes its look from there
    // (not the doc's very last newline, which Docs keeps to itself)
    const last = !mid && p === paras[paras.length - 1];
    const tr = last ? plain : range;
    if (tr.endIndex > tr.startIndex) requests.push({ updateTextStyle: { range: tr, textStyle: text, fields: "weightedFontFamily,fontSize,foregroundColor,bold,italic" } });
    if (p.bullet && !last) requests.push({ updateTextStyle: { range: { startIndex: at + p.text.length, endIndex: at + p.text.length + 1 }, textStyle: { foregroundColor: rgb("#101E52") }, fields: "foregroundColor" } });
    for (const [a, b] of p.bold || []) requests.push({ updateTextStyle: { range: { startIndex: at + a, endIndex: at + b }, textStyle: { bold: true }, fields: "bold" } });
    for (const [a, b] of p.italic || []) requests.push({ updateTextStyle: { range: { startIndex: at + a, endIndex: at + b }, textStyle: { italic: true }, fields: "italic" } });
    if (p.image) images.push({ at, uri: p.image });
    at += p.text.length + 1;
  }
  // pictures last, from the end backwards, so the places of the text above stay right
  for (const im of images.reverse()) {
    requests.push({ insertInlineImage: { location: { index: im.at }, uri: im.uri, objectSize: { width: { magnitude: 440, unit: "PT" } } } });
  }
  await api(`${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });
}
