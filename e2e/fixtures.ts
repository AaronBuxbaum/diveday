import path from "node:path";
import type { Page, Request } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { DEMO_SHOP_TIMEZONE } from "../src/db/seed/clock";
import { BASEMAP_TILE_HOSTS } from "../src/lib/sites/basemap";
import { ARRIVAL_MAP_PROBES, MAP_REACHABILITY_PROBES } from "../src/lib/sites/maps";
import { shopDayBounds } from "../src/lib/time/zoned";
import { BROWSER_CLOCK_COOKIE, pinBrowserClock } from "./browser-clock";
import { currentStaffStorageStateGeneration, signInAs } from "./helpers";
import { assertDemoReset } from "./reset-check";
import { E2E_FROZEN_CLOCK, e2eBaseURL } from "./servers";
import { mintOnboardFormPath } from "./setup-link";
import type { FactRequest } from "./shop-facts";

type StaffRole = keyof typeof DEV_STAFF_LOGINS;

/** A 256px tile of flat sea, the stand-in for every basemap tile in a test. */
export const STUB_BASEMAP_TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAACAElEQVR42u3TQQ0AAAjEsFOKMoQgjzcaaFIFS5bqgbciAQYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABMIAKGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAYAA4ABwABgADAAGAAMAAbAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAGUAEDgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAAGAAMAAYAAwABgADgAHAABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwABgADAAGAAOAAcAAYAAwAFwL7+QZb0ldw+0AAAAASUVORK5CYII=",
  "base64",
);

/**
 * Patches `getByText`/`getByRole`/`getByLabel`/`getByPlaceholder` on a Page
 * instance to filter to visible-only matches — see the `page` fixture below
 * for why all four need it, not just `getByText` as Next's own docs suggest.
 * The `page` fixture applies this automatically; a spec that opens a second
 * actor's page via `browser.newContext()`/`context.newPage()` (a separate
 * `Page` instance the fixture never touches) must call this on it directly,
 * e.g. `const staffPage = makeActivitySafe(await staffContext.newPage());`.
 */
export function makeActivitySafe(page: Page): Page {
  // Page-level patches do not propagate to locators created from a locator:
  // `section.getByLabel(...)` calls Locator.prototype directly. Patch the
  // prototype once per worker so every descendant query observes the same
  // visible-only contract, including the preserved hidden <Activity> trees.
  const locatorPrototype = Object.getPrototypeOf(page.locator("body")) as Record<
    PropertyKey,
    unknown
  >;
  const marker = Symbol.for("diveday.playwright.visible-locators");
  if (!locatorPrototype[marker]) {
    for (const method of ["getByText", "getByRole", "getByLabel", "getByPlaceholder"]) {
      const original = locatorPrototype[method];
      if (typeof original !== "function") continue;
      locatorPrototype[method] = function (this: object, ...args: unknown[]) {
        const locator = Reflect.apply(original, this, args) as {
          filter: (options: { visible: true }) => unknown;
        };
        return locator.filter({ visible: true });
      };
    }
    locatorPrototype[marker] = true;
  }

  const rawGetByText = page.getByText.bind(page);
  page.getByText = ((text: string | RegExp, options?: { exact?: boolean }) =>
    rawGetByText(text, options).filter({ visible: true })) as Page["getByText"];
  const rawGetByRole = page.getByRole.bind(page);
  page.getByRole = ((role: Parameters<Page["getByRole"]>[0], options?: object) =>
    rawGetByRole(role, options).filter({ visible: true })) as Page["getByRole"];
  const rawGetByLabel = page.getByLabel.bind(page);
  page.getByLabel = ((text: string | RegExp, options?: { exact?: boolean }) =>
    rawGetByLabel(text, options).filter({ visible: true })) as Page["getByLabel"];
  const rawGetByPlaceholder = page.getByPlaceholder.bind(page);
  page.getByPlaceholder = ((text: string | RegExp, options?: { exact?: boolean }) =>
    rawGetByPlaceholder(text, options).filter({ visible: true })) as Page["getByPlaceholder"];
  settleStaffHydrationAfterNavigation(page);
  return page;
}

/**
 * The staff header's Search trigger (`src/components/search/CommandPalette.tsx`),
 * in both of its variants. It is server-rendered on every `/shop/**` page and
 * draws `data-hydrated="true"` once React has attached its listener.
 */
export const STAFF_HYDRATION_PROBE = '[aria-keyshortcuts="Meta+K Control+K"]';

/**
 * The sidebar and the tab bar (`src/components/ShopSectionNav.tsx`), which
 * stream under a boundary of their own and draw `data-hydrated="true"` once
 * React has redrawn them (#2332). Hydrated Search says nothing about them.
 */
export const STAFF_NAV_PROBE = "nav[data-staff-nav]";

/**
 * A page body's own mark (`src/components/PageBodyHydrated.tsx`), drawn once
 * the body's effects have run: the Trip page's body hydrates after its header,
 * and its `ScrollToHash` and `FlashParams` moved the page under a click made
 * in between (three specs in three CI runs on PR #4674).
 */
export const PAGE_BODY_PROBE = "[data-page-body]";

/** A disclosure (`AutoOpenDetails`), which draws `data-hydrated="true"` once React owns it. */
export const DISCLOSURE_PROBE = "details[data-auto-open-details]";

/** An add panel whose own focus/scroll effect has completed, independently of the header. */
export const ADD_PANEL_PROBE = "[data-add-panel]";

/** The add-booking band whose automatic focus and scroll may follow header hydration. */
export const OPEN_ADD_BAND_PROBE =
  "#add-a-booking:has([data-open-add-band]:not([data-open-add-band-settled])):visible";

/** The settings hub's selection frame (`SettingsSelection`), which draws `data-hydrated` once it has chosen a setting. */
export const SETTINGS_SELECTION_PROBE = "[data-settings-selection-root]";

/** The settings rail's scroll box (`SettingsRail`), which draws `data-rail-settled` once the current row is in sight. */
export const SETTINGS_RAIL_PROBE = "[data-settings-rail-scroller]";

/**
 * **A click on a server-rendered staff page before React owns it is lost.** It
 * was the flake class of 2026-10-12/13 (code re-review 2026-10-13, item 15):
 * `dive-sites`, `schedule-builder`, `staffing` and `blowout` each lost a press
 * that landed mid-hydration, and each was being fixed by its own hand-written
 * wait. One wait here instead, after every navigation that loads a document:
 * when the page that loaded is a staff page carrying the Search trigger, it
 * returns only once every trigger says it is hydrated. A client navigation
 * finds the flag already drawn and costs one query; a public page, a redirect
 * to sign-in, or a `waitUntil: "commit"` that has no DOM yet has no trigger
 * and is not waited on, which is the opt-out `staff-nav.spec.ts` uses on
 * purpose. `pnpm check:e2e-hygiene`'s `pre-hydration-click` refuses a click
 * straight after that opt-out.
 */
export async function settleStaffHydration(
  page: Page,
  options: { requireTripBody?: boolean } = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(page.url());
  } catch {
    return;
  }
  const { pathname, searchParams } = url;
  if (!pathname.startsWith("/shop/")) return;
  // Only the ordinary Trip page renders PageBodyHydrated. The pass, packet,
  // and blowout replace it; a missing trip instead renders the staff 404.
  const tripPage = /^\/shop\/[^/]+\/trips\/[^/]+\/?$/.test(pathname);
  const alternate = ["pass", "print", "blowout"].some((key) => searchParams.has(key));
  if (tripPage && !alternate && options.requireTripBody !== false) {
    await expect(
      page.locator(`${PAGE_BODY_PROBE}:visible, main#staff-session-content:visible`).first(),
      `${pathname} loaded, but neither its Trip body nor its not-found page appeared`,
    ).toBeVisible();
    await expect(
      page.locator(`${PAGE_BODY_PROBE}:not([data-hydrated="true"]):visible`),
      `${pathname} loaded, but React never took over its page body`,
    ).toHaveCount(0);
  }
  const triggers = page.locator(STAFF_HYDRATION_PROBE);
  if ((await triggers.count()) === 0) return;
  await expect(
    page.locator(`${STAFF_HYDRATION_PROBE}:not([data-hydrated="true"])`),
    `${pathname} loaded, but React never took over its Search trigger`,
  ).toHaveCount(0);
  // A nav already streamed in is waited on too; one still behind its
  // skeleton is the clicking spec's own wait (`e2e/staff-nav.spec.ts`).
  await expect(
    page.locator(`${STAFF_NAV_PROBE}:not([data-hydrated="true"])`),
    `${pathname} loaded, but React never took over its section nav`,
  ).toHaveCount(0);
  await expect(
    page.locator(`${PAGE_BODY_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but React never took over its page body`,
  ).toHaveCount(0);
  // A disclosure toggled while React is still adopting it is the one place a click
  // and hydration interleave (`AutoOpenDetails`, the emergency reference's
  // contact rows, #3750): wait until each on the page is React's. Only the ones in view: a
  // route the router keeps behind the one on screen (a hidden Activity, the home's call panel
  // after a call is logged) never runs its effects and is not the page the test acts on.
  await expect(
    page.locator(`${DISCLOSURE_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but React never took over a disclosure on it`,
  ).toHaveCount(0);
  // AddPanelFocus can scroll after the header hydrates, between a click's
  // coordinate check and input (#4166). Hidden Activity panels run no effects.
  await expect(
    page.locator(`${ADD_PANEL_PROBE}:not([data-add-panel-settled]):visible`),
    `${pathname} loaded, but the add panel never settled its focus and scroll`,
  ).toHaveCount(0);
  // Opening a departure add band can scroll after other hydration probes settle.
  await expect(
    page.locator(OPEN_ADD_BAND_PROBE),
    `${pathname} loaded, but the add-booking band never settled its focus and scroll`,
  ).toHaveCount(0);
  // The settings hub is server-rendered with every group and picks the selected
  // one after hydration (`SettingsSelection`), and its rail moves the current row
  // into view in an effect of its own (`data-rail-settled`). Until both have run, the
  // page is the unselected directory and the rail's rows are still sliding: a
  // capture photographs the wrong page and a click lands on its neighbour (#3640).
  await expect(
    page.locator(`${SETTINGS_SELECTION_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but the settings hub never picked its selected setting`,
  ).toHaveCount(0);
  await expect(
    page.locator(`${SETTINGS_RAIL_PROBE}:not([data-rail-settled]):visible`),
    `${pathname} loaded, but the settings rail never settled on its current row`,
  ).toHaveCount(0);
}

/**
 * **The add panel streams in after navigation's own hydration check**, so a link inside it clicked
 * right after `goto` can land before its focus and scroll have run and be lost (the Rent-out panel's
 * "Rent to <diver>", #4914). Wait for the panel's own settle mark before clicking in it.
 */
export async function settleAddPanel(page: Page): Promise<void> {
  await expect(page.locator(`${ADD_PANEL_PROBE}:visible`)).toHaveAttribute(
    "data-add-panel-settled",
    "",
  );
}

const SETTLED = Symbol.for("diveday.playwright.settles-staff-hydration");

function settleStaffHydrationAfterNavigation(page: Page): void {
  const flags = page as unknown as Record<symbol, boolean>;
  if (flags[SETTLED]) return;
  flags[SETTLED] = true;
  for (const method of ["goto", "reload", "goBack", "goForward", "waitForURL"] as const) {
    const original = (page[method] as (...args: unknown[]) => Promise<unknown>).bind(page);
    (page as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
      const result = await original(...args);
      const options = args[method === "goto" || method === "waitForURL" ? 1 : 0] as
        | { waitUntil?: string }
        | undefined;
      await settleStaffHydration(page, { requireTripBody: options?.waitUntil !== "commit" });
      return result;
    };
  }
}

/**
 * A test's own statement that it only **reads**. The tag is descriptive
 * metadata; `demoReset` still runs for every test so read-only assertions do
 * not inherit mutations from an earlier test.
 *
 * ```ts
 * test("the schedule's filters narrow the list", { tag: READ_ONLY }, async ({ page }) => {
 * ```
 *
 * The reset exists because a test that mutates the demo shop leaks its trips
 * and bookings into every later spec's fixture (see that fixture's comment for
 * the flake it was introduced to kill). Resetting every test keeps each test's
 * seeded assertions independent of Playwright's test order.
 *
 * **This is an assertion by the author, and no check can prove it.** Writing
 * the tag is the claim; a form submit, a server action, or a demo-shop mint
 * added to that test later invalidates it, and the tag must come off. Deliberately
 * not a lint rule that greps for `.click()`/`.fill()`: half the tests wearing
 * this tag click filters, type in search boxes and open disclosures without
 * touching a row, so such a check would be wrong in both directions.
 *
 * Read-only means "changes no shop data": no booking, trip, person or setting.
 * It does not mean "writes no row" — signing in writes a session row under
 * Better Auth — so `signedInAs*` is fine under it; a session is the visitor's
 * own state, not the shop's.
 *
 * Per **test**, not per file, and that is the point of it being a tag rather
 * than the second `test` export this replaces: with a file-level import, a test
 * added underneath it months later inherited a claim nobody re-checked, silently
 * and invisibly. A tag defaults the other way — an untagged test pays the reset —
 * and it says so on the test's own line, in the runner's output, and to
 * `--grep @read-only`. Each file also carries one line in its docblock saying
 * *why* the claim holds there, so the next author meets the constraint rather
 * than discovering it.
 */
export const READ_ONLY = "@read-only";

/** A shop minted for one test alone — see the `privateShop` fixture below. */
export type PrivateShop = {
  /** The minted shop's slug, for every `/shop/<slug>/…` and `/s/<slug>/…` path. */
  slug: string;
  /** The owner `page` is signed in as. */
  ownerEmail: string;
  /** What each of `privateShopFacts` answered, keyed by the fact's name. */
  values: Record<string, unknown>;
};

/**
 * Each Playwright worker owns a private Next server + in-memory database (see
 * playwright.config.ts). A worker's base URL is derived from its parallel
 * index so its page and request fixtures always talk to that worker's own
 * server — this is what lets the suite run `fullyParallel` without one test's
 * mutation leaking into another's assertions.
 *
 * Within a worker, `demoReset` restores the shared blue-mantis fixture's
 * *schedule* before every test; a test that writes the shop's **settings**
 * takes a whole shop of its own through `privateShop` below.
 */
/** How many lines of browser activity a failure carries. See the `page` fixture. */
const ACTIVITY_LIMIT = 400;

/**
 * **A React hydration error fails the test that saw it.**
 *
 * The flake class of 2026-10-12 and -13 was a #418: a `<form>` inside a `<p>`
 * on the staffing page (`0e932c161`). React rebuilt the mismatched subtree on
 * the client, so a click now and then landed on markup that was about to be
 * thrown away, and `staffing.spec.ts:398` went red on three runs before anyone
 * found the `<p>`. The header probe above cannot see it, since the header
 * hydrates and the subtree is rebuilt afterwards. And this fixture printed the
 * console only for a test that had already failed, so every green test that
 * logged the same #418 said nothing (code review 2026-10-13, row 13).
 *
 * Production React says only the number: #418 is a hydration mismatch, #423
 * an error while hydrating that switched the root to client rendering, #425
 * text content that did not match. A development build says "Hydration
 * failed". Matched on a `console.error` or a `pageerror` on the test's `page`.
 */
export const HYDRATION_ERROR =
  /(?:Minified React error #|react\.dev\/errors\/)(?:418|423|425)\b|Hydration failed|didn't match the client/;

/**
 * Hydration errors the suite has decided to live with: each one names the
 * message it matches and why. Empty, and it should stay short: the fix for a
 * mismatch is the markup, as `0e932c161` was.
 */
export const HYDRATION_ALLOWLIST: readonly { match: RegExp; why: string }[] = [];

/** How long a failed test's page gets to answer `evaluate(() => true)`. Same bound as e2e/visual-harness.ts. */
const RENDERER_PROBE_MS = 5_000;

/**
 * True only when the page *never answered* a trivial evaluate within
 * `RENDERER_PROBE_MS`. A closed page, or an evaluate that rejects (a navigation
 * destroyed its context), is a page that responded, so neither is a wedge.
 * Page-side timers cannot fire in a renderer that stopped running the page, so
 * the bound is a driver-side race (e2e/visual-harness.ts, `probeRenderer`).
 */
async function rendererWedged(page: Page): Promise<boolean> {
  if (page.isClosed()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wedged = await Promise.race([
    page
      .evaluate(() => true)
      .then(
        () => false,
        () => false,
      ),
    new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), RENDERER_PROBE_MS);
    }),
  ]);
  clearTimeout(timer);
  return wedged;
}

/** A frame gap this long, with the page otherwise answering, is a stalled renderer, not a slow one. */
const FRAME_STALL_MS = 10_000;

/** The longest gap between animation frames this page has seen, or 0 when it cannot say. */
async function longestFrameGap(page: Page): Promise<number> {
  if (page.isClosed()) return 0;
  return page
    .evaluate(() => {
      const beat = (
        window as unknown as {
          __frameBeat?: { last: number; longest: number; now: () => number };
        }
      ).__frameBeat;
      return beat ? Math.max(beat.longest, beat.now() - beat.last) : 0;
    })
    .catch(() => 0);
}

/**
 * The clock as a fact of the test (issue #2761): `to` moves the worker server's
 * clock and the page's together, and `/api/test/reset` puts the server's back
 * before the next test, so nothing needs a `finally`. An instant is named by
 * the test, never by the harness; the default stays {@link E2E_FROZEN_CLOCK}.
 */
export type Clock = {
  /** Move to `instant`. Forward of the frozen clock only; the server refuses a step back. */
  to(instant: Date | string): Promise<void>;
  /** The last half-hour of the demo shop's day, which is where the evening reading lives. */
  toEvening(): Promise<void>;
};

export const test = base.extend<
  {
    clock: Clock;
    demoReset: undefined;
    privateShop: PrivateShop;
    onboardForm: string;
    privateShopSlug: string | null;
    privateShopBrand: boolean;
    privateShopDemo: boolean;
    privateShopSignIn: boolean;
    privateShopFacts: FactRequest[];
  },
  { workerBaseURL: string; staffStorageState: (role: StaffRole) => Promise<string> }
>({
  // Reset this worker's demo shop to the seeded fixture before every test so
  // each starts from the same baseline regardless of order. This is an `auto`
  // fixture, not a top-level `test.beforeEach`: a `beforeEach` declared in an
  // imported fixtures module only attaches to some spec files (the ones whose
  // tests sit at the file's top level), so the many specs that wrap their tests
  // in `test.describe(...)` silently ran with no reset — their trips and
  // bookings then leaked into every later spec's fixture and made the shared
  // public-schedule assertions (trips.spec) flake. An `auto` fixture runs for
  // every test that uses this `test`, describe-nested or not. It depends only
  // on `request` (an API call to the worker's own server), so parallel resets
  // never interfere; the browser clock is frozen in the `context` fixture below.
  demoReset: [
    async ({ request }, use) => {
      // Every test pays the reset, including tests tagged READ_ONLY. A test
      // that writes nothing can still inherit mutations from the previous
      // test, so READ_ONLY is descriptive metadata rather than an isolation
      // opt-out. Skipping the reset made seeded read-only assertions depend on
      // Playwright's test order and produced cross-test failures in CI.
      const response = await request.post("/api/test/reset");
      // Fail *here*, naming the reset, rather than letting the test run on a
      // half-wrecked shop. (A replay from the server's copy that cannot finish
      // rolls back and runs the real reset instead, so the failure below is
      // still the real reset's: src/features/demo/demo-reset-snapshot.ts.)
      // `resetDemoSchedule` is a hand-maintained topological
      // delete, so a new table with a shop-scoped FK that nobody added to the
      // ordering makes it throw 23503 partway: the deletes before the violation
      // have already landed, the re-seed never runs, and the shop is left
      // missing whatever the reset got to first. The status was previously
      // discarded, so that corruption surfaced as an unrelated assertion in
      // whichever spec read the wreckage next — which is how it took a
      // 25-spec-wide failure to notice the blow-out cascade's two tables were
      // missing from the ordering, and why the same bug class went unnoticed
      // once before (see the last-minute-unsubscribe comments in src/db/seed/index.ts).
      assertDemoReset(response, "demo reset failed");
      await use(undefined);
    },
    { auto: true },
  ],

  /**
   * **What the browser was doing, attached only when the test failed.**
   *
   * A pager's `Next` click succeeded on CI and the URL never changed for eight
   * seconds — on a runner where that navigation takes 70ms (issue #860). The
   * call log said the click landed and the URL did not move, and that is all
   * it could say. Three different bugs produce exactly that report:
   *
   * 1. the client router never issued a request at all,
   * 2. it issued one and the response never came,
   * 3. it issued one, the request failed, and the router swallowed the error.
   *
   * So this records the evidence that tells them apart — client-side errors,
   * and the lifecycle of every navigation and RSC fetch — and attaches it to
   * the failure. **Nothing is attached when a test passes**, so a green run is
   * byte-for-byte what it was.
   *
   * Deliberately *not* a widened timeout or a retry. `playwright.config.ts`
   * argues its budgets ("keep them tight so a broken test fails in seconds
   * instead of stalling the run") and the suite runs `retries: 0` precisely so
   * a failure of this shape gets looked at. `page.waitForURL` is not an escape
   * hatch from that either — it borrows the 15s test budget instead of the 8s
   * expect budget, which against a real 70ms is a blindfold rather than
   * headroom.
   *
   * The buffer is bounded: a long spec issues thousands of requests and an
   * unbounded transcript would be both useless to read and a memory leak
   * across a worker's tests.
   *
   * **The verdict goes first, because a CI log prints 300 characters of it.**
   * Playwright's base reporter slices a text attachment at `text.slice(0, 300)`
   * and prints that much (`playwright/lib/reporters/base.js`). The ring buffer
   * below keeps the *tail*, which is the half worth having — and the reporter
   * then prints the *head* of what survived. On this test's fifth occurrence
   * the printed window ran out at 606ms, some four seconds before the click
   * anybody wanted to see, on a page that had finished loading in 208ms. The
   * whole transcript is in the HTML report, but that is a zip behind an
   * artifact URL, and every diagnosis of this failure so far has been read out
   * of the log instead.
   *
   * So the first lines answer the three-way question outright — how many
   * requests were issued, how many failed, and what was still in flight when
   * the test gave up — and the transcript follows for whoever opens the
   * report. Case 1 is a verdict naming nothing in flight and no failure, case
   * 2 names the destination as still in flight, and case 3 names it as the
   * last failure.
   */
  // Next's docs (`preserving-ui-state.md`'s Testing section) say `getByRole`/
  // `getByLabel`/`getByPlaceholder` are already visibility-safe because they
  // query the accessibility tree, which is supposed to exclude a `display:none`
  // route React's <Activity> keeps in the DOM for instant back-navigation
  // (cacheComponents, see ADR 20260801-cache-components-e2e-activity-migration).
  // Phase 2 of that ADR's migration plan proved that claim false for this app:
  // navigating from the public schedule list (which renders
  // `LastMinuteListForm`'s "Name" input) to a trip detail page (which renders
  // its own "Name" input via `BookingPartyFields`) left both inputs reachable
  // by `getByLabel("Name")` — a real strict-mode "resolved to 2 elements"
  // failure, not a flake, confirmed by inspecting both inputs' markup against
  // the source. `getByRole` showed the same failure independently
  // (`getByRole("alert")` resolving to two alerts across a navigation). So all
  // three are patched by `makeActivitySafe`, like `getByText`, at the one fixture
  // choke point every spec already imports through, rather than trusting the
  // docs' claim per-callsite.
  // A spec that genuinely needs to match hidden content (e.g. asserting
  // `toBeHidden()`) can bypass this with `page.locator(...)`, which this
  // fixture leaves unpatched.

  page: async ({ page }, use, testInfo) => {
    const started = Date.now();
    const since = () => Date.now() - started;
    // The origin is the same two dozen characters on every line and its port
    // changes per worker, so it is pure cost against the window above.
    const trim = (url: string) => url.replace(/^https?:\/\/[^/]+/, "");
    const entries: string[] = [];
    const record = (line: string) => {
      // Keep the *tail*: whatever happened around the failure is at the end,
      // and the first thousand lines of a long spec are the setup nobody is
      // asking about.
      if (entries.length >= ACTIVITY_LIMIT) entries.shift();
      entries.push(`${String(since()).padStart(6)}ms  ${line}`);
    };
    // What the verdict is counted from. `inFlight` is keyed by the request
    // object rather than by its URL, because two navigations to one URL are
    // two requests and the second must not close the first.
    const inFlight = new Map<Request, string>();
    let requests = 0;
    let failures = 0;
    let lastFailure = "";
    let pageErrors = 0;
    let lastPageError = "";
    let consoleErrors = 0;
    const hydrationErrors: string[] = [];
    const noteHydration = (text: string) => {
      if (!HYDRATION_ERROR.test(text)) return;
      if (HYDRATION_ALLOWLIST.some((allowed) => allowed.match.test(text))) return;
      hydrationErrors.push(text);
    };
    const verdict = () => {
      const pending = [...inFlight.values()];
      return [
        `${requests} requests · ${failures} failed · ${pageErrors} pageerror · ${consoleErrors} console.error`,
        pending.length === 0
          ? "in flight when the test ended: nothing"
          : `in flight when the test ended: ${pending.slice(-2).join(" · ")}`,
        ...(lastFailure ? [`last router failure: ${lastFailure}`] : []),
        // **Hoisted out of the transcript, for the same reason the counts
        // are.** An uncaught exception is the highest-signal line this
        // fixture ever records and it is almost never in the first four —
        // the head is the page load, and a throw is what happened later. On
        // 2026-09-20 a fold test failed on CI with "1 pageerror" in the
        // verdict and the exception itself cut off, which is a count where a
        // cause was one line away.
        ...(lastPageError ? [`last pageerror: ${lastPageError}`] : []),
      ].join("\n");
    };
    // Errors only. A page's ordinary `console.log` is the app talking to its
    // own developers and would bury the one line that matters.
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      consoleErrors += 1;
      record(`console.error  ${message.text()}`);
      noteHydration(message.text());
    });
    // An uncaught exception in the client router is the leading candidate for
    // the failure above, and it is currently invisible to the report.
    page.on("pageerror", (error) => {
      pageErrors += 1;
      lastPageError = error.message;
      record(`pageerror      ${error.message}`);
      noteHydration(error.message);
    });
    // A page turn is one of these two: a document navigation, or the client
    // router's RSC fetch for the destination. Everything this fixture was
    // built to tell apart happens here.
    const routerTraffic = (request: Request) =>
      request.isNavigationRequest() || request.url().includes("_rsc=");
    const interesting = (request: Request) =>
      routerTraffic(request) || !request.url().includes("/_next/");
    // **Prefetches are marked, not dropped.** Next prefetches every link in
    // the viewport, so an unmarked transcript is forty lines of prefetch with
    // the one navigation that matters buried among them — which is what the
    // first version of this produced. They stay because a prefetch storm
    // could itself be the mechanism; they are just skimmable, and only their
    // *start* is recorded, since a prefetch aborting is ordinary (the real
    // navigation supersedes it) and would otherwise double the noise.
    const isPrefetch = (request: Request) =>
      request.headers()["next-router-prefetch"] !== undefined;
    page.on("request", (request) => {
      if (!interesting(request)) return;
      const what = `${request.method()} ${trim(request.url())}`;
      if (isPrefetch(request)) {
        record(`⋯ ${what}`);
        return;
      }
      requests += 1;
      inFlight.set(request, `${what} (started ${since()}ms)`);
      record(`→ ${what}`);
    });
    // A server action can send its redirect headers before the response stream
    // finishes. Capture that distinction for the intermittent boat refusal
    // (#4466), without recording the redirect URL or submitted form values.
    page.on("response", (response) => {
      const request = response.request();
      if (request.method() !== "POST" || !new URL(response.url()).pathname.endsWith("/boats"))
        return;
      const distressRedirect =
        response.headers()["x-action-redirect"]?.includes("notice=boat-channel-distress") === true;
      record(
        `headers POST /boats status=${response.status()} distressRedirect=${distressRedirect}`,
      );
    });
    page.on("requestfinished", (request) => {
      inFlight.delete(request);
      if (!interesting(request) || isPrefetch(request)) return;
      record(`← ${request.method()} ${trim(request.url())}`);
    });
    // The third of the three cases, and the only one that says so out loud.
    page.on("requestfailed", (request) => {
      inFlight.delete(request);
      failures += 1;
      const why = `${request.method()} ${trim(request.url())} — ${request.failure()?.errorText ?? "?"}`;
      // The *count* is every failure, because a storm of them is itself a
      // symptom. The line naming one is the router's own traffic only: the
      // sandbox blocks third-party analytics on every run, so an unfiltered
      // "last failure" would spend sixty of the three hundred characters
      // above pointing at `speed-insights/script.js` every single time.
      if (routerTraffic(request)) lastFailure = why;
      record(`✗ ${why}`);
    });

    await use(makeActivitySafe(page));

    // A test that passed while React threw its hydration away fails here,
    // naming the error, with the transcript a failure always gets.
    const hydrationFailed = testInfo.status === "passed" && hydrationErrors.length > 0;
    if ((testInfo.status !== testInfo.expectedStatus || hydrationFailed) && entries.length > 0) {
      // **First line: is the renderer even there?** A click stuck on "waiting
      // for element to be visible, enabled and stable" with nothing after it
      // reads like an app race and is not always one. On 2026-10-15 a
      // certifications.spec.ts click sat there for 55 seconds because the
      // renderer had stopped answering at all (Playwright's own failure
      // screenshot and the context close each hung ~5s) — the known Chromium
      // wedge of the visual specs, here in a functional spec that had no
      // way to say so. Only a *timeout* is the verdict: a rejection means the
      // page answered, with an error.
      const wedged = (await rendererWedged(page))
        ? `renderer: no answer to evaluate(() => true) in ${RENDERER_PROBE_MS}ms — wedged, not slow\n`
        : "";
      const frameGap = wedged ? 0 : await longestFrameGap(page);
      const stalled =
        frameGap >= FRAME_STALL_MS
          ? `renderer: no animation frame for ${Math.round(frameGap)}ms while evaluate answered — wedged, not slow\n`
          : "";
      await testInfo.attach("browser-activity", {
        body: [wedged + stalled + verdict(), "", ...entries].join("\n"),
        contentType: "text/plain",
      });
    }
    if (hydrationFailed) {
      throw new Error(
        `React hydration failed on this test's page (${hydrationErrors.length}x): ${hydrationErrors[0].slice(0, 300)}. ` +
          "The server and the client rendered different markup, so React rebuilt part of the page after the test could already click it. " +
          "Fix the markup (an element nested where HTML forbids it, a value that differs between server and client); " +
          "HYDRATION_ALLOWLIST in e2e/fixtures.ts takes a named exception.",
      );
    }
  },

  // A whole seeded shop of this test's own, with `page` signed in as its
  // owner. Ask for it when the test writes **shop-wide** state — anything the
  // per-test reset above does not restore, and so anything that would change
  // the premise of whichever spec Playwright's sharding runs next in this
  // worker (ADR 20260815-per-test-private-shops).
  //
  // The reset restores blue-mantis's *schedule*: trips, bookings, waivers, the
  // roster, the catalog, the promo codes, three `shops` columns. It does not
  // restore the shop's backup destination or its delivery history, its
  // WhatsApp sender, its media-deletion attempts, any other `shops` column, or
  // the shifts and calendar feeds of the four permanent staff. A test writing
  // one of those takes a shop of its own instead.
  //
  // Lazy, like every Playwright fixture: only a test that destructures
  // `privateShop` pays the mint (~1.5s) and the sign-in (~1.5s) — budget for
  // both with `test.setTimeout`, since test-scoped fixture setup is inside the
  // test's own timeout. Teardown drops the shop again, so the cascade delete
  // is charged to the test that asked for it rather than landing inside the
  // *next* test's 15-second budget; `demoReset`'s `purgeMintedDemoShops` is
  // still the safety net when a run dies before teardown.
  //
  // A file using this must **not** also call `signedInAsOwner()`: that seeds a
  // blue-mantis session into the same context, and the two would race for the
  // cookie.
  /**
   * Pin the minted shop's identity, for a **visual capture** and nothing else.
   *
   * `generateDemoShopIdentity` picks the shop's name and slug at random — which
   * is right for the live demo and wrong for a screenshot, because the name
   * sits in the staff header and the slug-derived owner email sits in the dev
   * banner above it. `manifest-emergency-empty` reported as changed on the very
   * next pull request for that reason alone. Set it with
   * `test.use({ privateShopSlug: "…" })` on the describe that captures.
   *
   * A behavioural spec should leave this null: a random identity is closer to
   * what a real mint does, and two specs that pinned the same slug would
   * collide.
   */
  privateShopSlug: [null, { option: true }],

  /**
   * Dress the minted shop in a **logo, a cover photo, badges, a brand colour
   * and a display face**, for a visual capture or the storefront brand spec.
   *
   * A minted shop is blank shop-wide config, and the canonical demo has a
   * cover photo and badges but no logo and no colour of its own (it wears
   * Logbook's, ADR 20261001-logbook), so no other fixture shows the settings
   * profile row with a stored logo to take back off, or a storefront in a
   * shop's own colour. Uploading through the form cannot work here: the fleet
   * configures no media storage. Set it with
   * `test.use({ privateShopBrand: true })` on the describe that needs it.
   */
  privateShopBrand: [false, { option: true }],

  /**
   * Mint a **real-shaped shop** (`isDemo: false`) instead of a visitor's
   * playground (issue #2783): the first-run checklist, orientation, trial row
   * and payments row render on it, and so can be tested and photographed. The
   * harness signs its owner in through `fixtureSignIn`. Set it with
   * `test.use({ privateShopDemo: false })`.
   */
  privateShopDemo: [true, { option: true }],

  /** Token-only account flows need an isolated owner, without a staff session or its prefetches. */
  privateShopSignIn: [true, { option: true }],

  /**
   * **The minted shop's state, as named facts** (issue #2759), written in the
   * same request that mints it, before the owner signs in; each fact's answer
   * is on `privateShop.values`. A fact that needs the signed-in browser (the
   * pending sign-in) is asked for in the test instead, through `seedFacts`.
   * Set it with `test.use({ privateShopFacts: ["backupFailed"] })`.
   */
  privateShopFacts: [[], { option: true }],

  clock: async ({ request, context, workerBaseURL }, use) => {
    const to = async (instant: Date | string) => {
      const at = new Date(instant);
      const response = await request.post("/api/test/clock", { data: { now: at.toISOString() } });
      if (!response.ok()) {
        throw new Error(
          `could not move the clock to ${at.toISOString()}: ${response.status()} ${await response.text()}`,
        );
      }
      await context.addCookies([
        { name: BROWSER_CLOCK_COOKIE, value: at.toISOString(), url: workerBaseURL },
      ]);
    };
    await use({
      to,
      toEvening: async () => {
        const { to: endOfDay } = shopDayBounds(new Date(E2E_FROZEN_CLOCK), DEMO_SHOP_TIMEZONE);
        await to(new Date(endOfDay.getTime() - 30 * 60 * 1000));
      },
    });
  },

  // The real signup flow, with teardown proven by its test-owned setup link.
  // Fixed visual slugs can repeat without ever deleting a shop by name.
  onboardForm: async ({ demoReset, page, request }, use) => {
    void demoReset;
    const path = await mintOnboardFormPath(page);
    const setupToken = new URL(path, "http://localhost").searchParams.get("setup");
    await use(path);
    const response = await request.delete("/api/test/shop", { data: { setupToken } });
    if (!response.ok()) throw new Error(`onboarding fixture teardown failed: ${response.status()}`);
  },

  privateShop: async (
    {
      demoReset,
      request,
      page,
      privateShopSlug,
      privateShopBrand,
      privateShopDemo,
      privateShopSignIn,
      privateShopFacts,
    },
    use,
  ) => {
    // Named only for ordering: the reset purges the *previous* test's minted
    // shop, and it has to have run before this one mints its replacement.
    void demoReset;
    const mint = {
      ...(privateShopSlug ? { slug: privateShopSlug } : {}),
      ...(privateShopBrand ? { brand: true } : {}),
      ...(privateShopDemo ? {} : { demo: false }),
    };
    const response = await request.post("/api/test/shop", {
      data: { mint, facts: privateShopFacts },
    });
    if (!response.ok()) {
      throw new Error(
        `private shop mint failed: POST /api/test/shop returned ` +
          `${response.status()}. Body: ${await response.text()}`,
      );
    }
    const minted = (await response.json()) as {
      slug: string;
      ownerEmail: string;
      password: string;
      values: Record<string, unknown>;
    };
    if (privateShopSignIn) {
      await signInAs(page, { email: minted.ownerEmail, password: minted.password });
    }
    await use({ slug: minted.slug, ownerEmail: minted.ownerEmail, values: minted.values });
    // Best-effort: a teardown failure must not turn a passing test red. But it
    // says so here: a cascade that cannot finish leaves the minted shop for
    // `purgeMintedDemoShops`, which then 500s every later reset on the same FK
    // and turns a whole shard red far from the spec that left the rows.
    const teardownUrl = `/api/test/shop?slug=${encodeURIComponent(minted.slug)}`;
    try {
      const teardown = await request.delete(teardownUrl);
      if (!teardown.ok()) {
        const body = await teardown.text().catch(() => "");
        console.warn(
          `private shop teardown failed: DELETE ${teardownUrl} returned ${teardown.status()}. ${body}`,
        );
      }
    } catch (error) {
      console.warn(`private shop teardown failed: DELETE ${teardownUrl} threw. ${String(error)}`);
    }
  },

  // Pin the browser clock to the same instant the server is frozen at
  // (DIVEDAY_CLOCK, see src/lib/time/clock.ts) at context creation, so the override
  // is in place before the first navigation of every test — including the first
  // test after a `signedInAsOwner` (storageState) context, where registering it
  // in a beforeEach raced the initial navigation and let one test through on the
  // real clock. With the server render, the clock-anchored seed, and the browser
  // all on one instant, relative-time UI is stable for visual regression and
  // browser-stamped events (offline roll-call sync, signatures) never look "future" to the
  // server's frozen clock and get rejected as stale.
  //
  // Only argless `new Date()` / `Date.now()` are pinned; parsing (`new
  // Date(iso)`), every Date method, and `instanceof Date` are inherited
  // unchanged, and real timers are left alone — so event- and timer-driven UI
  // (the offline reconcile, debounced search) behaves exactly as in production.
  context: async ({ context, workerBaseURL }, use) => {
    // Frame heartbeat (#4517): the renderer can stop producing frames while its
    // main thread stays alive, so Playwright's rAF-based "stable" check waits
    // forever and a trivial `evaluate` still answers. The longest gap between
    // frames is what a failed test's transcript reports.
    await context.addInitScript(() => {
      // The browser's own frame callback and clock, taken before any test
      // installs a fake clock (`page.clock`), which replaces both and would
      // make this loop run on fake time.
      const nativeFrame = window.requestAnimationFrame.bind(window);
      const nativeNow = performance.now.bind(performance);
      const beat = { last: nativeNow(), longest: 0, now: nativeNow };
      (window as unknown as { __frameBeat: typeof beat }).__frameBeat = beat;
      const tick = () => {
        const now = nativeNow();
        beat.longest = Math.max(beat.longest, now - beat.last);
        beat.last = now;
        nativeFrame(tick);
      };
      nativeFrame(tick);
    });

    await pinBrowserClock(context, E2E_FROZEN_CLOCK);

    await context.addInitScript(() => {
      const isOfflineCookie = document.cookie
        .split("; ")
        .some((c) => c.startsWith("playwright_offline=true"));
      let offline = isOfflineCookie;
      window.addEventListener("online", () => {
        offline = false;
      });
      window.addEventListener("offline", () => {
        offline = true;
      });
      Object.defineProperty(navigator, "onLine", {
        get: () => !offline,
        configurable: true,
      });
    });

    const originalSetOffline = context.setOffline.bind(context);
    context.setOffline = async (offline: boolean) => {
      const pages = context.pages();
      let url = pages[0]?.url() || workerBaseURL;
      // A page can legitimately be sitting on a non-http(s) URL here — most
      // often a Chrome error interstitial (chrome-error://chromewebdata/)
      // left behind by a *previous* setOffline(true) + a reload that was
      // expected to fail outright (e.g. a route with no offline fallback).
      // addCookies rejects a url in any scheme but http(s) with "Invalid
      // cookie fields", so anything other than a real http(s) origin falls
      // back to the worker's own base URL instead.
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        url = workerBaseURL;
      }
      // At the origin's root, whatever page is open: a cookie set from a URL
      // takes that URL's directory as its path, so "true" set on
      // `/ready/<token>` and "false" set later from the error page's fallback
      // (path `/`) would both be sent there, the deeper one first, and the
      // page would read itself offline for good.
      await context.addCookies([
        {
          name: "playwright_offline",
          value: offline ? "true" : "false",
          url: new URL("/", url).href,
        },
      ]);
      await originalSetOffline(offline);

      for (const page of pages) {
        try {
          await page.evaluate((isOffline) => {
            window.dispatchEvent(new Event(isOffline ? "offline" : "online"));
          }, offline);
        } catch {
          // ignore failures on unprimed pages
        }
      }
    };
    // The meeting point's map on `/ready` embeds a live OpenStreetMap iframe (ArrivalMap.tsx).
    // DIVEDAY_DISABLE_EXTERNAL_HTTP keeps the *server* from waiting on a
    // third-party forecast, but that flag can't reach this request — it's the
    // browser loading the iframe directly, not our server code. Left alone,
    // an environment with restricted outbound egress can make this request
    // hang for several seconds before failing, which a plain `page.goto`
    // (default `waitUntil: "load"`) then waits out in full, risking the
    // suite's tight per-test timeout on any page a dive site map appears on.
    // Answering it here keeps every test's network footprint inside this
    // worker's own server, matching the same no-third-party-dependency
    // principle.
    //
    // **Answered with an empty page, not aborted** (pixel-craft K-511). An
    // aborted iframe navigation commits `chrome-error://chromewebdata/`, whose
    // broken-frame glyph then sat under the route drawn over the map, and
    // every visual capture with a map baselined that failure state. An empty
    // document is a blank frame, the way the map reads before it loads.
    //
    // A frame that commits a real document should also retire one cause of a
    // hang, though nothing has proven it. Playwright only fires the main
    // frame's `networkidle` once *every* child frame reports idle, and on CI
    // runs 32439332010, 32440808953 and 32441820119 the aborted frame's error
    // page cost the since-removed `e2e/a11y.spec.ts` its entire test budget three times over on
    // `/ready`, whose shop-location map is the page's only child frame — 112
    // seconds during which the page requested nothing whatsoever. It never
    // reproduced on macOS. The rule it taught stands whatever answers the
    // frame: wait for something the destination page renders (`pnpm
    // check:e2e-hygiene` refuses the alternative), never for the network to go
    // quiet.
    await context.route("https://www.openstreetmap.org/export/embed.html*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title></title>",
      }),
    );
    // **Basemap tiles are answered here, never fetched** (#2930). Every
    // Leaflet map draws on the shared basemap (src/lib/sites/basemap.ts); a live
    // tile is a capture that changes when the provider re-renders a coast, a
    // keyed provider's watermark when CI has no key, and a request that leaves
    // this worker. One flat sea tile stands in for all of them, so a map
    // capture shows its pins, shop and cards over water, and the same water on
    // every run.
    for (const host of BASEMAP_TILE_HOSTS) {
      await context.route(`${host}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "image/png", body: STUB_BASEMAP_TILE }),
      );
    }
    // The route maps' reachability reads (`MAP_REACHABILITY_PROBES` and
    // `ARRIVAL_MAP_PROBES`, src/lib/sites/maps.ts) are refused, so every capture
    // draws the route alone over the panel, the way it reads where the map
    // cannot load. Later routes win, so these sit after the tile catch-all
    // above. A spec that wants the map answers them on its page
    // (e2e/dive-site-pages.spec.ts).
    for (const probe of [...MAP_REACHABILITY_PROBES, ...ARRIVAL_MAP_PROBES]) {
      await context.route(probe, (route) => route.abort());
    }
    // The storefront's brand display face is a Google Fonts stylesheet (see
    // src/lib/shop-setup/brand.ts). Answering it with an empty sheet keeps every capture
    // on the same fallback face wherever the fleet runs — a font that arrives
    // some milliseconds after paint is a visual flake, and on a runner with no
    // route to Google the request never resolves and `load` never fires.
    // The link tag itself is still on the page for a spec to assert.
    await context.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/css", body: "" }),
    );
    await context.route("https://fonts.gstatic.com/**", (route) => route.abort());
    await use(context);
  },

  // Playwright derives fixture dependencies from the first argument's
  // destructuring pattern, so it must stay an object pattern even though this
  // worker fixture depends on nothing but its worker index.
  workerBaseURL: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring pattern.
    async ({}, use, workerInfo) => {
      await use(e2eBaseURL(workerInfo.parallelIndex));
    },
    { scope: "worker" },
  ],

  // Point the built-in page/request fixtures at this worker's own server.
  baseURL: async ({ workerBaseURL }, use) => {
    await use(workerBaseURL);
  },

  // One real UI sign-in per (worker, role) pair — lazy and memoized, so a
  // worker that only ever needs "owner" still only pays for "owner". This
  // was the single largest cost in the suite before the owner case alone was
  // cached (~27 sign-ins at ~2s each); role-permissions.spec.ts's three
  // tests each doing their own live sign-in for a different role was the
  // same cost multiplied across roles instead of just tests. auth.spec.ts
  // still exercises the live sign-in/sign-out flow.
  staffStorageState: [
    async ({ workerBaseURL, browser }, use, workerInfo) => {
      const cache = new Map<StaffRole, Promise<string>>();
      let cacheGeneration = currentStaffStorageStateGeneration();
      const resolve = (role: StaffRole): Promise<string> => {
        const generation = currentStaffStorageStateGeneration();
        if (generation !== cacheGeneration) {
          cache.clear();
          cacheGeneration = generation;
        }
        let cached = cache.get(role);
        if (!cached) {
          cached = (async () => {
            const statePath = path.join(
              workerInfo.project.outputDir,
              `.${role}-session-${workerInfo.parallelIndex}.json`,
            );
            // **Signed out on purpose.** Playwright applies the test's own
            // `use` options to every `browser.newContext()` in it, so inside a
            // `signedInAs(...)` block this context opened already signed in as
            // that role: `/sign-in` redirected to /shop, the Email field never
            // rendered, and the sign-in for a *second* role waited out the
            // test (found writing the intro-ratio staffing spec, issue #1676).
            // It only ever worked when an earlier test had cached the role.
            const context = await browser.newContext({
              baseURL: workerBaseURL,
              storageState: { cookies: [], origins: [] },
            });
            try {
              const page = await context.newPage();
              await signInAs(page, DEV_STAFF_LOGINS[role]);
              await context.storageState({ path: statePath });
              return statePath;
            } finally {
              await context.close();
            }
          })();
          cache.set(role, cached);
          // A transient storage-state write failure (for example, another
          // Playwright run clearing the shared output directory) must not turn
          // into a permanent worker-wide failure. Keep a successful session,
          // but evict this exact rejected promise so the next staff test can
          // sign in again. The identity check prevents an older failure from
          // deleting a retry that has already replaced it.
          void cached.catch(() => {
            if (cache.get(role) === cached) cache.delete(role);
          });
        }
        return cached;
      };
      await use(resolve);
    },
    { scope: "worker" },
  ],
});

/**
 * Start every test in the calling scope (file or describe block) signed in as
 * the given seeded staff role, via a per-worker saved session cached the
 * first time that role is requested. Tests that must begin signed out
 * (public flows, auth itself, or a flow that specifically exercises signing
 * in) simply don't call this.
 */
export function signedInAs(role: StaffRole) {
  test.use({
    storageState: async ({ staffStorageState }, use) => {
      await use(await staffStorageState(role));
    },
  });
}

export function signedInAsOwner() {
  signedInAs("owner");
}

export { expect };
