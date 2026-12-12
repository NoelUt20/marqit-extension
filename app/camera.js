// The live camera: shows what it sees, marks the highlighter colour it finds
// in yellow on top, and says when the picture is steady and sharp enough.
// When the page is captured, a few full-size frames are taken and the
// sharpest one is kept. Nothing leaves the phone.

import { colourOf, flatten, paperSat } from "../extension/src/photo.js";


const GRID = 240;          // width of the small copy the live check looks at
const TICK = 180;          // ms between live checks

export function startCamera({ video, overlay, onState }) {
  let stream = null;
  let track = null;
  let caps = {};
  let digital = 1;   // zoom done by cropping, where the camera can't zoom itself
  let timer = null;
  let prev = null;
  let prevTiny = null;
  let stopped = false;
  const small = document.createElement("canvas");
  const sctx = small.getContext("2d", { willReadFrequently: true });

  async function open() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw Object.assign(new Error("nocam"), { userMessage: "This browser can’t use the camera here." });
    }
    // Ask for the biggest picture the camera gives: more pixels per letter
    // is the single biggest help to accuracy.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 4032 }, height: { ideal: 3024 } },
    });
    track = stream.getVideoTracks()[0];
    try {
      caps = track.getCapabilities ? track.getCapabilities() : {};
      const adv = {};
      if (caps.focusMode && caps.focusMode.includes("continuous")) adv.focusMode = "continuous";
      if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
    } catch { /* not supported: fine */ }
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => (video.videoWidth ? r() : video.addEventListener("loadedmetadata", r, { once: true })));
    const w = video.videoWidth, h = video.videoHeight;
    small.width = GRID; small.height = Math.round((GRID * h) / w);
    timer = setInterval(tick, TICK);
    return { width: w, height: h, torch: !!caps.torch, zoom: caps.zoom || null };
  }

  // One live check: where is highlighter colour, is the picture moving, is
  // there enough light?
  function tick() {
    if (stopped || video.readyState < 2) return;
    const W = small.width, H = small.height;
    sctx.drawImage(video, 0, 0, W, H);
    const d = sctx.getImageData(0, 0, W, H).data;
    const grey = new Uint8Array(W * H);
    let sum = 0;
    for (let p = 0, i = 0; p < W * H; p++, i += 4) { grey[p] = Math.max(d[i], d[i + 1], d[i + 2]); sum += grey[p]; }
    const light = sum / (W * H);
    // Judge colour the same way the reader does: on a copy with the light
    // evened out, so warm or dim light doesn't look like highlighter.
    const even = flatten(sctx.getImageData(0, 0, W, H), W, H);
    const e = even.data;
    // Highlighter on a dim page is pale (often only 10% colour), so judge
    // colour on a softened copy: specks of colour around letters average
    // out, a stroke of highlighter stays. Shadows and the desk (much darker
    // than the page) never count.
    const minSat = Math.max(0.075, paperSat(even, W, H) * 1.8);
    const soft = new Uint8ClampedArray(W * H * 4);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        let t = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) t += e[o + (dy * W + dx) * 4 + c];
        soft[o + c] = t / 9;
      }
    }
    const mask = new Uint8Array(W * H);
    let marked = 0;
    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      if (grey[p] < light * 0.6) continue;
      if (colourOf(soft[i], soft[i + 1], soft[i + 2], minSat)) { mask[p] = 1; marked++; }
    }
    const bands = bandsOf(mask, W, H);
    // Movement, judged on a very small, blurred copy (about 30 px across),
    // so the normal shake of a hand holding a phone doesn't count; moving
    // to another page or line does.
    const B = 8, bw = Math.floor(W / B), bh = Math.floor(H / B);
    const tiny = new Float32Array(bw * bh);
    for (let y = 0; y < bh * B; y++) for (let x = 0; x < bw * B; x++) tiny[((y / B) | 0) * bw + ((x / B) | 0)] += grey[y * W + x] / (B * B);
    let motion = 0;
    if (prevTiny) {
      let diff = 0;
      for (let p = 0; p < tiny.length; p++) diff += Math.abs(tiny[p] - prevTiny[p]);
      motion = diff / tiny.length;
    }
    prevTiny = tiny;
    prev = grey;
    // Sharpness of the middle (the same measure the capture uses), on the small copy.
    let edge = 0;
    for (let y = H >> 2; y < (3 * H) >> 2; y += 2) for (let x = W >> 2; x < (3 * W) >> 2; x += 2) {
      const p = y * W + x; edge += Math.abs(grey[p] - grey[p + 1]) + Math.abs(grey[p] - grey[p + W]);
    }
    const sharp = edge / ((W * H) / 16);
    onState({
      bands, grid: { w: W, h: H }, sharp,
      highlights: marked / (W * H) > 0.004 && bands.length > 0,
      steady: motion < 7,
      dark: light < 70,
      motion,
    });
  }

  // Sharpness of the middle of a frame: how much the brightness changes from
  // pixel to pixel (a blurred letter has soft edges).
  function sharpness(ctx, w, h) {
    const S = Math.min(500, w >> 1, h >> 1);
    const d = ctx.getImageData((w - S) >> 1, (h - S) >> 1, S, S).data;
    let sum = 0, sq = 0, n = 0;
    for (let y = 1; y < S - 1; y += 2) {
      for (let x = 1; x < S - 1; x += 2) {
        const g = (q) => d[q * 4 + 1];
        const p = y * S + x;
        const lap = 4 * g(p) - g(p - 1) - g(p + 1) - g(p - S) - g(p + S);
        sum += lap; sq += lap * lap; n++;
      }
    }
    const m = sum / n;
    return sq / n - m * m;
  }

  // Take a few full-size frames a moment apart and keep the sharpest.
  async function capture(maxSide = 2600) {
    const fw = video.videoWidth, fh = video.videoHeight;
    // With zoom done by cropping, only the middle of the frame is read.
    const w = Math.round(fw / digital), h = Math.round(fh / digital);
    const sx = (fw - w) / 2, sy = (fh - h) / 2;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const cw = Math.round(w * scale), ch = Math.round(h * scale);
    let best = null, bestScore = -1;
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise((r) => setTimeout(r, 90));
      const c = document.createElement("canvas");
      c.width = cw; c.height = ch;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(video, sx, sy, w, h, 0, 0, cw, ch);
      const s = sharpness(ctx, cw, ch);
      if (s > bestScore) { best = { canvas: c, ctx, w: cw, h: ch }; bestScore = s; }
    }
    return best;
  }

  function pause(on) {
    if (on) { clearInterval(timer); timer = null; }
    else if (!timer && stream) timer = setInterval(tick, TICK);
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
  }

  // The flash. Safari only allows it on some iPhones and versions; then it
  // says so through the camera's capabilities.
  async function setTorch(on) {
    if (!track) return false;
    for (const c of [{ torch: !!on }, { advanced: [{ torch: !!on }] }]) {
      try {
        await track.applyConstraints(c);
        const st = track.getSettings ? track.getSettings() : {};
        if (st.torch === !!on || caps.torch) return true;
      } catch { /* try the other form */ }
    }
    return false;
  }

  function info() {
    const st = track && track.getSettings ? track.getSettings() : {};
    return { width: video.videoWidth, height: video.videoHeight, torch: !!caps.torch, zoom: caps.zoom ? `${caps.zoom.min}–${caps.zoom.max}` : "no", label: track ? track.label : "", focus: st.focusMode || "" };
  }

  // Zoom: the camera's own where it has one, otherwise by cropping (the
  // picture is still read at full size, so small print gets more pixels).
  async function setZoom(z) {
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const v = Math.min(caps.zoom.max, Math.max(caps.zoom.min, z));
      try { await track.applyConstraints({ advanced: [{ zoom: v }] }); return v; } catch { /* fall through */ }
    }
    digital = Math.min(3, Math.max(1, z));
    video.style.transform = digital > 1 ? `scale(${digital})` : "";
    overlay.style.transform = video.style.transform;
    return digital;
  }

  return { open, capture, pause, stop, setTorch, setZoom, info };
}

// Highlighted stretches in the small copy, as level bands: runs of colour
// in each row, joined with the runs just above and below them.
function bandsOf(mask, W, H) {
  const bands = [];
  let open = [];
  for (let y = 0; y < H; y++) {
    const runs = [];
    let x = 0;
    while (x < W) {
      if (!mask[y * W + x]) { x++; continue; }
      let e = x, gap = 0;
      for (let j = x + 1; j < W; j++) { if (mask[y * W + j]) { e = j; gap = 0; } else if (++gap > 3) break; }
      if (e - x >= 5) runs.push({ x0: x, x1: e });
      x = e + 1;
    }
    const next = [];
    for (const r of runs) {
      const b = open.find((o) => r.x0 <= o.x1 + 2 && r.x1 >= o.x0 - 2);
      if (b) { b.x0 = Math.min(b.x0, r.x0); b.x1 = Math.max(b.x1, r.x1); b.y1 = y; if (!next.includes(b)) next.push(b); }
      else { const nb = { x0: r.x0, x1: r.x1, y0: y, y1: y }; bands.push(nb); next.push(nb); }
    }
    open = next;
  }
  // Highlights on lines next to each other touch: split a tall band where
  // the colour thins out between two lines, so each line gets its own.
  const out = [];
  for (const b of bands) {
    if (b.y1 - b.y0 < 9) { out.push(b); continue; }
    const rows = [];
    for (let y = b.y0; y <= b.y1; y++) { let n = 0; for (let x = b.x0; x <= b.x1; x++) n += mask[y * W + x]; rows.push(n); }
    const top = Math.max(...rows);
    let start = 0;
    const cut = (s, e) => {
      if (e - s < 2) return;
      let x0 = W, x1 = -1;
      for (let y = b.y0 + s; y <= b.y0 + e; y++) for (let x = b.x0; x <= b.x1; x++) if (mask[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
      if (x1 > x0) out.push({ x0, x1, y0: b.y0 + s, y1: b.y0 + e });
    };
    for (let i = 2; i < rows.length - 2; i++) {
      const lowest = rows[i] <= rows[i - 1] && rows[i] <= rows[i + 1];
      if (lowest && rows[i] < top * 0.6 && i - start >= 4) { cut(start, i - 1); start = i + 1; }
    }
    cut(start, rows.length - 1);
  }
  // Still taller than two lines: cut it evenly by the height of a line.
  const hs = out.filter((b) => b.y1 - b.y0 >= 3 && b.y1 - b.y0 < 11).map((b) => b.y1 - b.y0 + 1).sort((a, b) => a - b);
  const pitch = hs.length ? hs[hs.length >> 1] + 1 : 8;
  const fin = [];
  for (const b of out) {
    const h = b.y1 - b.y0 + 1, n = Math.floor(h / pitch + 0.25);
    if (b.x1 - b.x0 < h * 1.5) continue;   // a block of colour (a tab, a sticker), not lines
    if (n < 2) { fin.push(b); continue; }
    for (let k = 0; k < n; k++) fin.push({ x0: b.x0, x1: b.x1, y0: Math.round(b.y0 + (k * h) / n), y1: Math.round(b.y0 + ((k + 1) * h) / n) - 1 });
  }
  return fin.filter((b) => b.y1 - b.y0 >= 1 && b.x1 - b.x0 >= 16 && b.y1 - b.y0 <= (b.x1 - b.x0));
}
