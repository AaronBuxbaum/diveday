// SSI's manual lookup, opened for the staffer.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * Open SSI for the staffer. Do not accept terms, submit, or read its result.
 * `from` is the DiveDay tab that asked and its request: when the staffer
 * closes the SSI tab, that tab comes back to the front (`returnFromManualTab`).
 */
async function openSsiManual(query, from) {
  const spec = AGENCIES.ssi;
  if (!(await hostAccess(spec))) return { ok: false, reason: "no_access" };
  let tab;
  try {
    tab = await chrome.tabs.create({
      url: spec.url,
      active: true,
      ...(from ? { openerTabId: from.tabId } : {}),
    });
    if (!(await tabLoaded(tab.id, Date.now() + CHECK_DEADLINE_MS))) {
      return { ok: false, reason: "timeout" };
    }
    const loaded = await chrome.tabs.get(tab.id);
    const url = new URL(loaded.url ?? "");
    if (
      url.origin !== "https://my.divessi.com" ||
      url.pathname.replace(/\/+$/, "") !== "/online_diver_check"
    ) {
      return { ok: false, reason: "page_changed" };
    }
    const filled = await run(tab.id, fillSsiManualForm, [query]);
    if (!filled) return { ok: false, reason: "page_changed" };
    if (from) await rememberManualTab(tab.id, from);
    return { ok: false, reason: "manual_opened" };
  } catch {
    return { ok: false, reason: "fill_failed" };
  }
}
