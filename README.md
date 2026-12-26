# MarqIt for Chrome

The MarqIt pen reads what you highlight on paper. This Chrome extension receives that text in a side panel, adds the citation, and puts it into your Google Doc (or, experimentally, a Word document in the browser).

![MarqIt side panel](docs/panel.png)

## Install

1. Download **marqit-extension-x.y.z.zip** from the latest [release](../../releases/latest) and unzip it.
   (No release yet? Click **Code → Download ZIP** on this page instead and unzip it. The extension is the `extension` folder inside.)
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (the one with `manifest.json` in it).
5. Pin MarqIt from the puzzle-piece menu, then click its icon to open the side panel.

Works in Chrome 116 or newer, and in other Chromium browsers with side panels (Edge, Brave, Arc).

## Use it

The panel has three tabs: **Capture**, **Sources** and **Settings**. The first time, a short introduction explains the three steps.

1. **Source.** On Capture, click **Add** (or **Change**) next to Source and fill in what you're reading: a book, a case or anything else. Pick the citation style and type the page you're on.
2. **Capture.** Highlight with the pen, or click **Add photo or PDF** (or drop one on the panel). Passages show under their page, newest first, with a highlighter mark in the colour you used. Click the newest one to fix a word.
3. **Insert.** Open a Google Doc and click where your notes should go. Choose **Bullet points** or **Running text**, and **Auto format** or **No auto format**, at the bottom of Capture. The line under them says which document marqit is writing into.

**Auto format** gives the notes structure without changing a word. Headings come from the page itself: a short bold or bigger line (or a short italic line on its own) is a heading. A highlighted heading goes in as a heading; a passage under a heading gets that heading above it, once. Numbered points, `1) … 2) …` or `a) … b) …`, go in as a list, and long passages go in as paragraphs. **No auto format** puts every passage in exactly as highlighted.

**Sources** lists everything you're reading, with how many passages and which pages. Click one to switch to it. The search box finds sources and passages. **New source** adds one.

**Pause** at the bottom stops inserting. Passages then wait in the panel, and **Insert** puts the newest one in. **Undo last** takes the last insert back out. **Insert again** under any passage puts it in once more.

Passages go in continuously, even when another tab is in front (the PDF you're reading, say): marqit writes into the Google Doc you were last in. With no doc open, passages wait and go in by themselves as soon as you open one (as long as the panel stays open).

The full citation goes into the doc once, above the first passage from that source. Every passage after it just gets the page, like `(p. 157)`.

The sun/moon button at the top switches between light and dark mode.

Prefer to insert by hand? Click **Pause**, or turn off **Insert into the document automatically** under Settings.

## marqit for the phone (app/)

A web app for the iPhone (or any phone) that reads highlighted passages straight from a book page, no pen needed. It uses the same reading code as the extension (`extension/src`), and runs entirely on the phone.

**Open it:** https://noelut20.github.io/marqit-extension/app/ in Safari, then Share → **Add to Home Screen** so it opens full screen like an app. The first start downloads the Swedish and English reader (about 8 MB) once; after that it works offline.

**Use it:**
1. Tap the book name at the bottom right (**Add book**) and fill in the book, for the citation.
2. Hold the phone flat over the page so it fills the screen. Highlights the camera sees are tinted in their colour. When it says *Highlights found*, tap the shutter, then turn the page and scan the next one. Pages are read in the background; the line above the shutter says how many are done.
3. Tap that line to see the session as notes: the book's own headings, short highlights gathered as *Key terms*, longer passages as paragraphs or bullets, each with *(p. N)*. Tap any text to fix a word (words the reader was unsure of are underlined with dots). **Copy notes** copies it all with the citation, formatted, ready to paste into Google Docs or Word. **Share** sends it to any app.
4. **Notes** keeps everything, by book and page, with search.

**Auto** (top right, on by default) captures by itself when the page is steady and shows highlights; turn the page and it catches the next one. **Light** turns on the torch where the phone allows it. Pinch to zoom on small print. Words the reader was unsure of are underlined with dots: tap one to see it as photographed, enlarged, and pick or type the right word.

**Line** switches to line mode, which works like the pen: a bar across the camera; line it up with a line of print and it reads that line (only the highlighted part, if part of it is highlighted) and adds it to the row shown above the shutter. Move to the next line and it is added too. **New row** puts the row in the notes and starts a fresh one.

**Photos** picks one or more photos from the camera roll instead (each is one page). For the sharpest result in small print, a photo from the Camera app beats the live view.

**Straight into a Google Doc.** Under **Book → Google Doc**, paste the link to your notes document and tap **Connect Google**. Every page (and every row in line mode) then goes to the end of that document as soon as it is read: the citation once per book, the page, the book's headings, Key terms and passages. Nothing passes through any server of ours; the phone talks to Google directly. One-time setup (needed once, by the owner of the copy of marqit):
1. [console.cloud.google.com](https://console.cloud.google.com) → new project "marqit".
2. APIs & Services → Library → **Google Docs API** → Enable.
3. OAuth consent screen → External → app name marqit → add your own Gmail as a test user.
4. Credentials → Create credentials → OAuth client ID → Web application. Authorized JavaScript origins: `https://noelut20.github.io`. Authorized redirect URIs: `https://noelut20.github.io/marqit-extension/app/`.
5. Audience → **Publish app** (status "In production"). In "Testing", Google forgets the sign-in after 7 days.
6. Put the Client ID in `app/gdocs.js` (`CLIENT_ID`).

**Read with Google (a test, off by default).** The switch in the ⋯ menu sends each page photo to Google Cloud Vision, which reads the words; which words are highlighted is still decided on the phone. It uses the same Google sign-in as Google Docs, so there is no key in this repository. Photos go to Google's EU address and are not stored there. Without a connection, or after 900 pages in a month (Google gives 1,000 free), pages are read on the phone. Setup, in the same Google Cloud project: turn on billing, enable **Cloud Vision API**, then flip the switch and allow it.

How it reads a page: the light is evened out so warm or dim light doesn't hide a highlight; each highlighted line is traced along its curve and read on its own, twice (as photographed, and with pen lines painted out), keeping the surer reading word by word; words the reader is unsure of are mended only from words read confidently elsewhere on the same page (never invented, and endings are never changed); words split by a hyphen are joined; and the page number is read from the running head.

## What is real and what is simulated

| Part | Status |
| --- | --- |
| Side panel, source tabs, section boxes, citation, page box, editing | Real |
| Citations (Bluebook, OSCOLA, APA) | Real, but simplified: reported cases and books only. Check them against the guide. |
| Automatic insert into Google Docs | Real, experimental. marqit hands Docs a paste at your cursor as each passage arrives (while the panel is open). Google has no official way to do this, so it may break if Docs changes. The text is always on your clipboard too, so Cmd/Ctrl+V works as a fallback. |
| Undo | Experimental. Sends Cmd/Ctrl+Z to the doc. |
| Word for the web | Experimental and **not yet tested on a real Word document**. Same paste trick as Google Docs, with the clipboard as fallback. Undo is manual. See [docs/word-online.md](docs/word-online.md). |
| Word desktop | Not possible from a Chrome extension. Needs an Office add-in, see [docs/word-online.md](docs/word-online.md). |
| Other sites (Notion, email) | Copy only: each passage is put on the clipboard, then you paste. |
| "Demo pen" and its 82% battery | Simulated, with sample passages from *Marbury v. Madison*. The pinpoint pages in the demo are placeholders. |
| The pen itself | Not built yet. Text comes in by hand or through the pen bridge. |
| Reading highlights from a photo or PDF | Real. Tested on a Supreme Court judgment PDF with Word highlights and on simulated phone photos. Not yet tested on real phone photos of book pages. |
| Bold, light and italic from the picture | Real. On clean pages 99–100% of words right in tests; on blurry simulated phone photos 88–99%, with light (thin) type the weakest. No plain words were wrongly styled in the tests. |
| Joining several pen pictures of one line | Real, tested on simulated pen frames only (see below). |
| Auto format | Real, rules only, on your computer. Uses the page's own headings; no wording is made up. |
| Recognising which book a passage is from | Not built. You set the source yourself. |

## Photos and PDFs of highlighted pages

No pen yet? Drop a **photo** or a **PDF** of a highlighted page onto the panel (or click **choose one**, or paste a screenshot with Cmd/Ctrl+V). MarqIt finds the highlighted text, reads it, takes the page number from the page, and adds each highlight as its own passage. With automatic insert on, they go straight into your doc.

- **Everything is read from the picture of the page**, the way the pen will see it: photos, scanned PDFs and ordinary PDFs alike. English and Swedish. A few seconds per highlighted page (pages without highlights are skipped). For PDFs you can switch to the text built into the file under Settings (exact words, faster).
- **Bold, thin (light) and italic** are worked out from how the letters look, not from the file: thickness of the strokes and slant of the letters, compared with the rest of the page. They are kept when the passage goes into Google Docs.
- Different highlighter colours (yellow, green, pink, orange, blue) are noticed and shown as a small dot next to the passage.
- A highlight stops at a new paragraph or heading, so a highlighted heading becomes its own passage.
- Everything happens on your computer. The photo or PDF is never uploaded.
- **Phone photos of books** are evened out first (warm, dim or uneven light no longer hides a highlight or tints the page) and turned level. Then each highlighted line is followed along its own curve, straightened and read on its own, the way the pen reads, so curved pages, pen underlines and margin notes don't scramble the text. Lines that run on are joined into one passage (hyphenated words too), and the page number is read from the running head. Tested on a real phone photo of a Swedish textbook page with green and pink highlights: all 6 highlighted passages found in the right order with page 63; about 9 in 10 words exactly right. Words with a pen line drawn through them are the weak spot.
- **Several pictures of one line** (drop or choose them together) are treated as a pen stroke: close-up, overlapping, tilted pictures are straightened, joined where the letters match, and read as one line. Only the highlighted part is kept. In a stress test with 120 simulated strokes (40 lines from a judgment and a law book, each easy/medium/hard: tilt, keystone, shake, blur, uneven light, the nib's shadow) 2.9% of letters were wrong overall: 0.5% easy, 1.3% medium, 6.9% hard. Pictures that don't overlap become separate passages; full-page photos are read one by one as before.
- Chrome can't open HEIC photos (the iPhone default). Save as JPG first, or AirDrop to a Mac, which usually converts.

## Getting text in

- **Photo or PDF:** drop it on the panel. See above.
- **Example:** **Try an example first** in the introduction, or Settings → **Add an example passage**.
- **By hand:** Settings → **Add text by hand**, paste a passage, **Add**.
- **Pen bridge:** for the DIY prototype or any script on your computer. See below.

### Pen bridge

`bridge/marqit_bridge.py` is a tiny local program (Python 3, no installs) that passes text to the extension. It only listens on your own computer (`127.0.0.1:8765`).

```sh
python3 bridge/marqit_bridge.py
```

Then in the side panel: Settings → **Listen for the pen**. The top line changes to "Pen connected".

Type a line in the bridge's terminal and press Enter to send it, or send text from another program:

```sh
curl -X POST http://127.0.0.1:8765/capture \
  -H 'Content-Type: application/json' \
  -d '{"text": "It is emphatically the province and duty of the judicial department to say what the law is."}'
```

From Python, for example at the end of the prototype's OCR script:

```python
import requests
requests.post("http://127.0.0.1:8765/capture", json={"text": text, "battery": 80})
```

Optional JSON fields:

- `battery`: 0 to 100, shown in the panel.
- `page`: the page number. Without it, the Page box is used.
- `source`: the citation details, for example
  `{"kind": "case", "name": "Marbury v. Madison", "volume": "5", "reporter": "U.S.", "nominative": "1 Cranch", "firstPage": "137", "pin": "157", "year": "1803"}`
  or `{"kind": "book", "authors": "H.L.A. Hart", "title": "The Concept of Law", "edition": "3", "publisher": "OUP", "year": "2012", "pin": "94"}`
  or `{"kind": "other", "text": "Any citation, written out"}`.

The panel checks the bridge every 1.5 seconds while it is open. Text sent while the panel is closed is picked up the next time you open it (as long as the bridge kept running).

## Privacy

Captures and settings are stored only in this browser (`chrome.storage.local`). The extension talks to nothing except Google Docs tabs you have open and, if you turn it on, the bridge on your own computer.

## For developers

```
extension/
  manifest.json        Manifest V3, side panel
  background.js        opens the side panel when you click the icon
  sidepanel.html/.css/.js
  src/citation.js      Bluebook / OSCOLA / APA formatting
  src/pen.js           where text comes from (demo, by hand, bridge)
  src/store.js         local storage
  content/docs.js      inserts into Google Docs
  content/word.js      inserts into Word for the web (experimental)
  fonts/               Carlito and Inter (SIL Open Font License)
bridge/marqit_bridge.py
scripts/build-zip.sh   builds dist/marqit-extension-<version>.zip
```

After changing files, click the reload arrow on marqit in `chrome://extensions`.

In the side panel's DevTools console you can also call `marqit.receive("text", { page, source })`.

### Making a release

Bump `version` in `extension/manifest.json`, then push a tag:

```sh
git tag v0.3.0 && git push origin v0.3.0
```

The Release workflow builds the zip and attaches it to a GitHub Release.

## Third-party code

- [Tesseract.js](https://github.com/naptha/tesseract.js) 6.0.1 and its English and Swedish language data (Apache 2.0), in `extension/lib/tesseract`.
- [PDF.js](https://github.com/mozilla/pdf.js) 4.10.38 (Apache 2.0), in `extension/lib/pdfjs`.
