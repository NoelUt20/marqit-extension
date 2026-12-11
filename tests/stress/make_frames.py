"""Builds pen-like test frames from real highlighted text.

Sources:
  real  - Noel's Supreme Court judgment, pages 5 and 6 (highlighted in Word), at 600 dpi.
  book  - book-style pages set from the same judgment's text (pages 7-9), highlighted
          with hand-drawn marker strokes in several colours.
For every highlighted line (one pen stroke) it simulates what a camera behind the
nib would see while the pen moves along the line: small overlapping close-ups,
tilted (keystone), rotated, blurred, noisy, JPEG-compressed, sometimes with the
nib's shadow in the corner. Three difficulty levels.
"""
import cv2, numpy as np, json, re, random, os, html, sys
from PIL import Image, ImageDraw, ImageFont

random.seed(7); np.random.seed(7)
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/st/frames"
os.makedirs(OUT, exist_ok=True)
DPI = 600
MM = DPI / 25.4

LEVELS = {
    "easy":   dict(k=(0.92, 0.98), rot=1.0, blur=(0.6, 0.9), motion=(0, 1), overlap=(0.55, 0.65), noise=2, q=(85, 92), drift=0.10, nib=0.0, light=0.10),
    "medium": dict(k=(0.82, 0.90), rot=3.0, blur=(1.0, 1.4), motion=(1, 3), overlap=(0.45, 0.55), noise=4, q=(70, 80), drift=0.20, nib=0.3, light=0.25),
    "hard":   dict(k=(0.72, 0.82), rot=6.0, blur=(1.4, 2.0), motion=(3, 6), overlap=(0.32, 0.42), noise=7, q=(55, 68), drift=0.30, nib=0.7, light=0.40),
}
FW, FH = 20 * MM, 10 * MM          # what the camera sees: 20 x 10 mm of paper
OW, OH = 400, 200                   # camera frame size in pixels (~500 dpi)


def is_hl(rgb):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    h, s, v = hsv[..., 0].astype(int), hsv[..., 1].astype(int), hsv[..., 2].astype(int)
    return (s > 30) & (v > 150)


def real_strokes():
    pages = re.split(r"<page ", open("/tmp/st/bbox.html", encoding="utf-8").read())[1:]
    out = []
    for pi, (pg, img) in enumerate(zip(pages, ["/tmp/st/hi-05.png", "/tmp/st/hi-06.png"])):
        im = np.array(Image.open(img).convert("RGB"))
        s = DPI / 72
        words = []
        for m in re.finditer(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<', pg):
            x0, y0, x1, y1 = [float(v) * s for v in m.groups()[:4]]
            t = html.unescape(m.group(5))
            box = im[int(y0):int(y1), int(x0):int(x1)]
            if box.size == 0:
                continue
            light = box.max(axis=2) > 140
            frac = (is_hl(box) & light).sum() / max(1, light.sum())
            words.append(dict(t=t, x0=x0, y0=y0, x1=x1, y1=y1, hl=frac > 0.4))
        # strokes = runs of highlighted words on one line
        cur = None
        for w in words:
            same_line = cur and abs(w["y0"] - cur["y0"]) < 10
            if w["hl"] and same_line and cur["open"]:
                cur["words"].append(w); cur["x1"] = w["x1"]
            elif w["hl"]:
                cur = dict(words=[w], x0=w["x0"], x1=w["x1"], y0=w["y0"], y1=w["y1"], open=True, img=img, src="real")
                out.append(cur)
            elif cur:
                cur["open"] = False
        for c in out:
            c["gt"] = " ".join(w["t"] for w in c["words"])
    # tiny superscripts (footnote numbers) are dropped from the expected text
    return [dict(src=c["src"], img=c["img"], x0=c["x0"] - 10, x1=c["x1"] + 10, yc=(c["y0"] + c["y1"]) / 2,
                 lh=c["y1"] - c["y0"], gt=c["gt"]) for c in out if len(c["gt"]) > 3]


def wobble(n, amp):
    v = np.cumsum(np.random.randn(n)) * amp / 6
    return v - v.mean()


def book_pages():
    words = open("/tmp/st/body.txt", encoding="utf-8").read().split()
    words = [w for w in words if not re.match(r"^(Sida|HÖGSTA|DOMSTOLEN|DOM|B|3687-22|Dok\.Id|\d+|\(12\))$", w)]
    font = ImageFont.truetype("/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf", int(11 * DPI / 72))
    W, H = int(148 * MM), int(210 * MM)   # an A5 book page
    strokes = []
    colours = [(255, 232, 60), (255, 232, 60), (120, 240, 120), (255, 140, 190), (255, 175, 70)]
    wi = 0
    for p in range(2):
        img = Image.new("RGB", (W, H), (250, 247, 238))
        d = ImageDraw.Draw(img)
        lh = int(11 * DPI / 72 * 1.45)
        y = int(20 * MM)
        lines = []
        while y < H - 25 * MM and wi < len(words):
            x = int(18 * MM); line = []
            while wi < len(words):
                w = words[wi]; tw = d.textlength(w, font=font)
                if x + tw > W - 18 * MM:
                    break
                line.append((w, x, x + tw)); x += tw + d.textlength(" ", font=font); wi += 1
            lines.append((y, line)); y += lh
        over = Image.new("RGBA", (W, H), (0, 0, 0, 0)); od = ImageDraw.Draw(over)
        size = 11 * DPI / 72
        for (y, line) in lines:
            if len(line) < 4 or random.random() > 0.35:
                continue
            a = random.randint(0, len(line) - 3); b = random.randint(a + 2, len(line) - 1)
            x0, x1 = line[a][1] - 8, line[b][2] + 8
            col = random.choice(colours); alpha = random.randint(95, 140)
            n = 40; xs = np.linspace(x0, x1, n)
            top = y + size * 0.12 + wobble(n, size * 0.12); bot = y + size * 1.12 + wobble(n, size * 0.12)
            slope = random.uniform(-0.01, 0.01) * (xs - x0)
            poly = list(zip(xs, top + slope)) + list(zip(xs[::-1], (bot + slope)[::-1]))
            od.polygon(poly, fill=col + (alpha,))
            strokes.append(dict(src="book", x0=x0 - 10, x1=x1 + 10, yc=y + size * 0.62, lh=size * 1.05,
                                gt=" ".join(w for w, _, _ in line[a:b + 1]), page=p))
        # marker under the ink: draw highlight, then text again on top
        base = Image.alpha_composite(img.convert("RGBA"), over).convert("RGB")
        d2 = ImageDraw.Draw(base)
        for (y, line) in lines:
            for w, x, _ in line:
                d2.text((x, y), w, font=font, fill=(22, 22, 22))
        path = f"/tmp/st/book-{p}.png"; base.save(path)
        for s in strokes:
            if s.get("page") == p:
                s["img"] = path
    return strokes


def frames_for(stroke, lvl, rng):
    L = LEVELS[lvl]
    page = cv2.cvtColor(np.array(Image.open(stroke["img"]).convert("RGB")), cv2.COLOR_RGB2BGR)
    ov = rng.uniform(*L["overlap"])
    step = FW * (1 - ov)
    cx = stroke["x0"] + FW * 0.35
    end = stroke["x1"] - FW * 0.35
    frames = []
    nib_side = rng.random() < L["nib"]
    while True:
        k = rng.uniform(*L["k"]); th = np.radians(rng.uniform(-L["rot"], L["rot"]))
        cy = stroke["yc"] + rng.uniform(-L["drift"], L["drift"]) * stroke["lh"]
        # camera footprint on paper: near (bottom) edge FW wide, far (top) edge FW/k wide
        hw_b, hw_t, hh = FW / 2, FW / 2 / k, FH / 2
        quad = np.array([[-hw_t, -hh], [hw_t, -hh], [hw_b, hh], [-hw_b, hh]])
        R = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
        src = (quad @ R.T + [cx, cy]).astype(np.float32)
        dst = np.array([[0, 0], [OW, 0], [OW, OH], [0, OH]], np.float32)
        M = cv2.getPerspectiveTransform(src, dst)
        f = cv2.warpPerspective(page, M, (OW, OH), flags=cv2.INTER_AREA, borderValue=(240, 236, 228))
        f = f.astype(np.float32)
        # uneven light (the pen's LED is close to the paper)
        yy, xx = np.mgrid[0:OH, 0:OW]
        g = 1 - L["light"] * (((xx - OW * rng.uniform(0.3, 0.7)) / OW) ** 2 + ((yy - OH * 0.2) / OH) ** 2)
        f *= g[..., None]
        if nib_side:  # nib shadow in a corner
            cv2.ellipse(f, (int(OW * 0.08), OH), (int(OW * 0.16), int(OH * 0.45)), 0, 180, 360, (35, 35, 35), -1)
        f = cv2.GaussianBlur(f, (0, 0), rng.uniform(*L["blur"]))
        mlen = int(rng.uniform(*L["motion"]))
        if mlen > 1:
            kern = np.zeros((1, mlen), np.float32); kern[0, :] = 1 / mlen
            f = cv2.filter2D(f, -1, kern)
        f += np.random.randn(*f.shape) * L["noise"]
        f = np.clip(f, 0, 255).astype(np.uint8)
        ok, buf = cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, int(rng.uniform(*L["q"]))])
        frames.append(buf.tobytes())
        if cx >= end:
            break
        cx += step * rng.uniform(0.9, 1.1)
    return frames


strokes = real_strokes() + book_pages()
rng = random.Random(11)
manifest = []
for i, s in enumerate(strokes):
    for lvl in LEVELS:
        fr = frames_for(s, lvl, rng)
        names = []
        for j, b in enumerate(fr):
            n = f"{i:02d}-{lvl}-{j}.jpg"; open(os.path.join(OUT, n), "wb").write(b); names.append(n)
        manifest.append(dict(id=f"{i:02d}-{lvl}", src=s["src"], level=lvl, gt=s["gt"], frames=names))
json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), ensure_ascii=False, indent=1)
print(len(strokes), "strokes,", len(manifest), "test cases,", sum(len(m["frames"]) for m in manifest), "frames")
for s in strokes[:12]:
    print(" ", s["src"], "|", s["gt"])
