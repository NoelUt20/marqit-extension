const { chromium } = require('playwright');
const fs = require('fs');
const norm = s => s.normalize('NFC').replace(/\s+\d\s*\)/g, ')').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
function lev(a, b) { const m = a.length, n = b.length; let p = Array(n + 1).fill(0).map((_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }
(async () => {
  const ext = require('path').resolve(__dirname, '../../extension');
  const ctx = await chromium.launchPersistentContext(require('os').tmpdir() + '/marqit-profile-' + Date.now(), {
    headless: true, channel: 'chromium', args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('pageerror', e.message));
  p.on('console', m => { if (m.type() === 'error') console.log('console', m.text()); });
  await p.goto(`chrome-extension://${id}/sidepanel.html`);
  const dir = (process.env.FRAMES || __dirname + '/frames') + '/';
  let cases = JSON.parse(fs.readFileSync(dir + 'manifest.json'));
  const filt = process.argv[2]; if (filt) cases = cases.filter(c => new RegExp(filt).test(c.id + ' ' + c.src));
  const res = [];
  for (const c of cases) {
    const frames = c.frames.map(f => fs.readFileSync(dir + f).toString('base64'));
    const t0 = Date.now();
    let out;
    try {
      out = await p.evaluate(async ({ frames }) => {
        const m = await import('./src/stroke.js');
        const blobs = frames.map(b => new Blob([Uint8Array.from(atob(b), ch => ch.charCodeAt(0))], { type: 'image/jpeg' }));
        const r = await m.readStroke(blobs, {});
        return { text: r.strokes.map(s => s.text).join(' '), n: r.strokes.length, skipped: r.skipped };
      }, { frames });
    } catch (e) { out = { text: '', n: 0, err: e.message.slice(0, 200) }; }
    const g = norm(c.gt), o = norm(out.text);
    const cer = Math.min(1, lev(g, o) / g.length);
    const gw = g.split(' '), ow = new Set(o.split(' '));
    const wacc = gw.filter(w => ow.has(w)).length / gw.length;
    res.push({ id: c.id, src: c.src, level: c.level, cer, wacc, n: out.n, ms: Date.now() - t0, gt: c.gt, out: out.text, err: out.err });
    console.log(c.id.padEnd(12), c.src.padEnd(5), 'cer', cer.toFixed(3), 'w', wacc.toFixed(2), 'strokes', out.n, out.err || '', '|', out.text.slice(0, 90));
  }
  const groups = {};
  for (const r of res) for (const k of [r.level, r.src, 'all']) { (groups[k] ||= []).push(r); }
  for (const [k, v] of Object.entries(groups)) {
    const avg = f => (v.reduce((s, r) => s + f(r), 0) / v.length);
    console.log(k.padEnd(7), 'n', v.length, 'CER', (avg(r => r.cer) * 100).toFixed(1) + '%', 'words', (avg(r => r.wacc) * 100).toFixed(1) + '%', 'exact', v.filter(r => r.cer === 0).length, 'ms', avg(r => r.ms).toFixed(0));
  }
  fs.writeFileSync(__dirname + '/stroke-out.json', JSON.stringify(res, null, 1));
  await ctx.close();
})();
