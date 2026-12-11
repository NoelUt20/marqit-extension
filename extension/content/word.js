// Runs inside Word for the web (Word Online). EXPERIMENTAL and UNTESTED on a
// real Word document: it was written without a Microsoft account to try it on.
//
// Word draws its page inside an editor frame (on *.officeapps.live.com or
// word.cloud.microsoft). This script runs in every frame on those hosts, and
// only the frame that holds the text cursor answers. It hands Word a paste
// event, the same trick content/docs.js uses for Google Docs. If Word ignores
// it, the side panel falls back to the clipboard (press Cmd/Ctrl+V).
//
// The supported route is an Office add-in (Office.js). See docs/word-online.md.

(() => {
  // After MarqIt is updated, reloaded or restarted, the copy of this script
  // already in the page is cut off from the extension and stops answering.
  // The panel then adds a fresh copy. It must take over rather than stop
  // because an older copy ran here before, so the old listener is dropped.
  const previous = window.__marqitWordListener;
  if (previous) { try { chrome.runtime.onMessage.removeListener(previous); } catch { /* old copy is dead */ } }

  function editable(node) {
    while (node && node.nodeType === 1) {
      if (node.isContentEditable) return node;
      node = node.parentElement;
    }
    return null;
  }

  // Prefer the element that has the cursor; else the first editable area.
  function editorTarget() {
    const sel = document.getSelection();
    const fromSel = sel && sel.rangeCount ? editable(sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)) : null;
    return fromSel || editable(document.activeElement) || document.querySelector("[contenteditable=true]");
  }

  function insert({ text, html }) {
    const target = editorTarget();
    if (!target) return null; // not the editor frame: stay quiet
    const data = new DataTransfer();
    data.setData("text/plain", text);
    if (html) data.setData("text/html", html);
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return { ok: event.defaultPrevented, reason: event.defaultPrevented ? null : "not-handled", app: "word" };
  }

  const listener = (msg, _sender, reply) => {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "marqit-insert") {
      const res = insert(msg);
      if (res) reply(res);
    }
  };
  window.__marqitWordListener = listener;
  chrome.runtime.onMessage.addListener(listener);
})();
