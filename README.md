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

1. Open a Google Doc and click where your notes should go.
2. Open the MarqIt side panel.
3. Each source (a case, a book, anything) gets its own **tab** at the top, like browser tabs. Click **+** to add one and fill in what you're reading. Click a tab to switch back to it, or × to close it.
4. In the grey box, click **Edit** next to **Citation** to change the source, and pick **Bluebook**, **OSCOLA** or **APA** under it. Type the page you're on in the **Page** box.
5. Highlight with the pen. The passage appears under the citation in italics and goes straight into the doc, as a bullet point or running text depending on the switch.
6. Moving on to a new page or section? Click **New page** in the box. A new grey box starts under the old one.

The full citation goes into the doc once, above the first passage from that source. Every passage after it just gets the page, like `(p. 157)`.

**Undo** takes the last insert back out. Click an older passage to insert it again. Click the newest one to fix a typo.

The sun/moon button at the top switches between light and dark mode.

Prefer to insert by hand? Turn off **Insert into the document automatically** under Edit, and an **Insert** button appears instead.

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
| Recognising which book a passage is from | Not built. You set the source yourself. |

## Getting text in

- **Demo:** **Try a demo** when the panel is empty, or Edit → **Demo**.
- **By hand:** Edit → **Add text by hand**, paste a passage, **Add**.
- **Pen bridge:** for the DIY prototype or any script on your computer. See below.

### Pen bridge

`bridge/marqit_bridge.py` is a tiny local program (Python 3, no installs) that passes text to the extension. It only listens on your own computer (`127.0.0.1:8765`).

```sh
python3 bridge/marqit_bridge.py
```

Then in the side panel: Edit → **Listen for the pen**. The status line changes to "Pen connected".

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
