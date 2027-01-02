// The extension's service worker: one job, run on request from a DiveDay page.
// Open the agency's lookup page in a tab of its own minimized window, fill it in, wait for the
// answer to settle, hand the page's text back, close the tab. It decides
// nothing; the DiveDay server reads the text (src/lib/certifications/agency-check/ for a
// card, src/lib/training/elearning-check.ts for a course student's eLearning).
importScripts(
  "protocol.js",
  "agencies.js",
  "fill-ssi.js",
  "fill-student.js",
  "fill.js",
  "excerpt.js",
  "shape.js",
);

const {
  VERSION,
  AGENCIES,
  ELEARNING,
  PAGE_TEXT_MAX_LENGTH,
  REQUEST_TYPE,
  PROCESSING,
  SSI_MANUAL_REQUEST_TYPE,
  PROCESSING_REQUEST_TYPE,
  ELEARNING_REQUEST_TYPE,
  HELLO_REQUEST_TYPE,
  DRY_RUN_REQUEST_TYPE,
  PADI_SESSION_REQUEST_TYPE,
  MANUAL_RETURNED_TYPE,
  PAGE_SHAPE_WORDS,
  SIGN_IN_PATH: SIGN_IN_PATH_SOURCE,
} = globalThis.DiveDayCertCheck;
// Every imported script's top-level names (fill.js's fillAgencyForm, excerpt.js's
// excerptAround, lookup.js's check, ...) are this worker's own globals:
// importScripts ran them in this one scope. Never name one twice across the
// files: a second top-level `const` of the same name makes that import throw,
// and the worker never listens. The worker's own modules load after the
// names above, which their top-level constants read. A name one file declares
// and another reads looks unused to the linter, so biome.json turns that rule
// off for these scripts; the worker tests load them together instead.
importScripts(
  "lookup-reply.js",
  "lookup.js",
  "manual-tab.js",
  "ssi.js",
  "processing.js",
  "card-checks.js",
);

function validElearningQuery(query) {
  if (!query || typeof query !== "object") return false;
  const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;
  return (
    typeof query.agency === "string" &&
    text(query.firstName, 100) &&
    text(query.lastName, 100) &&
    text(query.email, 254) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query.email) &&
    text(query.courseTitle, 200)
  );
}

function validQuery(query) {
  if (!query || typeof query !== "object") return false;
  const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;
  const optional = (value, max) => value === null || text(value, max);
  return (
    typeof query.agency === "string" &&
    text(query.firstName, 100) &&
    text(query.lastName, 100) &&
    (query.birthDate === null || /^\d{4}-\d{2}-\d{2}$/.test(query.birthDate)) &&
    optional(query.cardNumber, 64)
  );
}

function validSsiManualQuery(query) {
  if (query?.agency !== "ssi") return false;
  const name = (value) => typeof value === "string" && value.length <= 100;
  return (
    name(query.firstName) &&
    name(query.lastName) &&
    (query.firstName.trim() || query.lastName.trim()) &&
    (query.birthDate === null || /^\d{4}-\d{2}-\d{2}$/.test(query.birthDate))
  );
}

function validProcessingQuery(query) {
  if (!Object.hasOwn(PROCESSING, String(query?.agency))) return false;
  const name = (value) => typeof value === "string" && value.length <= 100;
  const date = (value) => value === null || /^\d{4}-\d{2}-\d{2}$/.test(value);
  return (
    name(query.firstName) &&
    name(query.lastName) &&
    query.firstName.trim() !== "" &&
    (query.email === null || (typeof query.email === "string" && query.email.length <= 254)) &&
    date(query.birthDate) &&
    date(query.certifiedOn)
  );
}

/** The DiveDay tab a manual step came from, brought back when the staffer closes the agency's. */
function askedFrom(message, sender) {
  return typeof message.requestId === "string" && message.requestId.length <= 100
    ? { tabId: sender.tab.id, windowId: sender.tab.windowId, requestId: message.requestId }
    : null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // A sample page of this extension's own, answering the dry run it was opened for.
  if (
    sender.id === chrome.runtime.id &&
    sender.tab &&
    typeof sender.url === "string" &&
    sender.url.startsWith(chrome.runtime.getURL("sample.html")) &&
    message?.type === "dry-run-result"
  ) {
    answerDryRun(sender.tab.id, dryRunResult(message.result));
    return false;
  }
  // Only this extension's own content script, in the top frame of a DiveDay
  // staff page, may ask. The manifest's match pattern already says so; this
  // says it again where the work happens.
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
  let from;
  try {
    from = new URL(sender.url ?? "");
  } catch {
    return false;
  }
  const local = from.hostname === "localhost" || from.hostname === "127.0.0.1";
  const diveDay = from.protocol === "https:" && from.hostname === "www.dive.day";
  if ((!diveDay && !local) || !from.pathname.startsWith("/shop/")) return false;
  if (message?.type === HELLO_REQUEST_TYPE) {
    hello().then(sendResponse);
    return true;
  }
  if (message?.type === DRY_RUN_REQUEST_TYPE) {
    const agency = typeof message.query?.agency === "string" ? message.query.agency : "";
    dryRun(agency).then(sendResponse);
    return true;
  }
  if (message?.type === PADI_SESSION_REQUEST_TYPE) {
    padiSession().then(sendResponse);
    return true;
  }
  if (message?.type === ELEARNING_REQUEST_TYPE && validElearningQuery(message.query)) {
    // Only what the search needs goes into the agency's page.
    const query = {
      agency: message.query.agency,
      firstName: message.query.firstName,
      lastName: message.query.lastName,
      email: message.query.email,
    };
    check(query, ELEARNING)
      .then((reply) =>
        reply.ok
          ? {
              ok: true,
              pageText: excerptAround(reply.pageText, query.email, query.firstName, query.lastName),
            }
          : reply,
      )
      .then(sendResponse);
    return true;
  }
  if (message?.type === SSI_MANUAL_REQUEST_TYPE && validSsiManualQuery(message.query)) {
    openSsiManual(message.query, askedFrom(message, sender)).then(sendResponse);
    return true;
  }
  if (message?.type === PROCESSING_REQUEST_TYPE && validProcessingQuery(message.query)) {
    openProcessing(message.query, askedFrom(message, sender)).then(sendResponse);
    return true;
  }
  if (!message || message.type !== REQUEST_TYPE || !validQuery(message.query)) {
    sendResponse({ ok: false, reason: "unsupported" });
    return false;
  }
  const query = {
    agency: message.query.agency,
    firstName: message.query.firstName,
    lastName: message.query.lastName,
    birthDate: message.query.birthDate,
    cardNumber: message.query.cardNumber,
  };
  const spec = Object.hasOwn(AGENCIES, query.agency) ? AGENCIES[query.agency] : null;
  phase("message:check");
  check(query, AGENCIES)
    .then((reply) => {
      phase(reply.ok ? "reply:ok" : `reply:${reply.reason}`);
      if (!reply.ok) return reply;
      // A page behind a shop's sign-in, whichever lookup reached it, hands
      // back only this diver's lines (fill.js).
      return spec?.signIn || reply.signedInSite
        ? {
            ok: true,
            pageText: excerptAroundName(reply.pageText, query.firstName, query.lastName),
          }
        : { ok: true, pageText: reply.pageText };
    })
    .then(sendResponse);
  return true;
});
