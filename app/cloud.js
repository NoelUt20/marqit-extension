// Reading the words with Google Cloud Vision instead of on the phone (a test,
// off unless switched on in the menu).
//
// Google only reads the words and says where each letter is. Which of them are
// highlighted is still decided on the phone, by colour, in paddle.js.
//
// The photo goes to Google's EU address, straight from the phone, with the
// same sign-in as Google Docs (gdocs.js), so there is no secret key here.

// The Google Cloud project the sign-in belongs to (its id is not a secret).
const PROJECT = "jur-litteratur";
const URL_EU = `https://eu-vision.googleapis.com/v1/projects/${PROJECT}/locations/eu/images:annotate`;
const LONG_SIDE = 3072; // small print stays sharp, and the photo stays well under Google's size limit

const BREAK_SPACE = new Set(["SPACE", "SURE_SPACE", "EOL_SURE_SPACE", "LINE_BREAK"]);
const BREAK_LINE = new Set(["EOL_SURE_SPACE", "LINE_BREAK", "HYPHEN"]);

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return btoa(s);
}

// What went wrong, in words for the person holding the phone.
export function explain(status, body = "") {
  if (status === 401) return "signed out of Google";
  if (/BILLING_DISABLED|requires billing/i.test(body)) return "billing is not on in the Google project";
  if (/SERVICE_DISABLED|has not been used|is disabled/i.test(body)) return "Cloud Vision API is not on in the Google project";
  if (/ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(body)) return "Google reading was not allowed at sign-in";
  if (status === 429) return "Google is busy";
  return status ? `Google error ${status}` : "no connection";
}

// Reads the canvas; gives the words in the coordinates of a w × h copy of it:
// [{ chars: [{ ch, x, conf }], x0, x1, y, h, space, hyphen, eol }]
// onSent is called as soon as the photo is on its way.
export async function readWithGoogle(canvas, w0, h0, w, h, token, onSent = () => {}) {
  const s = Math.min(1, LONG_SIDE / Math.max(w0, h0)), W = Math.round(w0 * s), H = Math.round(h0 * s);
  const cv = new OffscreenCanvas(W, H), cx = cv.getContext("2d");
  cx.imageSmoothingQuality = "high";
  cx.drawImage(canvas, 0, 0, w0, h0, 0, 0, W, H);
  // drawn anew, so nothing from the photo file (place, time) goes along
  const content = await toBase64(await cv.convertToBlob({ type: "image/jpeg", quality: 0.9 }));
  let res;
  try {
    const asked = fetch(URL_EU, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ image: { content }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }], imageContext: { languageHints: ["sv", "en"] } }] }),
      signal: AbortSignal.timeout(30000),
    });
    onSent();
    res = await asked;
  } catch (e) { throw Object.assign(new Error("google"), { why: e.name === "TimeoutError" ? "Google took too long" : explain(0) }); }
  if (!res.ok) throw Object.assign(new Error("google"), { why: explain(res.status, await res.text()) });
  const r = ((await res.json()).responses || [])[0] || {};
  if (r.error) throw Object.assign(new Error("google"), { why: r.error.message || explain(0) });
  return wordsFrom(r.fullTextAnnotation, w / W, h / H);
}

const LATIN = /\p{Script=Latin}/gu;
const FOREIGN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

export function wordsFrom(full, kx = 1, ky = 1) {
  const out = [];
  // a corner at 0 is left out of Google's answer
  const span = (box, k) => { const v = ((box && box.vertices) || []).map((p) => p[k] || 0); return [Math.min(...v), Math.max(...v)]; };
  for (const pg of (full && full.pages) || []) for (const b of pg.blocks || []) for (const p of b.paragraphs || []) {
    // A table top or a cloth beside the page gets "read" too: Chinese
    // characters, a lone O. A paragraph with hardly a letter is not print,
    // unless it is a page number.
    const words = (p.words || []).filter((wd) => wd.boundingBox && (wd.symbols || []).length && !wd.symbols.some((c) => FOREIGN.test(c.text)));
    const text = words.map((wd) => wd.symbols.map((c) => c.text).join("")).join(" ");
    if ((text.match(LATIN) || []).length < 3 && !/^\d{1,4}$/.test(text) && !/§/.test(text)) continue;
    let glue = false;
    for (const wd of words) {
      const [x0, x1] = span(wd.boundingBox, "x"), [y0, y1] = span(wd.boundingBox, "y"), n = wd.symbols.length;
      const syms = wd.symbols.map((c, i) => {
        const [a, z] = c.boundingBox ? span(c.boundingBox, "x") : [x0 + (x1 - x0) * i / n, x0 + (x1 - x0) * (i + 1) / n];
        const [t, u] = c.boundingBox ? span(c.boundingBox, "y") : [y0, y1];
        return { ch: c.text, a, z, t, u, conf: c.confidence ?? wd.confidence ?? 1, br: (c.property && c.property.detectedBreak && c.property.detectedBreak.type) || null };
      });
      // A word split over two lines can come as one word: part it where the
      // line breaks (a break inside it, or the next letter far back to the left).
      const parts = [[]];
      syms.forEach((c, i) => {
        const prev = syms[i - 1];
        if (prev && (BREAK_LINE.has(prev.br) || (c.a < prev.a - 2 * (prev.u - prev.t) && c.t > prev.t))) {
          if (!prev.br) prev.br = "HYPHEN";
          parts.push([]);
        }
        parts[parts.length - 1].push(c);
      });
      for (const part of parts) {
        const br = part[part.length - 1].br, t = Math.min(...part.map((c) => c.t)), u = Math.max(...part.map((c) => c.u));
        const word = {
          chars: part.map((c) => ({ ch: c.ch, x: (c.a + c.z) / 2 * kx, conf: c.conf })),
          x0: Math.min(...part.map((c) => c.a)) * kx, x1: Math.max(...part.map((c) => c.z)) * kx, y: (t + u) / 2 * ky, h: (u - t) * ky,
          space: BREAK_SPACE.has(br), hyphen: br === "HYPHEN", eol: BREAK_LINE.has(br),
        };
        // Google counts a full stop as a word of its own: with no space before
        // it, it belongs to the word it follows
        const prev = glue && out[out.length - 1];
        if (prev) Object.assign(prev, { chars: [...prev.chars, ...word.chars], x1: Math.max(prev.x1, word.x1), space: word.space, hyphen: word.hyphen, eol: word.eol });
        else out.push(word);
        glue = !br || br === "UNKNOWN";
      }
    }
  }
  return out;
}

const mid = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);

// Puts Google's words on the lines the phone found (st.words), and adds a line
// where Google read print that the phone saw no line in.
export function placeWords(words, strips) {
  const ratios = [], left = [];
  let run = [];
  const flush = () => { if (run.length) left.push(run); run = []; };
  for (const wd of words) {
    const cx = (wd.x0 + wd.x1) / 2;
    let best = null, bd = 0.7;
    for (const st of strips) {
      if (cx < st.x0 - st.half || cx > st.x1 + st.half) continue;
      const d = Math.abs(wd.y - st.f(cx)) / st.half;
      if (d < bd) { bd = d; best = st; }
    }
    if (best) {
      flush();
      (best.words = best.words || []).push(wd);
      if (wd.chars.length > 2) ratios.push(best.half / wd.h);
    } else { run.push(wd); if (wd.eol) flush(); }
  }
  flush();
  const ratio = ratios.length ? mid(ratios) : 0.8;
  for (const ws of left) {
    if (ws.reduce((n, x) => n + x.chars.length, 0) < 3) continue;
    const a = ws[0], z = ws[ws.length - 1], ca = (a.x0 + a.x1) / 2, cz = (z.x0 + z.x1) / 2;
    const k = cz - ca > 1 ? (z.y - a.y) / (cz - ca) : 0, half = mid(ws.map((x) => x.h)) * ratio;
    // upside-down or sideways print is not a line of this page
    if (Math.abs(k) > 0.35 || cz < ca) continue;
    const x0 = Math.min(...ws.map((x) => x.x0)), x1 = Math.max(...ws.map((x) => x.x1));
    const f = (x) => a.y + k * (x - ca);
    strips.push({ f, half, x0: Math.max(0, Math.round(x0)), x1: Math.round(x1), y: f((x0 + x1) / 2), h: 2 * half, words: ws });
  }
  return strips;
}

// One line's letters, as the phone's own reader gives them: { ch, x, conf },
// x counted from the start of the line.
export function lineLetters(st) {
  const ws = [...st.words].sort((a, b) => a.x0 - b.x0), Ws = st.x1 - st.x0, seq = [];
  const put = (ch, x, conf) => seq.push({ ch, x: Math.min(Ws, Math.max(0, x - st.x0)), conf });
  ws.forEach((wd, i) => {
    for (const c of wd.chars) put(c.ch, c.x, c.conf);
    const nx = ws[i + 1];
    // Google leaves out the hyphen of a word split over two lines
    if (!nx && wd.hyphen && !/[-‐\u00ad]$/.test(wd.chars[wd.chars.length - 1].ch)) put("-", wd.x1, 1);
    else if (nx && (wd.space || wd.eol)) put(" ", (wd.x1 + nx.x0) / 2, 1);
  });
  return seq;
}
