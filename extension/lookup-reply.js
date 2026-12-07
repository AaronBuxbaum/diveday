// Whether a lookup tab is still on its own signed-in site, and what a settled page hands back.
// A classic script the service worker loads with importScripts (background.js):
// it shares the worker's one global scope, protocol.js's names included.

/** An address that signs in, signs up or manages an account, never a lookup (protocol.js). */
const SIGN_IN_PATH = new RegExp(SIGN_IN_PATH_SOURCE, "i");

/**
 * Whether a page behind the shop's own sign-in landed somewhere other than
 * its lookup: a sign-in page on another host (whose address this extension
 * may not even read, having no permission there) or a sign-in address on its
 * own. A host in `spec.origins` is the same signed-in site (PADI answers at
 * pro.padi.com and pros.padi.com), so a redirect between them is not a
 * sign-out. The staffer is told to sign in, never "couldn't read the page".
 */
async function landedOnSignIn(tabId, spec) {
  if (!spec.signIn) return false;
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return false;
  }
  if (!tab.url) return true;
  try {
    const at = new URL(tab.url);
    const site = Array.isArray(spec.origins) ? spec.origins : [new URL(spec.url).origin];
    return !site.includes(at.origin) || SIGN_IN_PATH.test(at.pathname);
  } catch {
    return true;
  }
}

/** The hosts a lookup may be on: its own, or every host in `spec.origins`. */
function siteOf(spec) {
  return Array.isArray(spec.origins) ? spec.origins : [new URL(spec.url).origin];
}

/** Every host behind a shop's own sign-in, whichever lookup opened it. */
const SIGNED_IN_ORIGINS = new Set(
  [...Object.values(AGENCIES), ...Object.values(ELEARNING)]
    .filter((spec) => spec.signIn)
    .flatMap(siteOf),
);

/** The tab's address, or null when it has none this extension may read. */
async function tabAddress(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.url ? new URL(tab.url) : null;
  } catch {
    return null;
  }
}

/**
 * Whether any lookup's tab is somewhere other than its own site: a public
 * lookup sent to PADI's signed-in Pros' Site is never filled there, and
 * nothing of that page comes back.
 */
async function leftSite(tabId, spec) {
  const at = await tabAddress(tabId);
  return at === null || !siteOf(spec).includes(at.origin);
}

/**
 * Whether a searched page behind the shop's own sign-in now asks the staffer
 * to sign in: it was sent to a sign-in, or it shows a password box or a
 * sign-in address itself (fill.js). A page that cannot be read says so too.
 */
async function signedOutAfterSearch(tabId, spec) {
  if (!spec.signIn) return false;
  if (await landedOnSignIn(tabId, spec)) return true;
  try {
    return (await run(tabId, pageAsksToSignIn, [SIGN_IN_PATH_SOURCE])) !== false;
  } catch {
    return true;
  }
}

/**
 * The shape of the page in the tab (shape.js), or null when it cannot be read
 * or is not the lookup's own site: a lookup sent elsewhere is never read, not
 * even its shape. Only the shape, never a word outside a form's vocabulary,
 * and never the diver's own names.
 */
async function shapeOf(tabId, spec, query) {
  if (await leftSite(tabId, spec)) return null;
  try {
    const shape = await run(tabId, describePageShape, [
      PAGE_SHAPE_WORDS,
      [query.firstName, query.lastName],
    ]);
    return shape && typeof shape === "object" ? shape : null;
  } catch {
    return null;
  }
}

/** A check that ends short of the page's text: its fixed reason, and the page's shape when there is one. */
function failed(reason, pageShape) {
  return pageShape ? { ok: false, reason, pageShape } : { ok: false, reason };
}

/** Text folded as the server folds it: no accents, no case, words split by single spaces. */
function foldWords(value) {
  return ` ${String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/** Words a lookup's answer finds nobody with. Never a bare "not found", which a missing page says too. */
const NO_RECORD =
  /(^| )(no results?|no records?( found)?|no matching|no (divers?|students?) found|0 results|could not find|unable to find)( |$)/;

/**
 * Whether a settled page says something about the diver: it names them (first
 * and last name), or it says it found nobody. The server judges it either way.
 */
function answersAboutDiver(text, query) {
  const page = foldWords(text);
  const first = foldWords(query.firstName);
  const last = foldWords(query.lastName);
  const named =
    first.trim() !== "" && last.trim() !== "" && page.includes(first) && page.includes(last);
  return named || NO_RECORD.test(page);
}

/** What a settled page hands back, once it is known to be the lookup's own answer. */
async function settledReply(tabId, spec, text, query) {
  if (await signedOutAfterSearch(tabId, spec)) return { ok: false, reason: "signed_out" };
  if (await leftSite(tabId, spec)) return { ok: false, reason: "fill_failed" };
  // A page asking whether the staffer is human, and saying nothing about the
  // diver, answers nothing: none of its text comes back. One that names the
  // diver or finds nobody is an answer, captcha beside it or not.
  const shape = await shapeOf(tabId, spec, query);
  if (shape?.captcha && !answersAboutDiver(text, query)) return failed("captcha", shape);
  const at = await tabAddress(tabId);
  return {
    ok: true,
    pageText: text.slice(0, PAGE_TEXT_MAX_LENGTH),
    signedInSite: at !== null && SIGNED_IN_ORIGINS.has(at.origin),
  };
}
