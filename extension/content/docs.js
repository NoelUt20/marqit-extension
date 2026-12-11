// Runs inside Google Docs. Puts text at the cursor by handing Docs a paste
// event, the same thing that happens when you press Cmd/Ctrl+V.
//
// Google Docs has no public API for this from a page, so this relies on how
// Docs handles paste today. If Google changes that, insertion stops working,
// and the side panel falls back to the clipboard (press Cmd/Ctrl+V yourself).

(() => {
  // After MarqIt is updated, reloaded or restarted, the copy of this script
  // already in the page is cut off from the extension and stops answering.
  // The panel then adds a fresh copy. It must take over rather than stop
  // because an older copy ran here before, so the old listener is dropped.
  const previous = window.__marqitDocsListener;
  if (previous) { try { chrome.runtime.onMessage.removeListener(previous); } catch { /* old copy is dead */ } }

  function editorTarget() {
    const frame = document.querySelector("iframe.docs-texteventtarget-iframe");
    const doc = frame && frame.contentDocument;
    if (!doc) return null;
    return doc.querySelector("[contenteditable=true]") || doc.body;
  }

  function insert({ text, html }) {
    const target = editorTarget();
    if (!target) return { ok: false, reason: "no-editor" };
    const data = new DataTransfer();
    data.setData("text/plain", text);
    if (html) data.setData("text/html", html);
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    // Docs calls preventDefault() when it has taken the paste.
    return { ok: event.defaultPrevented, reason: event.defaultPrevented ? null : "not-handled" };
  }

  const listener = (msg, _sender, reply) => {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "marqit-ping") reply({ ok: true });
    else if (msg.type === "marqit-insert") reply(insert(msg));
  };
  window.__marqitDocsListener = listener;
  chrome.runtime.onMessage.addListener(listener);
})();
