// The live layer over the camera: thin yellow strokes drawn in under each
// highlighted line the camera sees (like a pen tracing it), viewfinder
// corners (the marqit "Sökaren" mark) around the highlighted part of the
// page that turn yellow when it is ready, and nothing else. No tint.

const YELLOW = "#f2c230";

export function startOverlay(canvas, video) {
  const ctx = canvas.getContext("2d");
  let bands = [];       // [{ x0, x1, y0, y1, p }] in screen pixels, p = how far drawn in
  let grid = null, ready = false, frame = null;
  let box = null;       // corners, eased towards the target

  function resize() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(r.width * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
    return { w: r.width, h: r.height, dpr };
  }

  // grid (small copy) -> screen, for a video shown with object-fit: cover
  function map(size) {
    const fw = video.videoWidth || 1, fh = video.videoHeight || 1;
    const s = Math.max(size.w / fw, size.h / fh);
    const ox = (size.w - fw * s) / 2, oy = (size.h - fh * s) / 2;
    const k = fw / grid.w;
    return (x, y) => [ox + x * k * s, oy + y * k * s];
  }

  function update(state) {
    grid = state.grid;
    ready = state.ready;
    if (!grid) return;
    const size = resize(), m = map(size);
    const next = (state.bands || []).map((b) => {
      const [x0, y0] = m(b.x0, b.y0), [x1, y1] = m(b.x1 + 1, b.y1 + 1);
      return { x0, x1, y0, y1 };
    }).filter((b) => b.x1 - b.x0 > 14);
    // keep how far each stroke was drawn, when it is the same stroke as before
    for (const b of next) {
      const old = bands.find((o) => Math.abs(o.y1 - b.y1) < 14 && b.x0 < o.x1 && b.x1 > o.x0);
      b.p = old ? old.p : 0;
    }
    bands = next;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function clear() { bands = []; box = null; ctx.clearRect(0, 0, canvas.width, canvas.height); }

  function draw() {
    frame = null;
    const size = resize();
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    let more = false;
    // strokes under the highlighted lines, drawn in from the left
    ctx.lineCap = "round";
    ctx.strokeStyle = YELLOW;
    ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = 4;
    for (const b of bands) {
      if (b.p < 1) { b.p = Math.min(1, b.p + 0.08); more = true; }
      const e = 1 - Math.pow(1 - b.p, 3);
      const y = b.y1 + 3;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(b.x0, y); ctx.lineTo(b.x0 + (b.x1 - b.x0) * e, y); ctx.stroke();
    }
    ctx.shadowBlur = 0;
    // corners around all of it
    if (bands.length) {
      const pad = 14;
      const t = {
        x0: Math.min(...bands.map((b) => b.x0)) - pad, x1: Math.max(...bands.map((b) => b.x1)) + pad,
        y0: Math.min(...bands.map((b) => b.y0)) - pad, y1: Math.max(...bands.map((b) => b.y1)) + pad,
      };
      // keep the corners on screen, clear of the top and bottom bars
      t.x0 = Math.max(10, t.x0); t.x1 = Math.min(size.w - 10, t.x1);
      t.y0 = Math.max(110, t.y0); t.y1 = Math.min(size.h - 130, t.y1);
      if (!box) box = { ...t };
      for (const k of ["x0", "x1", "y0", "y1"]) { const d = t[k] - box[k]; box[k] += d * 0.25; if (Math.abs(d) > 0.5) more = true; }
      const L = Math.min(28, (box.x1 - box.x0) / 4, (box.y1 - box.y0) / 3);
      ctx.strokeStyle = ready ? YELLOW : "rgba(255,255,255,.9)";
      ctx.lineWidth = ready ? 3 : 2;
      ctx.lineCap = "square";
      for (const [x, y, dx, dy] of [[box.x0, box.y0, 1, 1], [box.x1, box.y0, -1, 1], [box.x0, box.y1, 1, -1], [box.x1, box.y1, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(x + dx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * L); ctx.stroke();
      }
    } else box = null;
    if (more) frame = requestAnimationFrame(draw);
  }

  return { update, clear };
}
