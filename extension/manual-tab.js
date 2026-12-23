// A tab opened for the staffer to finish by hand, and the way back to DiveDay when they close it.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * **Back to DiveDay when the staffer closes the agency's tab**. The
 * tab a manual step opened is remembered with the DiveDay tab and
 * request that opened it, in session storage, because the staffer may take
 * minutes there and this worker sleeps in between. Only the tab closing is
 * watched: nothing on the agency's page is read.
 */
const MANUAL_TAB_KEY = (tabId) => `manual-tab:${tabId}`;

async function rememberManualTab(tabId, from) {
  try {
    await chrome.storage.session.set({ [MANUAL_TAB_KEY(tabId)]: from });
  } catch {
    // No session storage: the staffer finds their way back, as before.
  }
}

async function returnFromManualTab(tabId) {
  const key = MANUAL_TAB_KEY(tabId);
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
      { type: MANUAL_RETURNED_TYPE, requestId: from.requestId },
      { frameId: 0 },
    );
  } catch {
    // The DiveDay tab was closed or navigated away first: nothing to bring back.
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void returnFromManualTab(tabId);
});
