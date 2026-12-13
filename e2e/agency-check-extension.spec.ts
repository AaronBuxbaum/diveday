import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { chromiumExecutableOverride, DETERMINISTIC_RENDERING_ARGS } from "./browser";
import { test as base, expect, makeActivitySafe } from "./fixtures";
import {
  addReturningGuest,
  findTripOnBoard,
  openDiverFileGroup,
  openNewGuestForm,
  openTripTab,
  rosterRow,
} from "./helpers";
import { E2E_FROZEN_CLOCK } from "./servers";

const ssiPageChangedCopy = staffTranslator("en-US")(
  "divers.certifications.agencyCheck.pageChanged",
  { agency: "SSI" },
);

/**
 * **How long the staff page waits for the browser extension to answer.** A check is a round trip
 * through a second browser's extension: open the lookup tab, wait for it to load, fill it, reply
 * (`extension/background.js`). That is slower than the app's own 8-second assertion default, and
 * every other wait on a reply in this file already allowed 20 seconds or more. Two SSI assertions
 * had not, and on a loaded CI runner one failed with the card still reading "Checking with SSI…"
 * when the 8 seconds ran out (#4920).
 */
const EXTENSION_REPLY_MS = 20_000;
const staffCopy = staffTranslator("en-US");
const signedOutCopy = staffCopy("divers.certifications.agencyCheck.signedOut");
const matchedPADICopy = staffCopy("divers.certifications.agencyCheck.matched", { agency: "PADI" });

/**
 * **The cert-check extension itself, installed in a real Chromium** (H-20261008-cert-check-extension, ADR
 * 20261008-cert-check-extension).
 *
 * Every other `agency-check*.spec.ts` stands in for the extension at the
 * `postMessage` seam. This one loads `extension/` unpacked into the browser
 * the test drives, so the manifest, the content script, the bridge, the MV3
 * service worker, the background tab and `fill.js` are all the real ones.
 * Only two things differ from a staffer's Chrome:
 *
 * - **The agencies' pages are ours.** Each agency host the extension opens
 *   (`extension/agencies.js`) is answered by the small page below, shaped like
 *   the real lookup: a form, and a result page echoing what was typed. No test
 *   reaches an agency.
 * - **The content script also matches this server.** The published manifest
 *   runs it on `https://dive.day/shop/*` only (a unit test pins that), so the
 *   copy loaded here adds `http://127.0.0.1/shop/*`, the step
 *   `extension/README.md` gives for trying it against a local server. The
 *   service worker already accepts a loopback DiveDay.
 *
 * Extensions need the full Chromium, not the headless shell the rest of the
 * fleet launches: `pnpm exec playwright install chromium` (CI's
 * `playwright-shell` action does it for the shard dealt this file). Locally:
 * `pnpm e2e:run e2e/agency-check-extension.spec.ts --reporter=line`.
 */

async function showAllGuests(page: Page) {
  const all = page.getByRole("button", { name: "All guests", exact: true });
  if (await all.count()) await all.click();
}

const SHOP = "blue-mantis";
/** A seeded diver on this departure whose SSI card is still pending (`seed/divers.ts`). */
const SEEDED_DIVER = "Tyler Brooks";
const DEPARTURE = /Two-Tank Reef — French Reef/;
const PADI_CERTIFIED = "PADI shows this certification. Marked certified.";
const LISTED_LEAD =
  "PADI also shows these certifications. Add them? Each waits for Mark certified.";

/** What the fake agency pages answer, and what reached them. */
type AgencyPages = {
  /** SSI's terms gate, or a redesigned page with no expected form. */
  ssiForm: "as-is" | "renamed";
  /** Include additional cards in the PADI result. */
  padiListsMore: boolean;
  /**
   * DiveChek, on pro.padi.com. Signed out: it shows its sign-in form, or sends
   * the tab to PADI's sign-in host. Signed in: it sends the tab on to the same
   * page on pros.padi.com, PADI's other Pros' Site host, which answers with
   * DiveChek's form and its "Run Report" button. Expiring on search: the form
   * shows, and the search is answered with the sign-in form.
   */
  padi: "sign-in-form" | "sign-in-redirect" | "signed-in-on-pros" | "expires-on-search";
  /** The card number DiveChek's result row shows. */
  padiCardNumber: string;
  /**
   * The lines NAUI's, SDI's, GUE's and CMAS's stand-in result pages show
   * after a search, whatever was typed: the record the test expects found.
   */
  record: string[];
  /** Every request a fake agency page received, as `METHOD url`. */
  requests: string[];
  /** Anything typed into the PADI sign-in form, by box name. */
  typedIntoSignIn: string[];
  /**
   * When each agency request and agency tab event happened, redacted: host, path and the
   * query's keys, never a value (#2878). Attached with the worker's phases when a test fails.
   */
  ledger: [number, string][];
};

/** An agency address with its query's values left out: `GET my.divessi.com/online_diver_check?diver_name&card_number`. */
function redactedAddress(href: string): string {
  try {
    const url = new URL(href);
    const keys = [...url.searchParams.keys()];
    return `${url.host}${url.pathname}${keys.length > 0 ? `?${keys.join("&")}` : ""}`;
  } catch {
    return "(unreadable address)";
  }
}

function html(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? "",
  );
}

/** SSI's public lookup hides its form until the staffer accepts its terms. */
function ssiPage(form: AgencyPages["ssiForm"]): string {
  if (form === "renamed") return html("Online Diver Check", "<h1>Lookup changed</h1>");
  return html(
    "Online Diver Check",
    `<style>#show_diver_check.out { display: none }</style>
    <h1>Online Diver Check</h1>
    <form method="get" action="/online_diver_check">
      <label>Accept terms <input type="checkbox" name="accept_tou"></label>
      <div id="show_diver_check" class="collapse out">
        <label>First Name <input name="firstname" id="firstname"></label>
        <label>Last Name <input name="lastname" id="lastname"></label>
        <label>SSI Master ID <input type="number" id="verify-mid"></label>
        <label>Birthday <input name="dob" id="dob" placeholder="YYYY-MM-DD"></label>
        <button type="submit">Submit Search</button>
      </div>
    </form>
    <script>document.querySelector('[name=accept_tou]').addEventListener('change', () => document.querySelector('#show_diver_check').classList.remove('out'));</script>`,
  );
}

/**
 * The PADI Pros' Site's sign-in, where DiveChek sends a signed-out staffer.
 * Any box typed into reports itself, so the spec can say nothing was.
 */
const PADI_SIGN_IN = html(
  "Sign in | PADI Pros",
  `<h1>Sign in to the PADI Pros’ Site</h1>
  <form method="post" action="/divechek">
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label>
    <button type="submit">Sign in</button>
  </form>
  <script>
    for (const box of document.querySelectorAll("input")) {
      box.addEventListener("input", () =>
        fetch("/__typed?box=" + encodeURIComponent(box.name), { method: "POST" }),
      );
    }
  </script>`,
);

/**
 * DiveChek signed in: its form, then the one diver's record. PADI's own
 * instructions name the button "Run Report".
 */
function divechekPage(url: URL, cardNumber: string, listsMore: boolean): string {
  const first = url.searchParams.get("first_name");
  const last = url.searchParams.get("last_name");
  const born = url.searchParams.get("dob");
  if (first === null || last === null || born === null) {
    return html(
      "DiveChek | PADI Pros",
      `<h1>DiveChek</h1>
      <form method="get" action="/divechek">
        <label>First Name <input name="first_name"></label>
        <label>Last Name <input name="last_name"></label>
        <label>Date of Birth <input name="dob"></label>
        <button type="submit">Run Report</button>
      </form>`,
    );
  }
  return html(
    "DiveChek | PADI Pros",
    `<h1>DiveChek</h1>
    <p>1 diver found</p>
    <p>${escapeHtml(first)} ${escapeHtml(last)}</p>
    <p>Date of Birth: ${escapeHtml(born)}</p>
    <p>Open Water Diver 06/15/2015 ${escapeHtml(cardNumber)}</p>
    ${listsMore ? "<p>Enriched Air Diver · Deep Diver</p>" : ""}`,
  );
}

/** Where each automatic agency's lookup lives (`extension/agencies.js`), and the boxes its form asks for. */
const LOOKUPS: Record<string, { path: string; boxes: "name" | "number" | "either" }> = {
  "www.naui.org": { path: "/services/verify-diver-certification/", boxes: "name" },
  "www.tdisdi.com": { path: "/cert-search/", boxes: "name" },
  "www.gue.com": { path: "/verifycard", boxes: "number" },
  "portal.cmas.org": { path: "/certifications", boxes: "either" },
};

/**
 * An automatic agency's lookup: its form, then, once searched, a result page
 * with the record the test set. CMAS's one page holds two searches, each with
 * its own button, as its portal does.
 */
function lookupPage(url: URL, boxes: "name" | "number" | "either", record: string[]): string {
  if (url.search !== "") {
    const lines = record.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
    return html("Certification search", `<h1>Certification search</h1><p>1 result</p>${lines}`);
  }
  const box = (name: string, label: string) => `<label>${label} <input name="${name}"></label>`;
  const names = `${box("first_name", "First name")}${box("last_name", "Last name")}${box("birth_date", "Date of birth")}`;
  const fields =
    boxes === "either"
      ? `<div>${box("card_number", "CMAS code")}<button type="submit">Search by code</button></div>
         <div>${names}<button type="submit">Manual Search</button></div>`
      : `${boxes === "number" ? box("card_number", "Card number") : names}<button type="submit">Search</button>`;
  return html(
    "Certification search",
    `<h1>Certification search</h1><form method="get" action="${url.pathname}">${fields}</form>`,
  );
}

/**
 * The PADI Pros' Site's home, signed in: its student search, then one table
 * row of the cells the test set. The eLearning check reads it in the
 * staffer's own browser.
 */
function padiStudentsPage(url: URL, record: string[]): string {
  if (url.search === "") {
    return html(
      "PADI Pros",
      `<h1>Students</h1>
      <form method="get" action="/">
        <label>Student email <input name="student_email"></label>
        <button type="submit">Search</button>
      </form>`,
    );
  }
  return html(
    "PADI Pros",
    `<h1>Students</h1><table><tr><th>Student</th><th>Email</th><th>Course</th><th>Status</th></tr>
    <tr>${record.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr></table>`,
  );
}

/** The published manifest, read once: what the extension may open is what these pages answer for. */
const publishedManifest = JSON.parse(
  fs.readFileSync(path.resolve(__filename, "..", "..", "extension", "manifest.json"), "utf8"),
) as { version: string; host_permissions: string[] };
/** Every host the extension may open or be sent to (its manifest), and PADI's sign-in host. */
const AGENCY_HOSTS = [
  ...publishedManifest.host_permissions.map((pattern) => new URL(pattern.replace(/\*$/, "")).host),
  "login.padi.com",
];
const PADI_HOSTS = ["pro.padi.com", "pros.padi.com"];
/** The hosts the fake pages below answer; every permitted host must be one, or a test reaches an agency. */
const ANSWERED_HOSTS = new Set([
  "my.divessi.com",
  "www.naui.org",
  "www.tdisdi.com",
  "www.gue.com",
  "portal.cmas.org",
  ...PADI_HOSTS,
  "login.padi.com",
]);

/**
 * The agencies' pages, served over HTTPS on a loopback port that Chromium is
 * told each agency host resolves to (`--host-resolver-rules`).
 *
 * Not `context.route`: a tab the extension opens starts loading before
 * Playwright has attached to it, so its first request escapes interception
 * and goes to the real agency. Resolving the hosts here holds for every
 * request the browser makes, whoever makes it. The certificate is
 * self-signed, minted per test, and accepted with `--ignore-certificate-errors`.
 */
async function serveAgencyPages(pages: AgencyPages, dir: string): Promise<https.Server> {
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=agency-fakes",
    ].concat(["-keyout", key, "-out", cert]),
    { stdio: "ignore" },
  );
  const server = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    async (request, response) => {
      const url = new URL(request.url ?? "/", `https://${request.headers.host}`);
      pages.requests.push(`${request.method} ${url.href}`);
      pages.ledger.push([Date.now(), `agency:${request.method} ${redactedAddress(url.href)}`]);
      const send = (status: number, body = "", headers: Record<string, string> = {}) => {
        response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
        response.end(body);
      };
      if (url.hostname === "my.divessi.com" && url.pathname === "/online_diver_check") {
        return send(200, ssiPage(pages.ssiForm));
      }
      if (PADI_HOSTS.includes(url.hostname) && url.pathname === "/__typed") {
        pages.typedIntoSignIn.push(url.searchParams.get("box") ?? "?");
        return send(204);
      }
      if (url.hostname === "pro.padi.com" && url.pathname === "/divechek") {
        if (pages.padi === "signed-in-on-pros" || pages.padi === "expires-on-search") {
          return send(302, "", { location: "https://pros.padi.com/divechek" });
        }
        return pages.padi === "sign-in-redirect"
          ? send(302, "", { location: "https://login.padi.com/sign-in?return=%2Fdivechek" })
          : send(200, PADI_SIGN_IN);
      }
      if (url.hostname === "pros.padi.com" && url.pathname === "/divechek") {
        if (pages.padi === "expires-on-search") {
          return url.search === ""
            ? send(200, divechekPage(url, pages.padiCardNumber, pages.padiListsMore))
            : send(200, PADI_SIGN_IN);
        }
        return pages.padi === "signed-in-on-pros"
          ? send(200, divechekPage(url, pages.padiCardNumber, pages.padiListsMore))
          : send(200, PADI_SIGN_IN);
      }
      if (url.hostname === "login.padi.com") return send(200, PADI_SIGN_IN);
      if (url.hostname === "pro.padi.com" && url.pathname === "/") {
        return send(
          200,
          pages.padi === "signed-in-on-pros" ? padiStudentsPage(url, pages.record) : PADI_SIGN_IN,
        );
      }
      const lookup = LOOKUPS[url.hostname];
      if (lookup && url.pathname === lookup.path) {
        return send(200, lookupPage(url, lookup.boxes, pages.record));
      }
      return send(404, html("Not found", "<h1>Not found</h1>"));
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

/**
 * `extension/` copied with one change, the content script's match for this
 * loopback server, so the published manifest stays as it is; for an
 * outdated copy, an older version said to DiveDay; and for a site the
 * staffer turned off in Chrome, its access only optional, not granted.
 */
function stageExtension(
  sourceDir: string,
  targetDir: string,
  version: string | null,
  withheld: readonly string[],
): string {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.cpSync(sourceDir, targetDir, { recursive: true });
  const manifestPath = path.join(targetDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    content_scripts: { matches: string[] }[];
    host_permissions: string[];
    optional_host_permissions?: string[];
  };
  for (const script of manifest.content_scripts) script.matches.push("http://127.0.0.1/shop/*");
  if (withheld.length > 0) {
    manifest.host_permissions = manifest.host_permissions.filter(
      (host) => !withheld.includes(host),
    );
    manifest.optional_host_permissions = [...withheld];
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  if (version) {
    const protocolPath = path.join(targetDir, "protocol.js");
    const protocol = fs.readFileSync(protocolPath, "utf8");
    fs.writeFileSync(protocolPath, protocol.replace(/VERSION: "[^"]+"/, `VERSION: "${version}"`));
  }
  return targetDir;
}

/**
 * The full Chromium an extension needs; the fleet's headless shell cannot load one.
 *
 * Branded Google Chrome ignores `--load-extension`, so when the pinned Chromium
 * is missing and `chromiumExecutableOverride()` falls back to the system Chrome,
 * every test here would die with "browser has been closed" (a Playwright bump
 * on 2026-10-15 left a Mac on an older build and did exactly that). Refuse it
 * by name instead.
 */
function extensionCapableChromium(): string | undefined {
  const override = chromiumExecutableOverride();
  if (override?.includes("Google Chrome.app")) {
    throw new Error(
      `agency-check-extension.spec.ts loads the real extension, and the fallback browser ${override} ` +
        `is branded Google Chrome, which ignores --load-extension. Install the pinned Chromium: ` +
        `\`pnpm exec playwright install chromium\`.`,
    );
  }
  if (override) return override;
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) return undefined;
  throw new Error(
    `agency-check-extension.spec.ts loads the real extension, which needs the full Chromium, not ` +
      `the headless shell. Not found at ${bundled}. Run \`pnpm exec playwright install chromium\`.`,
  );
}

const test = base.extend<{
  agencyPages: AgencyPages;
  extensionId: string;
  /** The version the staged copy says it is; null for the published one. */
  stagedVersion: string | null;
  /** Host permissions the staged copy holds only as optional: site access turned off. */
  withheldHosts: string[];
}>({
  stagedVersion: [null, { option: true }],
  withheldHosts: [[], { option: true }],
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring pattern.
  agencyPages: async ({}, use) => {
    await use({
      ssiForm: "as-is",
      padiListsMore: false,
      padi: "sign-in-form",
      padiCardNumber: "",
      record: [],
      requests: [],
      typedIntoSignIn: [],
      ledger: [],
    });
  },

  // A persistent context, the only kind Chromium loads an unpacked extension
  // into, signed in as the seeded owner and on the fleet's frozen clock.
  context: async (
    { workerBaseURL, staffStorageState, agencyPages, stagedVersion, withheldHosts },
    use,
    testInfo,
  ) => {
    const extensionDir = stageExtension(
      path.resolve(testInfo.project.testDir, "..", "extension"),
      testInfo.outputPath("extension"),
      stagedVersion,
      withheldHosts,
    );
    // A permitted host these pages do not answer would send the test to the real agency.
    for (const host of AGENCY_HOSTS) expect(ANSWERED_HOSTS, host).toContain(host);
    const executablePath = extensionCapableChromium();
    const agencies = await serveAgencyPages(agencyPages, testInfo.outputPath("agency-tls"));
    const { port } = agencies.address() as AddressInfo;
    const context = await chromium.launchPersistentContext(testInfo.outputPath("profile"), {
      channel: "chromium",
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      baseURL: workerBaseURL,
      viewport: { width: 1280, height: 720 },
      timezoneId: "America/New_York",
      args: [
        ...DETERMINISTIC_RENDERING_ARGS,
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
        `--host-resolver-rules=${AGENCY_HOSTS.map((host) => `MAP ${host} 127.0.0.1:${port}`).join(", ")}`,
        "--ignore-certificate-errors",
        // A proxy from the environment would resolve the agency hosts itself.
        "--no-proxy-server",
      ],
    });
    const state = JSON.parse(fs.readFileSync(await staffStorageState("owner"), "utf8")) as {
      cookies: Parameters<BrowserContext["addCookies"]>[0];
    };
    await context.addCookies(state.cookies);
    // The extension's worker and each tab it opens, seen from the browser's side (#2878).
    context.on("serviceworker", (sw) => {
      if (!sw.url().startsWith("chrome-extension://")) return;
      agencyPages.ledger.push([Date.now(), "worker:started"]);
      sw.on("close", () => agencyPages.ledger.push([Date.now(), "worker:closed"]));
    });
    context.on("page", (opened) => {
      agencyPages.ledger.push([Date.now(), `tab:opened ${redactedAddress(opened.url())}`]);
      opened.on("domcontentloaded", () =>
        agencyPages.ledger.push([
          Date.now(),
          `tab:domcontentloaded ${redactedAddress(opened.url())}`,
        ]),
      );
      opened.on("load", () =>
        agencyPages.ledger.push([Date.now(), `tab:load ${redactedAddress(opened.url())}`]),
      );
      opened.on("close", () => agencyPages.ledger.push([Date.now(), "tab:closed"]));
    });
    await context.addInitScript((iso) => {
      const fixed = new Date(iso).getTime();
      const RealDate = Date;
      globalThis.Date = new Proxy(RealDate, {
        construct: (target, args) => Reflect.construct(target, args.length === 0 ? [fixed] : args),
        get: (target, prop, receiver) =>
          prop === "now" ? () => fixed : Reflect.get(target, prop, receiver),
      });
    }, E2E_FROZEN_CLOCK);
    await use(context);
    await context.close();
    await new Promise((resolve) => agencies.close(resolve));
  },

  // The MV3 service worker, up: the extension loaded and its background ran.
  extensionId: async ({ context, agencyPages }, use, testInfo) => {
    const worker =
      context.serviceWorkers().find((sw) => sw.url().startsWith("chrome-extension://")) ??
      (await context.waitForEvent("serviceworker", {
        predicate: (sw) => sw.url().startsWith("chrome-extension://"),
      }));
    agencyPages.ledger.push([Date.now(), "worker:up"]);
    await use(new URL(worker.url()).host);
    if (testInfo.status === testInfo.expectedStatus) return;
    // A failed check says where it stopped: the worker's own phases (names and times only,
    // extension/background.js) beside the agency requests and tabs, on one clock (#2878).
    const current =
      context.serviceWorkers().find((sw) => sw.url().startsWith("chrome-extension://")) ?? null;
    const phases = current
      ? await current
          .evaluate(
            () =>
              (globalThis as { DiveDayCheckPhases?: [number, string][] }).DiveDayCheckPhases ?? [],
          )
          .catch(() => [] as [number, string][])
      : [];
    const events = [
      ...agencyPages.ledger,
      ...phases.map(([at, name]): [number, string] => [at, `worker:${name}`]),
      ...(current === worker ? [] : [[Date.now(), "worker:restarted"] as [number, string]]),
    ].sort(([a], [b]) => a - b);
    const start = events[0]?.[0] ?? 0;
    await testInfo.attach("extension-phases", {
      contentType: "text/plain",
      body: events.map(([at, event]) => `+${String(at - start).padStart(6)}ms ${event}`).join("\n"),
    });
  },
});

const extensionVersion = publishedManifest.version;

/** The `chrome.*` call a test makes in the extension's own worker. */
type ExtensionGlobals = {
  chrome: {
    runtime: { reload(): void };
  };
};

/** A new diver with a pending SSI card, made on the diver pages; the page is on their record after. */
async function diverWithPendingSsiCard(page: Page, prefix: string) {
  const stamp = Date.now();
  const name = `${prefix} Realext${stamp}`;
  await page.goto(`/shop/${SHOP}/divers`);
  await page.getByRole("searchbox", { name: "Search divers" }).fill(name);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await page.getByLabel("Date of birth").fill("1990-04-12");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("status")).toContainText("Diver details updated");
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText("Add certification", { exact: true }).click();
  const form = page
    .locator("form", { has: page.getByRole("button", { name: "Capture for review", exact: true }) })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption("ssi");
  await form.locator('select[name="card"]').selectOption("level:open_water");
  const cardNumber = `SSI-${stamp}`;
  await form.getByLabel("Certification number").fill(cardNumber);
  await form.getByRole("button", { name: "Capture for review", exact: true }).click();
  const cards = await openDiverFileGroup(page, "Certification records");
  await expect(cards.getByRole("button", { name: "Check with SSI" })).toBeVisible();
  return { name, cardNumber, cards };
}

/**
 * A new diver born 12 April 1990 with a pending Open Water card from this
 * agency, made on the diver pages; the page is on their record after.
 */
async function diverWithPendingCard(page: Page, agency: string, cardNumber: string) {
  const name = `${agency.toUpperCase()} Realext${Date.now()}`;
  await page.goto(`/shop/${SHOP}/divers`);
  await page.getByRole("searchbox", { name: "Search divers" }).fill(name);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await page.getByLabel("Date of birth").fill("1990-04-12");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("status")).toContainText("Diver details updated");
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText("Add certification", { exact: true }).click();
  const form = page
    .locator("form", { has: page.getByRole("button", { name: "Capture for review", exact: true }) })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption(agency);
  await form.locator('select[name="card"]').selectOption("level:open_water");
  await form.getByLabel("Certification number").fill(cardNumber);
  await form.getByRole("button", { name: "Capture for review", exact: true }).click();
  const cards = await openDiverFileGroup(page, "Certification records");
  return { name, cards };
}

/**
 * A pending PADI Open Water card on a new diver's record. The seeded demo
 * runs the PADI checks (`shops.padi_checks_enabled`), so the card offers one.
 */
async function diverWithPendingPadiCard(page: Page) {
  const cardNumber = `1506AB${String(Date.now()).slice(-4)}`;
  const { name, cards } = await diverWithPendingCard(page, "padi", cardNumber);
  await expect(cards.getByRole("button", { name: "Check with PADI" })).toBeVisible();
  return { name, cardNumber, cards };
}

test("DiveDay sees the installed extension, and settings says this browser has it", async ({
  page,
  extensionId,
}) => {
  test.setTimeout(30_000);
  expect(extensionId).toMatch(/^[a-p]{32}$/);
  await page.goto(`/shop/${SHOP}/settings#certCheck`);
  await expect(page.locator("html")).toHaveAttribute("data-diveday-cert-check", extensionVersion);
  const row = page
    .locator("details")
    .filter({ has: page.getByRole("heading", { name: "Card checks", exact: true }) });
  // Worked out when Settings loads, from the extension's own answer: nothing to press.
  await expect(row.getByText(/^Ready for SSI, NAUI, SDI, TDI, GUE, CMAS · PADI: /)).toBeVisible();
  await expect(row.getByText("Not added", { exact: true })).toHaveCount(0);
});

test("SSI opens a manual lookup and fills after the staffer reveals the form", async ({
  page,
  context,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(60_000);
  void extensionId;
  const { name, cards } = await diverWithPendingSsiCard(page, "Ada");
  const opened = context.waitForEvent("page");
  await cards.getByRole("button", { name: "Check with SSI" }).click();
  const lookup = await opened;
  await expect(cards.getByText(/Review SSI’s terms and complete the check/)).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  await expect(lookup.getByLabel("Accept terms")).not.toBeChecked();
  await expect(lookup.locator("#firstname")).toHaveValue("");
  // This is the loopback fake's checkbox, not SSI's real terms.
  await lookup.getByLabel("Accept terms").check();
  await expect(lookup.locator("#firstname")).toHaveValue("Ada");
  await expect(lookup.locator("#lastname")).toHaveValue(name.split(" ").at(-1) ?? "");
  await expect(lookup.locator("#dob")).toHaveValue("1990-04-12");
  await expect(cards.getByRole("button", { name: "Mark certified" })).toBeVisible();
  await expect(cards.getByText(/^Checked with SSI by /)).toHaveCount(0);
  expect(agencyPages.requests.filter((request) => request.includes("?"))).toEqual([]);
});

test("signed out of PADI, the check says to sign in first and types nothing into PADI's sign-in", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  const { cards } = await diverWithPendingPadiCard(page);
  const signInFirst = cards.getByText(signedOutCopy);

  // DiveChek's own address showing PADI's sign-in form.
  await cards.getByRole("button", { name: "Check with PADI" }).click();
  await expect(signInFirst).toBeVisible({ timeout: EXTENSION_REPLY_MS });
  expect(agencyPages.requests).toContain("GET https://pro.padi.com/divechek");
  expect(agencyPages.typedIntoSignIn).toEqual([]);
  expect(agencyPages.requests.filter((request) => request.startsWith("POST"))).toEqual([]);
  await expect(cards.getByText("Couldn’t read PADI’s page.")).toHaveCount(0);
  await expect(page.getByText(matchedPADICopy)).toHaveCount(0);

  // DiveChek sending the tab to PADI's sign-in on a host the extension has no permission for.
  agencyPages.padi = "sign-in-redirect";
  agencyPages.requests.length = 0;
  await page.reload();
  const reloaded = page.getByTestId("diver-file-group-certifications");
  await expect(reloaded).toHaveAttribute("open", "");
  const signInAgain = reloaded.getByText(signedOutCopy);
  await expect(signInAgain).toHaveCount(0);
  await reloaded.getByRole("button", { name: "Check with PADI" }).click();
  await expect(signInAgain).toBeVisible({ timeout: EXTENSION_REPLY_MS });
  expect(agencyPages.requests).toContain("GET https://login.padi.com/sign-in?return=%2Fdivechek");
  expect(agencyPages.typedIntoSignIn).toEqual([]);
  expect(agencyPages.requests.filter((request) => request.startsWith("POST"))).toEqual([]);
  await expect(reloaded.getByRole("button", { name: "Check with PADI" })).toBeEnabled();
});

test("signed in to PADI, DiveChek sent on to pros.padi.com is read, its Run Report pressed, and the card certified", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  agencyPages.padi = "signed-in-on-pros";
  const { name, cardNumber, cards } = await diverWithPendingPadiCard(page);
  agencyPages.padiCardNumber = cardNumber;

  await cards.getByRole("button", { name: "Check with PADI" }).click();

  const toast = page
    .getByRole("status")
    .filter({ hasText: "PADI shows this certification. Marked certified." });
  await expect(toast).toBeVisible({ timeout: EXTENSION_REPLY_MS });
  await expect(cards.getByText(/^Checked with PADI by /)).toBeVisible();
  await expect(cards.getByText(signedOutCopy)).toHaveCount(0);
  // The tab opened PADI's own host, was sent on to the other, and Run Report searched there.
  expect(agencyPages.requests).toContain("GET https://pro.padi.com/divechek");
  const [first, last] = name.split(" ");
  const searched = new URL(
    "https://pros.padi.com/divechek?" +
      new URLSearchParams({
        first_name: first ?? "",
        last_name: last ?? "",
        dob: "04/12/1990",
      }).toString(),
  );
  expect(agencyPages.requests).toContain(`GET ${searched.href}`);
  expect(agencyPages.typedIntoSignIn).toEqual([]);

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(cards.getByRole("button", { name: "Check with PADI" })).toBeVisible();
});

test("signed out of PADI between the form and its answer, the check says to sign in and certifies nothing", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  agencyPages.padi = "expires-on-search";
  const { cardNumber, cards } = await diverWithPendingPadiCard(page);
  agencyPages.padiCardNumber = cardNumber;

  await cards.getByRole("button", { name: "Check with PADI" }).click();

  await expect(cards.getByText(signedOutCopy)).toBeVisible({ timeout: EXTENSION_REPLY_MS });
  // The search was sent, and answered with PADI's sign-in, which nothing was typed into.
  expect(agencyPages.requests.some((request) => request.includes("first_name="))).toBe(true);
  expect(agencyPages.typedIntoSignIn).toEqual([]);
  await expect(page.getByText(matchedPADICopy)).toHaveCount(0);
  await expect(cards.getByText(/^Checked with PADI by /)).toHaveCount(0);
});

test("SSI cards are excluded from Check all", async ({ page, extensionId }) => {
  test.setTimeout(90_000);
  void extensionId;
  const { name: newcomer } = await diverWithPendingSsiCard(page, "Rory");
  const trip = await findTripOnBoard(page, SHOP, DEPARTURE);
  await trip.click();
  await openTripTab(page, "Trip");
  await addReturningGuest(page, newcomer);
  await expect(
    (await rosterRow(page, newcomer)).getByRole("button", { name: "Check with SSI" }),
  ).toBeVisible();
  await expect(
    (await rosterRow(page, SEEDED_DIVER)).getByRole("button", { name: "Check with SSI" }),
  ).toBeVisible();
  await showAllGuests(page);
  await expect(page.getByRole("button", { name: /^Check all/ })).toHaveCount(0);
});

test("other PADI cards shown after an automatic match remain pending until confirmed", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(60_000);
  void extensionId;
  agencyPages.padi = "signed-in-on-pros";
  agencyPages.padiListsMore = true;
  const { cards, cardNumber } = await diverWithPendingPadiCard(page);
  agencyPages.padiCardNumber = cardNumber;
  await cards.getByRole("button", { name: "Check with PADI" }).click();
  await expect(page.getByRole("status").filter({ hasText: PADI_CERTIFIED })).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  const offer = cards.getByRole("group", { name: LISTED_LEAD });
  await expect(offer.getByRole("checkbox", { name: "Enriched Air Diver" })).toBeChecked();
  await expect(offer.getByRole("checkbox", { name: "Deep Diver" })).toBeChecked();
  await offer.getByRole("checkbox", { name: "Deep Diver" }).uncheck();
  await offer.getByRole("button", { name: "Add" }).click();
  const nitrox = cards.getByRole("listitem").filter({ hasText: "PADI · Nitrox" });
  await expect(nitrox.getByText("Listed on PADI’s page.")).toBeVisible();
  await expect(nitrox.getByRole("button", { name: "Mark certified" })).toBeVisible();
  await expect(cards.getByRole("listitem").filter({ hasText: "PADI · Deep" })).toHaveCount(0);
});

test("SSI leaves a staff-edited identity untouched", async ({ page, context, extensionId }) => {
  test.setTimeout(60_000);
  void extensionId;
  const { cards } = await diverWithPendingSsiCard(page, "Cy");
  const opened = context.waitForEvent("page");
  await cards.getByRole("button", { name: "Check with SSI" }).click();
  const lookup = await opened;
  await expect(cards.getByText(/Review SSI’s terms and complete the check/)).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  await lookup.locator("#firstname").evaluate((input: HTMLInputElement) => {
    input.value = "Another";
  });
  await lookup.getByLabel("Accept terms").check();
  await expect(lookup.locator("#firstname")).toHaveValue("Another");
  await expect(lookup.locator("#lastname")).toHaveValue("");
  await expect(lookup.locator("#dob")).toHaveValue("");
});

test("SSI's page with its boxes renamed reads as a changed page, and nothing is sent", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(60_000);
  void extensionId;
  const { cards } = await diverWithPendingSsiCard(page, "Rene");
  agencyPages.ssiForm = "renamed";
  agencyPages.requests.length = 0;

  await cards.getByRole("button", { name: "Check with SSI" }).click();

  await expect(cards.getByText(ssiPageChangedCopy)).toBeVisible({
    timeout: 30_000,
  });
  expect(agencyPages.requests.filter((request) => request.includes("diver_name="))).toEqual([]);
  await expect(cards.getByText(/^Checked with SSI by /)).toHaveCount(0);
});

test("the Card checks Details run every sample lookup in the extension, read PADI's tab, and send no person", async ({
  page,
  context,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  await page.goto(`/shop/${SHOP}/settings#certCheck`);
  const row = page
    .locator("details")
    .filter({ has: page.getByRole("heading", { name: "Card checks", exact: true }) });
  await expect(row).toHaveAttribute("open", "");
  await row.getByText("Details", { exact: true }).click();
  await expect(page).toHaveURL(`/shop/${SHOP}/settings#certCheck`);
  await expect(row.getByRole("button", { name: "Run the checks" })).toBeEnabled();

  await page.getByRole("button", { name: "Run the checks" }).click();

  const samples = page.getByRole("list", { name: "Sample lookups" });
  for (const agency of ["SSI", "NAUI", "SDI", "GUE", "CMAS"]) {
    await expect(samples.getByRole("listitem").filter({ hasText: agency })).toContainText(
      "Passed",
      { timeout: 30_000 },
    );
  }
  await expect(page.getByText("No PADI tab open")).toBeVisible();
  // No agency was searched: the samples are the extension's own pages.
  expect(agencyPages.requests).toEqual([]);
  await row.getByRole("button", { name: "Send to DiveDay" }).click();
  await expect(row.getByText("Sent. Thanks.", { exact: true })).toBeVisible();

  // A signed-in Pros' Site tab is read for that alone: nothing is searched in it.
  agencyPages.padi = "signed-in-on-pros";
  const padi = makeActivitySafe(await context.newPage());
  await padi.goto("https://pros.padi.com/divechek");
  await padi.getByRole("button", { name: "Run Report" }).waitFor();
  agencyPages.requests.length = 0;
  await page.bringToFront();
  await page.getByRole("button", { name: "Run the checks" }).click();
  await expect(page.getByText("Signed in", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(agencyPages.requests.filter((request) => request.includes("first_name="))).toEqual([]);
});

/**
 * NAUI, SDI, GUE and CMAS, each against its own stand-in: the real extension
 * opens the lookup, fills the boxes that agency's form asks for, presses its
 * search and reads the record, and DiveDay certifies the card. The record
 * names the diver as typed, with the card's birth date or number and level.
 */
const AUTOMATIC = [
  {
    agency: "naui",
    button: "Check with NAUI",
    record: (name: string) => [name, "04/12/1990", "Open Water Diver"],
  },
  {
    agency: "sdi",
    button: "Check with SDI",
    record: (name: string) => [name, "04/12/1990", "Open Water Scuba Diver"],
  },
  {
    agency: "gue",
    button: "Check with GUE",
    record: (name: string, number: string) => [name, `#${number}`, "Recreational Diver 1"],
  },
  {
    agency: "cmas",
    button: "Search the CMAS portal",
    record: (name: string, number: string) => [name, number, "1-Star Diver"],
  },
] as const;

for (const lookup of AUTOMATIC) {
  test(`${lookup.agency.toUpperCase()}'s lookup is filled, searched and read, and the card certified`, async ({
    page,
    extensionId,
    agencyPages,
  }) => {
    test.setTimeout(90_000);
    void extensionId;
    const number = lookup.agency === "cmas" ? `CMAS-${Date.now()}` : String(Date.now());
    const { name, cards } = await diverWithPendingCard(page, lookup.agency, number);
    agencyPages.record = lookup.record(name, number);

    await cards.getByRole("button", { name: lookup.button }).click();

    await expect(
      page.getByRole("status").filter({ hasText: /shows this certification\. Marked certified\./ }),
    ).toBeVisible({ timeout: EXTENSION_REPLY_MS });
    // The search went to the agency's own form, with what that form asks for.
    const searched = agencyPages.requests.filter((request) => request.includes("?"));
    expect(searched).toHaveLength(1);
    if (lookup.agency === "gue") expect(searched[0]).not.toContain("first_name");
    if (lookup.agency === "cmas") expect(searched[0]).toContain(`card_number=${number}`);
  });
}

test("PADI's eLearning showing finished ticks the student's materials, read from the staffer's own sign-in", async ({
  page,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  agencyPages.padi = "signed-in-on-pros";
  const trip = await findTripOnBoard(page, SHOP, /Open Water Diver — three-day course/);
  await trip.click();
  await openTripTab(page, "Trip");
  const stamp = Date.now();
  const student = `Lena Realext${stamp}`;
  const email = `lena-${stamp}@example.com`;
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill(student);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Add to trip" }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  agencyPages.record = [student, email, "Open Water Diver Online", "Complete"];

  const row = await rosterRow(page, student);
  await row.getByRole("button", { name: "Check eLearning with PADI" }).click();

  await expect(
    page.getByRole("status").filter({ hasText: /^PADI shows the eLearning finished\./ }),
  ).toBeVisible({ timeout: EXTENSION_REPLY_MS });
  await expect(row.getByRole("button", { name: "Mark not done", exact: true })).toBeVisible();
  expect(agencyPages.requests).toContain(
    `GET https://pro.padi.com/?student_email=${encodeURIComponent(email)}`,
  );
});

test("an extension reloaded under an open page says to reload, and checks nothing", async ({
  page,
  context,
  extensionId,
  agencyPages,
}) => {
  test.setTimeout(90_000);
  void extensionId;
  const { cards } = await diverWithPendingCard(page, "naui", String(Date.now()));
  const worker = context.serviceWorkers().find((sw) => sw.url().startsWith("chrome-extension://"));
  // Chrome updating the extension: the page's content script is orphaned.
  await worker
    ?.evaluate(() => (globalThis as unknown as ExtensionGlobals).chrome.runtime.reload())
    .catch(() => {});
  agencyPages.requests.length = 0;

  await cards.getByRole("button", { name: "Check with NAUI" }).click();

  await expect(cards.getByText(/^The extension was updated\. Reload this page\./)).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  expect(agencyPages.requests).toEqual([]);
});

test.describe("an agency site Chrome keeps the extension off", () => {
  test.use({ withheldHosts: ["https://www.naui.org/*"] });

  test("Settings names it with its fix, and the card says so and searches nothing", async ({
    page,
    extensionId,
    agencyPages,
  }) => {
    test.setTimeout(90_000);
    void extensionId;
    await page.goto(`/shop/${SHOP}/settings#certCheck`);
    const row = page
      .locator("details")
      .filter({ has: page.getByRole("heading", { name: "Card checks", exact: true }) });
    await expect(row.getByText(/^Ready for SSI, SDI, TDI, GUE, CMAS · PADI: /)).toBeVisible();
    await expect(row.getByText(/^Chrome keeps the extension off NAUI’s site\./)).toBeVisible();

    const { cards } = await diverWithPendingCard(page, "naui", String(Date.now()));
    agencyPages.requests.length = 0;
    await cards.getByRole("button", { name: "Check with NAUI" }).click();
    await expect(cards.getByText(/^Chrome keeps the extension off NAUI’s site\./)).toBeVisible({
      timeout: EXTENSION_REPLY_MS,
    });
    expect(agencyPages.requests).toEqual([]);
  });
});

test.describe("a copy older than DiveDay needs", () => {
  test.use({ stagedVersion: "1.0.0" });

  test("Settings says to update it, and a card keeps the agency's link", async ({
    page,
    extensionId,
  }) => {
    test.setTimeout(60_000);
    void extensionId;
    await page.goto(`/shop/${SHOP}/settings#certCheck`);
    await expect(page.locator("html")).toHaveAttribute("data-diveday-cert-check", "1.0.0");
    await expect(page.getByText(/^Update the extension: this browser has 1\.0\.0, /)).toBeVisible();

    const { cards } = await diverWithPendingCard(page, "naui", String(Date.now()));
    await expect(cards.getByRole("link", { name: "Check with NAUI" })).toBeVisible();
    await expect(cards.getByRole("button", { name: "Check with NAUI" })).toHaveCount(0);
  });
});
