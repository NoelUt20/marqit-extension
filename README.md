# marqit for Chrome

The marqit pen reads what you highlight on paper. This Chrome extension receives that text in a side panel, adds the citation, and puts it into your Google Doc.

![marqit side panel](docs/panel.png)

## Install

1. Download **marqit-extension-x.y.z.zip** from the latest [release](../../releases/latest) and unzip it.
   (No release yet? Click **Code → Download ZIP** on this page instead and unzip it. The extension is the `extension` folder inside.)
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (the one with `manifest.json` in it).
5. Pin marqit from the puzzle-piece menu, then click its icon to open the side panel.

Works in Chrome 116 or newer, and in other Chromium browsers with side panels (Edge, Brave, Arc).

## Use it

1. Open a Google Doc and click where the quote should go.
2. Open the marqit side panel.
3. Get some text in (see below). It appears as the large quote. Click it to fix any typos.
4. Click the citation to set the source (case, book or other), and pick **Bluebook**, **OSCOLA** or **APA** under it.
5. Choose **Bullet points** or **Running text**, then click **Insert**.

Earlier captures are listed at the bottom. Click one to use it again. A new capture keeps the source of the one before it (without the page number), since you usually mark several passages in the same book.

## What is real and what is simulated

| Part | Status |
| --- | --- |
| Side panel, history, editing the quote and source | Real |
| Citations (Bluebook, OSCOLA, APA) | Real, but simplified: reported cases and books only. Check them against the guide. |
| Insert into Google Docs | Real, experimental. marqit hands Docs a paste at your cursor. Google has no official way to do this, so it may break if Docs changes. The text is always on your clipboard too, so Cmd/Ctrl+V works as a fallback. |
| Undo | Experimental. Sends Cmd/Ctrl+Z to the doc. |
| Other sites (Word online, Notion, email) | Copy only: click Insert, then paste. |
| "Demo pen" and its 82% battery | Simulated, with sample passages from *Marbury v. Madison*. The pinpoint pages in the demo are placeholders. |
| The pen itself | Not built yet. Text comes in by hand or through the pen bridge. |
| Recognising which book a passage is from | Not built. You set the source yourself. |

## Getting text in

- **Demo:** Settings (gear) → **Demo capture**, or **Try a demo capture** when the panel is empty.
- **By hand:** Settings → **Add text by hand**, paste a passage, **Add**.
- **Pen bridge:** for the DIY prototype or any script on your computer. See below.

### Pen bridge

`bridge/marqit_bridge.py` is a tiny local program (Python 3, no installs) that passes text to the extension. It only listens on your own computer (`127.0.0.1:8765`).

```sh
python3 bridge/marqit_bridge.py
```

Then in the side panel: Settings → **Listen for the pen**. The status line changes to "Pen connected".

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
  fonts/               Carlito and Inter (SIL Open Font License)
bridge/marqit_bridge.py
scripts/build-zip.sh   builds dist/marqit-extension-<version>.zip
```

After changing files, click the reload arrow on marqit in `chrome://extensions`.

In the side panel's DevTools console you can also call `marqit.receive("text", source)`.

### Making a release

Bump `version` in `extension/manifest.json`, then push a tag:

```sh
git tag v0.1.0 && git push origin v0.1.0
```

The Release workflow builds the zip and attaches it to a GitHub Release.
