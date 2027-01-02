// One automatic lookup: its own tab in a minimized window, filled, read until the answer settles, closed.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * **Where the last lookups spent their time**, for a check that stalls (#2878): each phase's
 * fixed name and when it began, nothing else. No address, no query, no page text, and only in
 * this worker's memory, gone when Chrome stops it; the real-extension browser test reads it
 * back when a check there fails (`e2e/agency-check-extension.spec.ts`).
 */
const CHECK_PHASES_KEPT = 200;
globalThis.DiveDayCheckPhases = [];
function phase(name) {
  const kept = globalThis.DiveDayCheckPhases;
  kept.push([Date.now(), name]);
  if (kept.length > CHECK_PHASES_KEPT) kept.splice(0, kept.length - CHECK_PHASES_KEPT);
}

/** How long a lookup may take, end to end. The page gives up at 45 seconds. */
const CHECK_DEADLINE_MS = 40_000;
/** How often the answer is read while it settles. */
const POLL_MS = 1_000;
/** How long a tab may stay "loading" before a drawn document counts as loaded. */
const DRAWN_AFTER_MS = 5_000;
/** How many times a form that is there, short of a box or button the lookup needs, is tried. */
const FILL_TRIES = 5;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True once the page's own document is drawn, whatever its images, icons or trackers are still doing. */
function documentReadable() {
  return document.readyState !== "loading";
}

/**
 * Waits for the tab to finish loading. A tab held "loading" by a straggling
 * resource (or a status event this worker never saw) is read as loaded once
 * its document is drawn, so a lookup is not lost to a page that is already
 * usable (#4992).
 */
function tabLoaded(tabId, deadline) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = setTimeout(() => finish(false), Math.max(0, deadline - Date.now()));
    let poller = setTimeout(poll, POLL_MS);
    let finished = false;
    function finish(loaded) {
      if (finished) return;
      finished = true;
      phase(loaded ? "tab:loaded" : "tab:not-loaded");
      clearTimeout(timer);
      clearTimeout(poller);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(loaded);
    }
    function onUpdated(updatedId, change) {
      if (updatedId === tabId && change.status) phase(`tab:updated:${change.status}`);
      if (updatedId === tabId && change.status === "complete") finish(true);
    }
    async function poll() {
      if (finished) return;
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete") return finish(true);
        if (Date.now() - startedAt >= DRAWN_AFTER_MS) {
          const [injection] = await chrome.scripting.executeScript({
            target: { tabId },
            func: documentReadable,
          });
          if (injection?.result === true) {
            phase("tab:drawn");
            return finish(true);
          }
        }
      } catch {
        // Gone, or a page this extension may not script yet: the next tick or the deadline.
      }
      if (!finished) poller = setTimeout(poll, POLL_MS);
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then(
      (tab) => {
        phase(`tab:get:${tab.status}`);
        if (tab.status === "complete") finish(true);
      },
      () => finish(false),
    );
  });
}

/**
 * **Lookups run in a window of their own**: one
 * minimized, unfocused window this extension opens on the first lookup and
 * closes once lookups have been idle for a while, so a "Check all" never
 * flashes a tab per card across the staffer's own tab strip. Each lookup is
 * still its own fresh tab, opened in that window and closed after, so one
 * agency's page never carries into the next card. Its first tab is a blank
 * anchor that keeps the window open between lookups. When Chrome will not
 * open a window (a policy, a kiosk), the lookup falls back to a background
 * tab in the staffer's window, as before.
 */
const LOOKUP_WINDOW_IDLE_MS = 20_000;
/** @type {number | null} */
let lookupWindowId = null;
let lookupsOpen = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let lookupWindowCloser;

async function lookupWindow() {
  if (lookupWindowId !== null) {
    try {
      await chrome.windows.get(lookupWindowId);
      return lookupWindowId;
    } catch {
      lookupWindowId = null; // Closed by the staffer: open another.
    }
  }
  const opened = await chrome.windows.create({
    url: "about:blank",
    focused: false,
    state: "minimized",
  });
  if (opened?.id === undefined) throw new Error("no lookup window");
  lookupWindowId = opened.id;
  return lookupWindowId;
}

/** A fresh tab for one lookup, in the lookup window. Close it with {@link closeLookupTab}. */
async function openLookupTab(url) {
  clearTimeout(lookupWindowCloser);
  lookupsOpen += 1;
  try {
    const windowId = await lookupWindow();
    return await chrome.tabs.create({ windowId, url, active: false });
  } catch {
    phase("window:fallback");
    try {
      return await chrome.tabs.create({ url, active: false });
    } catch (error) {
      lookupsOpen -= 1;
      throw error;
    }
  }
}

function closeLookupTab(tabId) {
  chrome.tabs.remove(tabId).catch(() => {});
  lookupsOpen = Math.max(0, lookupsOpen - 1);
  if (lookupsOpen > 0 || lookupWindowId === null) return;
  clearTimeout(lookupWindowCloser);
  lookupWindowCloser = setTimeout(() => {
    if (lookupsOpen > 0 || lookupWindowId === null) return;
    const windowId = lookupWindowId;
    lookupWindowId = null;
    chrome.windows.remove(windowId).catch(() => {});
  }, LOOKUP_WINDOW_IDLE_MS);
}

async function run(tabId, func, args = []) {
  phase(`run:${func.name}`);
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    phase(`ran:${func.name}`);
    return injection ? injection.result : undefined;
  } catch (error) {
    phase(`threw:${func.name}`);
    throw error;
  }
}

/** The text a check found, or why there is none. */
async function check(query, pages) {
  const spec = Object.hasOwn(pages, query.agency) ? pages[query.agency] : null;
  if (!spec || spec.manual) return { ok: false, reason: "unsupported" };
  // Chrome's site access can keep this extension off the agency's site (a
  // managed machine, "on click"): the staffer is told that, not that the
  // agency's page could not be read.
  if (!(await hostAccess(spec))) return { ok: false, reason: "no_access" };
  const deadline = Date.now() + CHECK_DEADLINE_MS;
  phase("check:start");
  let tab;
  try {
    tab = await openLookupTab(spec.url);
  } catch {
    phase("tab:create-failed");
    return { ok: false, reason: "tab_failed" };
  }
  phase(`tab:created:${tab.status}`);
  try {
    if (!(await tabLoaded(tab.id, deadline))) return { ok: false, reason: "timeout" };
    if (await landedOnSignIn(tab.id, spec)) return { ok: false, reason: "signed_out" };
    if (await leftSite(tab.id, spec)) return { ok: false, reason: "fill_failed" };
    // A page with no box at all yet (a form still drawing, a challenge in
    // front of it) is waited for to the deadline, and is never a changed
    // page. A form that is there, short of a box or button the lookup needs,
    // gets `FILL_TRIES` tries a second apart.
    let filled;
    let before = "";
    let tries = 0;
    for (;;) {
      before = (await run(tab.id, readAgencyPage)) || "";
      filled = await run(tab.id, fillAgencyForm, [query, spec, SIGN_IN_PATH_SOURCE]);
      phase(filled?.ok ? "fill:ok" : "fill:short");
      if (filled?.ok) break;
      // A sign-in form: nothing was typed, and retrying would not change that.
      if (filled?.missing?.includes("signedIn")) return { ok: false, reason: "signed_out" };
      // A captcha on the lookup's own form is the staffer's to answer: nothing was typed.
      if (filled?.missing?.includes("captcha")) {
        return failed("captcha", await shapeOf(tab.id, spec, query));
      }
      if (!filled?.missing?.includes("form")) tries += 1;
      if (tries >= FILL_TRIES || Date.now() + POLL_MS >= deadline) break;
      await sleep(POLL_MS);
    }
    if (!filled?.ok) {
      if (await landedOnSignIn(tab.id, spec)) return { ok: false, reason: "signed_out" };
      const shape = await shapeOf(tab.id, spec, query);
      // Still no box at the deadline: a challenge in front of the page, or a
      // page that never drew its form. Never a changed page.
      if (filled?.missing?.includes("form")) {
        return failed(shape?.captcha ? "captcha" : "timeout", shape);
      }
      // On the lookup's own site, a form with no box or button where the
      // lookup expects one: the agency has changed its page.
      if (shape && Array.isArray(filled?.missing) && filled.missing.length > 0) {
        return failed("page_changed", shape);
      }
      return failed("fill_failed", shape);
    }

    // The answer has settled when three reads a second apart agree and
    // differ from the form as it was, whether the page navigated or redrew
    // itself; a page that draws its result row by row gets the extra second.
    /** @type {string | null} */
    let previous = null;
    let same = 0;
    while (Date.now() < deadline) {
      await sleep(POLL_MS);
      let text;
      try {
        text = await run(tab.id, readAgencyPage);
      } catch {
        continue; // Mid-navigation: read again.
      }
      if (typeof text !== "string") continue;
      same = text === previous ? same + 1 : 0;
      previous = text;
      if (same >= 2 && text !== before) return await settledReply(tab.id, spec, text, query);
    }
    if (previous && previous !== before) {
      return await settledReply(tab.id, spec, previous, query);
    }
    // The search sent the tab to a sign-in it may not read: a lapsed session.
    if (await landedOnSignIn(tab.id, spec)) return { ok: false, reason: "signed_out" };
    const shape = await shapeOf(tab.id, spec, query);
    if (shape?.captcha) return failed("captcha", shape);
    return failed("timeout", shape);
  } catch {
    // A page this extension may not script: on a signed-in lookup, most often
    // the sign-in page of another host it was sent to.
    return (await landedOnSignIn(tab.id, spec))
      ? { ok: false, reason: "signed_out" }
      : { ok: false, reason: "fill_failed" };
  } finally {
    closeLookupTab(tab.id);
  }
}
