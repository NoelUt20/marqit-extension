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

The panel has three places: **Notes**, **Library** and **Settings**. It looks like marqit.se, and the phone app below uses the same look (`extension/brand.css`) and nearly the same places.

**The first time**, marqit asks two things and then what you are reading. Both answers can be changed later in Settings.

1. **How should the words read?** *As is* keeps the book's own words. *Rewritten for easier comprehension* puts them in plainer words. Rewriting needs AI (see below); without it, the text stays as is.
2. **Bullet points or running text.**

**Notes** shows the book and page you are on, a button to add a photo or PDF, and everything you marked, by page. Click a passage to fix a word. The black bar at the bottom says which document marqit is writing into, with **Pause** and **Undo last**. Passages go into the Google Doc you were last in, even when another tab is in front. With no doc open they wait.

**Library** holds what you are reading, with search over everything you marked.

The full citation goes into the doc once, above the first passage from that source. After that each passage just gets its page, like `(p. 157)`, or `(rewritten, p. 157)` when the words are not the book's own. The book's own words stay in the panel, above the rewritten ones.

## AI (off until you add a key)

Add a Claude API key under **Settings → AI**, in the extension, the app or both. Then:

- AI reads page photos, for *As is* and *Rewritten* alike. The ordinary on-device reader reads the same photo, and words the two disagree on are pointed out for you to check. A passage only one of them found is kept and says so.
- AI rewrites passages, if you chose that. Rewritten text is always marked as rewritten.
- If AI can't be reached or the key is refused, marqit says so, reads on the device and keeps the text as is.

PDFs in the extension are still read on your computer. The key is stored only in that browser or phone. **Never commit a key: this repository is public.** The model is one constant (`MODEL`) in `extension/src/ai.js`. This has been tested with stand-in answers only, not yet with the real service or with real book photos.

## marqit for the phone (app/)

A web app for the iPhone (or any phone) that reads highlighted passages straight from a book page, no pen needed. It uses the same reading code as the extension (`extension/src`). Reading runs on the phone unless you add an AI key or switch on *Read with Google*.

**Open it:** https://noelut20.github.io/marqit-extension/app/ in Safari, then Share → **Add to Home Screen** so it opens full screen like an app. The first start downloads the Swedish and English reader (about 8 MB) once; after that it works offline.

**Use it:** the bar at the bottom has **Scan**, **Notes**, **Library** and **Settings**.
1. **Scan.** Hold the phone flat over the page. Marked lines get a yellow line under them. Tap the button, turn the page, scan the next one. Pages are read in the background. **Photos** picks pictures you already took; **Keep as picture** saves a diagram or table as an image.
2. **Notes.** *Just scanned* shows this session, *Everything* the rest, with search. Tap text to fix it. Words worth checking are underlined with dots: tap one to pick the right word. **Copy notes** copies it all with the source, ready to paste.
3. **Library.** The books, for the citation.
4. **Settings.** The setup choices, Google Doc, AI, **Scan by itself** (scans when the page is steady) and **One line at a time** (a bar you line up with each line, like the pen).

**Straight into a Google Doc.** Under **Settings → Google Doc**, paste the link to your notes document and tap **Connect Google**. Every page (and every row in line mode) then goes to the end of that document as soon as it is read: the citation once per book, the page, the book's headings and passages. Nothing passes through any server of ours; the phone talks to Google directly. One-time setup (needed once, by the owner of the copy of marqit):
1. [console.cloud.google.com](https://console.cloud.google.com) → new project "marqit".
2. APIs & Services → Library → **Google Docs API** → Enable.
3. OAuth consent screen → External → app name marqit → add your own Gmail as a test user.
4. Credentials → Create credentials → OAuth client ID → Web application. Authorized JavaScript origins: `https://noelut20.github.io`. Authorized redirect URIs: `https://noelut20.github.io/marqit-extension/app/`.
5. Audience → **Publish app** (status "In production"). In "Testing", Google forgets the sign-in after 7 days.
6. Put the Client ID in `app/gdocs.js` (`CLIENT_ID`).

**Read with Google (a test, off by default).** The switch under Settings → More sends each page photo to Google Cloud Vision, which reads the words; which words are highlighted is still decided on the phone. It uses the same Google sign-in as Google Docs, so there is no key in this repository. Photos go to Google's EU address and are not stored there. Without a connection, or after 900 pages in a month (Google gives 1,000 free), pages are read on the phone. Setup, in the same Google Cloud project: turn on billing, enable **Cloud Vision API**, then flip the switch and allow it.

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
| Headings and lists | Real, rules only, on your computer. Uses the page's own headings; no wording is made up. |
| AI reading and rewriting | Built, tested with stand-in answers only. Accuracy on real book photos is not known yet. |
| Recognising which book a passage is from | Not built. You set the source yourself. |

## Photos and PDFs of highlighted pages

No pen yet? Drop a **photo** or a **PDF** of a highlighted page onto the panel (or click **Add a photo or PDF**, or paste a screenshot with Cmd/Ctrl+V). MarqIt finds the highlighted text, reads it, takes the page number from the page, and adds each highlight as its own passage. With automatic insert on, they go straight into your doc.

- **Everything is read from the picture of the page**, the way the pen will see it: photos, scanned PDFs and ordinary PDFs alike. English and Swedish. A few seconds per highlighted page (pages without highlights are skipped). For PDFs you can switch to the text built into the file under Settings (exact words, faster).
- **Bold, thin (light) and italic** are worked out from how the letters look, not from the file: thickness of the strokes and slant of the letters, compared with the rest of the page. They are kept when the passage goes into Google Docs.
- Different highlighter colours (yellow, green, pink, orange, blue) are noticed and kept as the colour behind the passage.
- A highlight stops at a new paragraph or heading, so a highlighted heading becomes its own passage.
- Without an AI key everything happens on your computer and nothing is uploaded. With one, photos (not PDFs) and marked text go to Anthropic.
- **Phone photos of books** are evened out first (warm, dim or uneven light no longer hides a highlight or tints the page) and turned level. Then each highlighted line is followed along its own curve, straightened and read on its own, the way the pen reads, so curved pages, pen underlines and margin notes don't scramble the text. Lines that run on are joined into one passage (hyphenated words too), and the page number is read from the running head. Tested on a real phone photo of a Swedish textbook page with green and pink highlights: all 6 highlighted passages found in the right order with page 63; about 9 in 10 words exactly right. Words with a pen line drawn through them are the weak spot.
- **Several pictures of one line** (drop or choose them together) are treated as a pen stroke: close-up, overlapping, tilted pictures are straightened, joined where the letters match, and read as one line. Only the highlighted part is kept. In a stress test with 120 simulated strokes (40 lines from a judgment and a law book, each easy/medium/hard: tilt, keystone, shake, blur, uneven light, the nib's shadow) 2.9% of letters were wrong overall: 0.5% easy, 1.3% medium, 6.9% hard. Pictures that don't overlap become separate passages; full-page photos are read one by one as before.
- Chrome can't open HEIC photos (the iPhone default). Save as JPG first, or AirDrop to a Mac, which usually converts.

## Getting text in

- **Photo or PDF:** drop it on the panel. See above.
- **Example:** **Try an example** in the setup, or Settings → More → **Add an example**.
- **By hand:** Settings → More → **Add text by hand**, paste a passage, **Add**.
- **Pen bridge:** for the DIY prototype or any script on your computer. See below.

### Pen bridge

`bridge/marqit_bridge.py` is a tiny local program (Python 3, no installs) that passes text to the extension. It only listens on your own computer (`127.0.0.1:8765`).

```sh
python3 bridge/marqit_bridge.py
```

Then in the side panel: Settings → More → **Listen for the prototype pen**.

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

Captures and settings are stored only in this browser (`chrome.storage.local`). The extension talks to nothing except Google Docs tabs you have open, the pen bridge on your own computer if you turn it on, and Anthropic if you add an AI key. With a key, page photos and marked text are sent there and may be kept for up to 30 days.

## For developers

```
extension/
  manifest.json        Manifest V3, side panel
  background.js        opens the side panel when you click the icon
  sidepanel.html/.css/.js
  brand.css            the marqit.se look, shared with the phone app
  src/ai.js            AI reading, rewriting, and the check against the ordinary reader
  src/citation.js      Bluebook / OSCOLA / APA formatting
  src/pen.js           where text comes from (demo, by hand, bridge)
  src/store.js         local storage
  content/docs.js      inserts into Google Docs
  content/word.js      inserts into Word for the web (experimental)
  fonts/               Archivo (SIL Open Font License)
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
- [Anthropic SDK for TypeScript](https://github.com/anthropics/anthropic-sdk-typescript) 1.25.0 (licence beside it), in `extension/lib/anthropic`.
