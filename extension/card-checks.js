// What Settings' Card checks asks the extension: hello, a dry run on a sample page, PADI's sign-in.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/**
 * **The Card checks Details**: fill one agency's sample page, which this extension
 * carries (`sample.html`), with a made-up diver, and say whether every box
 * was found, typed into and sent. No agency is opened and nothing leaves the
 * browser. A lookup behind a member sign-in (PADI) has no dry run: its filler
 * types only on the agency's own page.
 */
const DRY_RUN_DEADLINE_MS = 10_000;
/** A dry run waiting for its sample page, by the tab it was opened in. */
const dryRunsWaiting = new Map();
/** A sample page's answer that came before its tab was known. */
const dryRunsAnswered = new Map();

function answerDryRun(tabId, result) {
  const waiting = dryRunsWaiting.get(tabId);
  if (waiting) waiting(result);
  else dryRunsAnswered.set(tabId, result);
}

/**
 * Whether this browser lets the extension on every host a lookup may be on.
 * Chrome lets a person withhold a host the extension asks for (its site
 * access), and a lookup there can then neither be filled nor read.
 */
async function hostAccess(spec) {
  try {
    return (
      (await chrome.permissions.contains({
        origins: siteOf(spec).map((origin) => `${origin}/*`),
      })) === true
    );
  } catch {
    return false;
  }
}

async function dryRun(agency) {
  const spec = Object.hasOwn(AGENCIES, agency) ? AGENCIES[agency] : null;
  if (!spec || spec.signIn) return { ok: false, reason: "unsupported" };
  // The sample page is the extension's own; the agency's site is where a
  // real check runs, so whether it may go there is part of the dry run.
  const allowed = await hostAccess(spec);
  let tab;
  try {
    tab = await openLookupTab(chrome.runtime.getURL(`sample.html#${agency}`));
  } catch {
    return { ok: false, reason: "tab_failed" };
  }
  try {
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), DRY_RUN_DEADLINE_MS);
      function finish(result) {
        clearTimeout(timer);
        dryRunsWaiting.delete(tab.id);
        dryRunsAnswered.delete(tab.id);
        resolve(result);
      }
      if (dryRunsAnswered.has(tab.id)) finish(dryRunsAnswered.get(tab.id));
      else dryRunsWaiting.set(tab.id, finish);
    });
    return result.ok ? { ...result, hostAccess: allowed } : result;
  } finally {
    closeLookupTab(tab.id);
  }
}

/** What a sample page says it did: four fixed answers and its shape, nothing else. */
function dryRunResult(result) {
  if (!result || typeof result !== "object") return { ok: false, reason: "fill_failed" };
  const missing = Array.isArray(result.missing)
    ? result.missing.filter((field) => typeof field === "string" && /^[a-zA-Z]{1,20}$/.test(field))
    : [];
  return {
    ok: true,
    filled: result.filled === true,
    typed: result.typed === true,
    submitted: result.submitted === true,
    ...(result.manual === true ? { manual: true } : {}),
    missing: missing.slice(0, 10),
    ...(result.pageShape && typeof result.pageShape === "object"
      ? { pageShape: result.pageShape }
      : {}),
  };
}

/**
 * **Which copy this is, and where it may go**: its version, the agencies it
 * checks, and those whose site Chrome keeps it off (`blocked`), so Settings
 * can say what is ready the moment it loads. Asks Chrome
 * only; opens nothing.
 */
async function hello() {
  const agencies = Object.keys(AGENCIES);
  const allowed = await Promise.all(agencies.map((agency) => hostAccess(AGENCIES[agency])));
  return {
    ok: true,
    version: VERSION,
    agencies,
    elearning: Object.keys(ELEARNING),
    blocked: agencies.filter((_, index) => !allowed[index]),
  };
}

/**
 * **Whether a PADI Pros' Site tab is signed in**, for the Card checks row: the
 * open tabs on PADI's hosts, each read only for a sign-in address or a
 * password box (`pageAsksToSignIn`). No tab is opened, nothing is typed or
 * searched, and nothing of any page comes back but the one word:
 * `no_access` when this browser keeps the extension off either PADI host.
 */
async function padiSession() {
  const origins = siteOf(AGENCIES.padi);
  if (!(await hostAccess(AGENCIES.padi))) return { ok: true, padi: "no_access" };
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: origins.map((origin) => `${origin}/*`) });
  } catch {
    return { ok: false, reason: "tab_failed" };
  }
  if (tabs.length === 0) return { ok: true, padi: "no_tab" };
  for (const tab of tabs) {
    try {
      const at = new URL(tab.url);
      if (!origins.includes(at.origin) || SIGN_IN_PATH.test(at.pathname)) continue;
      if ((await run(tab.id, pageAsksToSignIn, [SIGN_IN_PATH_SOURCE])) === false) {
        return { ok: true, padi: "signed_in" };
      }
    } catch {
      // A tab still loading, or one this extension may not script: not signed in here.
    }
  }
  return { ok: true, padi: "signed_out" };
}
