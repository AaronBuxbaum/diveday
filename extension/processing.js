// "Process with PADI" and "Process with SSI": the agency's student page, opened for the staffer with the student filled in.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * Open the agency's processing page and wait there for its student form. Nothing is pressed,
 * submitted or read back. A sign-in is left open, so the staffer can sign in on it.
 */
async function openProcessing(query, from) {
  const spec = PROCESSING[query.agency];
  if (!(await hostAccess(spec))) return { ok: false, reason: "no_access" };
  try {
    const tab = await chrome.tabs.create({
      url: spec.url,
      active: true,
      ...(from ? { openerTabId: from.tabId } : {}),
    });
    if (from) await rememberManualTab(tab.id, from);
    if (!(await tabLoaded(tab.id, Date.now() + CHECK_DEADLINE_MS))) {
      return { ok: false, reason: "timeout" };
    }
    if (await landedOnSignIn(tab.id, spec)) return { ok: false, reason: "signed_out" };
    const waiting = await run(tab.id, fillStudentForm, [
      query,
      siteOf(spec),
      SIGN_IN_PATH_SOURCE,
      spec.labels,
    ]);
    return { ok: false, reason: waiting ? "manual_opened" : "signed_out" };
  } catch {
    return { ok: false, reason: "fill_failed" };
  }
}
