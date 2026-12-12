// Sends notes straight to the end of one Google Doc, from the phone.
//
// Sign-in is Google's own page (OAuth, "token" flow): marqit gets a key that
// lets it edit Google Docs for about an hour, kept only in this tab. Nothing
// goes through any server of ours. The key is only used to add text to the
// end of the document you chose.
//
// CLIENT_ID comes from Noel's own Google Cloud project (see README).

export const CLIENT_ID = "338011403465-piclhmfgepgm1g78601aq4gpqqup5otm.apps.googleusercontent.com";
const SCOPE = "https://www.googleapis.com/auth/documents";
const KEY = "marqit-gdoc";

export const ready = () => !!CLIENT_ID;

// Kept until it runs out (about an hour), also when the app is closed and
// opened again from the home screen.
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

// Back from Google's sign-in page: the key is in the address (#access_token=…).
export function takeTokenFromUrl() {
  if (!location.hash.includes("access_token=")) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  keep({ token: p.get("access_token"), until: Date.now() + (Number(p.get("expires_in")) || 3600) * 1000 });
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}

// Go to Google's sign-in page; it comes back to the app.
export function signIn(hint) {
  const redirect = location.origin + location.pathname;
  const q = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirect, response_type: "token", scope: SCOPE,
    include_granted_scopes: "true", prompt: hint ? "none" : "consent",
  });
  if (hint) q.set("login_hint", hint);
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

export async function docTitle(id) {
  const d = await api(`${id}?fields=title`);
  return d.title;
}

// paras: [{ text, style: "NORMAL_TEXT" | "HEADING_2" | "HEADING_3", bullet, bold: [[from, to]], italic: [[from, to]] }]
export async function append(id, paras) {
  if (!paras.length) return;
  const doc = await api(`${id}?fields=body(content(endIndex))`);
  const content = doc.body.content || [];
  const end = content.length ? content[content.length - 1].endIndex - 1 : 1;
  const text = "\n" + paras.map((p) => p.text).join("\n");
  const requests = [{ insertText: { location: { index: end }, text } }];
  let at = end + 1;
  for (const p of paras) {
    const range = { startIndex: at, endIndex: at + p.text.length + 1 };
    requests.push({ updateParagraphStyle: { range, paragraphStyle: { namedStyleType: p.style || "NORMAL_TEXT" }, fields: "namedStyleType" } });
    requests.push(p.bullet
      ? { createParagraphBullets: { range, bulletPreset: "BULLET_DISC_CIRCLE_SQUARE" } }
      : { deleteParagraphBullets: { range } });
    const plain = { startIndex: at, endIndex: at + p.text.length };
    if (p.text.length) requests.push({ updateTextStyle: { range: plain, textStyle: { bold: false, italic: false }, fields: "bold,italic,fontSize,foregroundColor" } });
    for (const [a, b] of p.bold || []) requests.push({ updateTextStyle: { range: { startIndex: at + a, endIndex: at + b }, textStyle: { bold: true }, fields: "bold" } });
    // the pages under a heading: small and grey, as in Noel's own notes
    if (p.small && p.text.length) requests.push({ updateTextStyle: { range: plain, textStyle: { fontSize: { magnitude: 9, unit: "PT" }, foregroundColor: { color: { rgbColor: { red: 0.53, green: 0.53, blue: 0.53 } } } }, fields: "fontSize,foregroundColor" } });
    for (const [a, b] of p.italic || []) requests.push({ updateTextStyle: { range: { startIndex: at + a, endIndex: at + b }, textStyle: { italic: true }, fields: "italic" } });
    at += p.text.length + 1;
  }
  await api(`${id}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });
}
