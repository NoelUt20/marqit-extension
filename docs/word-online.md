# Word: what MarqIt needs

Status, December 2026. Things marked **(guess)** have not been checked on a real Word document.

## Two ways in

| | A. Paste trick in the Chrome extension (v0.4.0) | B. Office add-in |
| --- | --- | --- |
| How | `content/word.js` hands Word's editor a paste event at the cursor, like Google Docs | A small web page that runs in a panel inside Word and calls Microsoft's Office.js API |
| Works in | Word for the web in Chrome | Word for the web, Word for Mac, Word for Windows, iPad |
| Official? | No. May break whenever Microsoft changes Word | Yes, supported by Microsoft |
| Install | Comes with the extension | Upload a manifest file in Word (testing), or publish on Microsoft Marketplace / AppSource, or a school IT admin deploys it |
| Tested? | Only on a fake Word page. **Not yet on real Word (guess that it works).** | Not built yet |

## A. What v0.4.0 does

- If the active tab looks like Word for the web (OneDrive, SharePoint, `officeapps.live.com`, `cloud.microsoft`), the panel sends the passage to the frame that has the text cursor and pastes it there.
- If Word ignores the paste, the passage is still on the clipboard, and the panel says "Copied. Press Cmd+V in the doc."
- Undo is Google Docs only for now. In Word, press Cmd/Ctrl+Z yourself.
- The extension asks for access to `*.officeapps.live.com` and `word.cloud.microsoft`, because that is where Word's editor runs **(guess, from how Word for the web is built; check in DevTools on a real document)**.

**Test needed (5 minutes, needs a Microsoft or Uppsala student account):** open a Word document in Chrome, click in it, open MarqIt, Edit → Demo. If text appears, it works. If it only says "Copied", note the address in the tab and the frame addresses (DevTools → Application → Frames).

## B. Office add-in (the real route, especially for desktop Word)

Word desktop is not a web page, so a Chrome extension can never reach it. Most law students write in desktop Word, so this is the version that matters for selling.

What it takes:

1. **A task pane page** (HTML/JS, can reuse the side panel design and `src/citation.js`), hosted on HTTPS (e.g. GitHub Pages or Vercel).
2. **A manifest** that tells Word where the page lives.
3. **The insert call**, about five lines:
   ```js
   await Word.run(async (context) => {
     const range = context.document.getSelection();
     range.insertHtml(html, "End");   // or insertText(text, "End")
     await context.sync();
   });
   ```
   Footnotes are possible too (`range.insertFootnote(...)`), which suits OSCOLA.
4. **Getting text from the pen** into the add-in. Options: poll the same local bridge (`http://127.0.0.1:8765`) as the extension **(guess: browsers may block an HTTPS page from calling a local address; needs testing)**, or route captures through a small cloud service tied to the user's account (more work, but also syncs between computers).
5. **Distribution:** free to test by uploading the manifest in Word (Insert → Add-ins → Upload My Add-in). For everyone: submit to Microsoft Partner Center for Marketplace/AppSource review (free, takes days to weeks), or ask Uppsala University IT to deploy it centrally.

Rough effort: a few days for a working add-in that inserts demo text with a citation; more for the pen connection and store review.

## Recommendation

Keep A as a cheap bonus for Word in the browser, and build B next if student interviews show most people write in desktop Word.

Sources: Microsoft's [Word add-in tutorial](https://learn.microsoft.com/office/dev/add-ins/tutorials/word-tutorial) and [Word add-ins overview](https://learn.microsoft.com/office/dev/add-ins/word/word-add-ins-programming-overview).
