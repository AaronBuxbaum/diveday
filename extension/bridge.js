// The content script on DiveDay's own pages: it tells the page the extension
// is here, and carries the page's one request to the service worker and the
// answer back. It accepts a message only from this page's own window.
(() => {
  const {
    VERSION,
    MARKER_ATTRIBUTE,
    READY_EVENT,
    PAGE_SOURCE,
    EXTENSION_SOURCE,
    REQUEST_TYPE,
    SSI_MANUAL_REQUEST_TYPE,
    PROCESSING_REQUEST_TYPE,
    ELEARNING_REQUEST_TYPE,
    HELLO_REQUEST_TYPE,
    DRY_RUN_REQUEST_TYPE,
    PADI_SESSION_REQUEST_TYPE,
    RESULT_TYPE,
    MANUAL_RETURNED_TYPE,
  } = globalThis.DiveDayCertCheck;
  const REQUESTS = [
    REQUEST_TYPE,
    SSI_MANUAL_REQUEST_TYPE,
    PROCESSING_REQUEST_TYPE,
    ELEARNING_REQUEST_TYPE,
    HELLO_REQUEST_TYPE,
    DRY_RUN_REQUEST_TYPE,
    PADI_SESSION_REQUEST_TYPE,
  ];

  document.documentElement.setAttribute(MARKER_ATTRIBUTE, VERSION);
  window.dispatchEvent(new Event(READY_EVENT));

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== PAGE_SOURCE) return;
    if (!REQUESTS.includes(data.type)) return;
    if (typeof data.requestId !== "string" || data.requestId.length > 100) return;
    const reply = (result) =>
      window.postMessage(
        { source: EXTENSION_SOURCE, type: RESULT_TYPE, requestId: data.requestId, ...result },
        window.location.origin,
      );
    let sent;
    try {
      sent = chrome.runtime.sendMessage({
        type: data.type,
        query: data.query,
        requestId: data.requestId,
      });
    } catch {
      sent = Promise.reject(new Error("no runtime"));
    }
    sent
      .then((result) => reply(result && typeof result === "object" ? result : { ok: false }))
      .catch(() =>
        reply(
          orphaned()
            ? { ok: false, reason: "extension_reloaded" }
            : { ok: false, reason: "tab_failed" },
        ),
      );
  });

  // The agency tab this page's manual step opened was closed: tell the page,
  // which brings that card's next step into view.
  try {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (sender.id !== chrome.runtime.id || message?.type !== MANUAL_RETURNED_TYPE) return;
      if (typeof message.requestId !== "string" || message.requestId.length > 100) return;
      window.postMessage(
        { source: EXTENSION_SOURCE, type: MANUAL_RETURNED_TYPE, requestId: message.requestId },
        window.location.origin,
      );
    });
  } catch {
    // An orphaned script: nothing will ever be sent to it.
  }

  /**
   * Whether this content script outlived its extension: Chrome updated,
   * reloaded or removed it while the page stayed open, and the copy it now
   * runs never reaches this page's script. The page is told at once, and the
   * marker comes off so no further check is offered until a reload.
   */
  function orphaned() {
    let alive = false;
    try {
      alive = Boolean(chrome.runtime?.id);
    } catch {
      alive = false;
    }
    if (!alive) document.documentElement.removeAttribute(MARKER_ATTRIBUTE);
    return !alive;
  }
})();
