// SSI's manual lookup: open it for the staffer, and bring DiveDay back when they close it.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * Open SSI for the staffer. Do not accept terms, submit, or read its result.
 * `from` is the DiveDay tab that asked and its request: when the staffer
 * closes the SSI tab, that tab comes back to the front (`returnFromSsi`).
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
    const url = new URL(loaded.url);
    if (
      url.origin !== "https://my.divessi.com" ||
      url.pathname.replace(/\/+$/, "") !== "/online_diver_check"
    ) {
      return { ok: false, reason: "page_changed" };
    }
    const filled = await run(tab.id, fillSsiManualForm, [query]);
    if (!filled) return { ok: false, reason: "page_changed" };
    if (from) await rememberSsiTab(tab.id, from);
    return { ok: false, reason: "manual_opened" };
  } catch {
    return { ok: false, reason: "fill_failed" };
  }
}

/**
 * **Back to DiveDay when the staffer closes SSI**. The
 * SSI tab a manual check opened is remembered with the DiveDay tab and
 * request that opened it, in session storage, because the staffer may take
 * minutes on SSI and this worker sleeps in between. Only the tab closing is
 * watched: nothing on SSI's page is read.
 */
const SSI_TAB_KEY = (tabId) => `ssi-tab:${tabId}`;

async function rememberSsiTab(tabId, from) {
  try {
    await chrome.storage.session.set({ [SSI_TAB_KEY(tabId)]: from });
  } catch {
    // No session storage: the staffer finds their way back, as before.
  }
}

async function returnFromSsi(tabId) {
  const key = SSI_TAB_KEY(tabId);
  let from;
  try {
    from = (await chrome.storage.session.get(key))[key];
    if (!from) return;
    await chrome.storage.session.remove(key);
  } catch {
    return;
  }
  try {
    await chrome.tabs.update(from.tabId, { active: true });
    await chrome.windows.update(from.windowId, { focused: true });
    await chrome.tabs.sendMessage(
      from.tabId,
      { type: SSI_RETURNED_TYPE, requestId: from.requestId },
      { frameId: 0 },
    );
  } catch {
    // The DiveDay tab was closed or navigated away first: nothing to bring back.
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void returnFromSsi(tabId);
});
