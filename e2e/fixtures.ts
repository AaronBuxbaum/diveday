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
 * Patches the `getBy*` queries on a Page to match visible elements only (see the `page` fixture).
 * A page opened outside the fixture, through `browser.newContext()`, must call this itself.
 */
export function makeActivitySafe(page: Page): Page {
  // A locator built from a locator calls Locator.prototype directly: patch the prototype too.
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

/** The staff header's Search trigger; it draws `data-hydrated="true"` once React has attached its listener. */
export const STAFF_HYDRATION_PROBE = '[aria-keyshortcuts="Meta+K Control+K"]';

/** The sidebar and tab bar stream under their own boundary; hydrated Search says nothing about them. */
export const STAFF_NAV_PROBE = "nav[data-staff-nav]";

/**
 * A page body's own mark, drawn once its effects have run: the Trip page's body hydrates after its
 * header, and its `ScrollToHash` and `FlashParams` can move the page under a click made in between.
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
 * **A click on a server-rendered staff page before React owns it is lost.** After every document
 * navigation to a staff page carrying the Search trigger, this returns once every probe is hydrated.
 * A page with no trigger (public, sign-in redirect, `waitUntil: "commit"`) is not waited on; that is
 * the opt-out `staff-nav.spec.ts` uses, and `check:e2e-hygiene` refuses a click straight after it.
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
  // Only the ordinary Trip page must render PageBodyHydrated. The pass, packet,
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
  // A nav still behind its skeleton is the clicking spec's own wait.
  await expect(
    page.locator(`${STAFF_NAV_PROBE}:not([data-hydrated="true"])`),
    `${pathname} loaded, but React never took over its section nav`,
  ).toHaveCount(0);
  await expect(
    page.locator(`${PAGE_BODY_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but React never took over its page body`,
  ).toHaveCount(0);
  // A disclosure toggled while React adopts it loses the click. Only the ones in view: a route kept
  // behind the screen (a hidden Activity) never runs its effects.
  await expect(
    page.locator(`${DISCLOSURE_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but React never took over a disclosure on it`,
  ).toHaveCount(0);
  // AddPanelFocus can scroll after the header hydrates, between a click's coordinate check and input.
  await expect(
    page.locator(`${ADD_PANEL_PROBE}:not([data-add-panel-settled]):visible`),
    `${pathname} loaded, but the add panel never settled its focus and scroll`,
  ).toHaveCount(0);
  // Opening a departure add band can scroll after other hydration probes settle.
  await expect(
    page.locator(OPEN_ADD_BAND_PROBE),
    `${pathname} loaded, but the add-booking band never settled its focus and scroll`,
  ).toHaveCount(0);
  // The settings hub picks its selected group after hydration and its rail scrolls the current row
  // in an effect; until both run, a capture shows the wrong page and a click lands on a neighbour.
  await expect(
    page.locator(`${SETTINGS_SELECTION_PROBE}:not([data-hydrated="true"]):visible`),
    `${pathname} loaded, but the settings hub never picked its selected setting`,
  ).toHaveCount(0);
  await expect(
    page.locator(`${SETTINGS_RAIL_PROBE}:not([data-rail-settled]):visible`),
    `${pathname} loaded, but the settings rail never settled on its current row`,
  ).toHaveCount(0);
}

/** The add panel streams in after the navigation's hydration check; a click inside it before its focus and scroll have run is lost. */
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
 * A test's own statement that it only **reads**: it changes no shop data (a session row from signing
 * in is fine). Descriptive only; `demoReset` still runs for every test. No check can prove it, so a
 * write added to the test later must take the tag off.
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

/** How many lines of browser activity a failure carries. See the `page` fixture. */
const ACTIVITY_LIMIT = 400;

/**
 * **A React hydration error fails the test that saw it**: React rebuilds the mismatched subtree on
 * the client, so a click can land on markup about to be thrown away. Production React reports only
 * the number: #418 mismatch, #423 error while hydrating, #425 text mismatch.
 */
export const HYDRATION_ERROR =
  /(?:Minified React error #|react\.dev\/errors\/)(?:418|423|425)\b|Hydration failed|didn't match the client/;

/** Hydration errors the suite lives with, each with its reason. The fix for a mismatch is the markup. */
export const HYDRATION_ALLOWLIST: readonly { match: RegExp; why: string }[] = [];

/** How long a failed test's page gets to answer `evaluate(() => true)`. Same bound as e2e/visual-harness.ts. */
const RENDERER_PROBE_MS = 5_000;

/**
 * True only when the page never answered a trivial evaluate within `RENDERER_PROBE_MS`; a closed
 * page or a rejected evaluate responded. The bound is driver-side: a stopped renderer fires no timers.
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
 * The clock as a fact of the test: `to` moves the worker server's clock and the page's together,
 * and `/api/test/reset` puts the server's back before the next test.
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
  // An `auto` fixture, not a `beforeEach`: a `beforeEach` in an imported module attaches only to
  // top-level tests, so specs wrapping theirs in `test.describe` would run with no reset.
  demoReset: [
    async ({ request }, use) => {
      const response = await request.post("/api/test/reset");
      // Fail here, naming the reset: `resetDemoSchedule` is a hand-ordered delete, and a new shop-scoped
      // FK missing from it throws partway and leaves a half-wrecked shop for whichever spec reads next.
      assertDemoReset(response, "demo reset failed");
      await use(undefined);
    },
    { auto: true },
  ],

  /**
   * **What the browser was doing, attached only when the test failed**: client errors and every
   * navigation and RSC fetch, to tell apart a router that never asked, a response that never came,
   * and a failure the router swallowed. Bounded, keeping the tail.
   *
   * The verdict goes first because the CI reporter prints only the first 300 characters of it.
   */
  // `getByRole`/`getByLabel`/`getByPlaceholder` are not visibility-safe against a hidden <Activity>
  // route here, whatever Next's docs say: a hidden trip page's "Name" input matched beside the
  // visible one. So all four are patched by `makeActivitySafe`; `page.locator(...)` stays unpatched
  // for a spec that must match hidden content.

  page: async ({ page }, use, testInfo) => {
    const started = Date.now();
    const since = () => Date.now() - started;
    // The origin's port changes per worker and costs window space on every line.
    const trim = (url: string) => url.replace(/^https?:\/\/[^/]+/, "");
    const entries: string[] = [];
    const record = (line: string) => {
      if (entries.length >= ACTIVITY_LIMIT) entries.shift();
      entries.push(`${String(since()).padStart(6)}ms  ${line}`);
    };
    // Keyed by the request, not its URL: two navigations to one URL are two requests.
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
        // Hoisted out of the transcript: the head is the page load, and a throw happens later.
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
    page.on("pageerror", (error) => {
      pageErrors += 1;
      lastPageError = error.message;
      record(`pageerror      ${error.message}`);
      noteHydration(error.message);
    });
    const routerTraffic = (request: Request) =>
      request.isNavigationRequest() || request.url().includes("_rsc=");
    const interesting = (request: Request) =>
      routerTraffic(request) || !request.url().includes("/_next/");
    // Prefetches are marked, not dropped, and only their start is recorded: an aborted prefetch is
    // ordinary (the real navigation supersedes it).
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
    // A server action can send its redirect headers before the response stream finishes. Records
    // neither the redirect URL nor the submitted form values.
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
    page.on("requestfailed", (request) => {
      inFlight.delete(request);
      failures += 1;
      const why = `${request.method()} ${trim(request.url())} — ${request.failure()?.errorText ?? "?"}`;
      // Every failure counts; only router traffic is named, since the sandbox blocks third-party
      // analytics on every run.
      if (routerTraffic(request)) lastFailure = why;
      record(`✗ ${why}`);
    });

    await use(makeActivitySafe(page));

    const hydrationFailed = testInfo.status === "passed" && hydrationErrors.length > 0;
    if ((testInfo.status !== testInfo.expectedStatus || hydrationFailed) && entries.length > 0) {
      // First line: is the renderer even there? A click stuck on "waiting for element to be stable" can be
      // a wedged renderer, not an app race. Only a timeout is the verdict: a rejection means it answered.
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

  // A whole seeded shop of this test's own, with `page` signed in as its owner, for a test that
  // writes state the per-test reset does not restore (ADR 20260815-per-test-private-shops).
  // Lazy: only a test that destructures it pays the mint and sign-in (~3s), inside its own timeout.
  // A file using it must not also call `signedInAsOwner()`: the two race for the cookie.
  /**
   * Pin the minted shop's identity, for a **visual capture** only: the random name and slug-derived
   * email sit in the header and dev banner. A behavioural spec leaves it null; two pinned specs collide.
   */
  privateShopSlug: [null, { option: true }],

  /**
   * Dress the minted shop in a logo, cover photo, badges, brand colour and display face, for a capture
   * or the storefront brand spec. Uploading through the form cannot work: the fleet has no media storage.
   */
  privateShopBrand: [false, { option: true }],

  /** Mint a real-shaped shop (`isDemo: false`): the first-run checklist, trial and payments rows render on it. */
  privateShopDemo: [true, { option: true }],

  /** Token-only account flows need an isolated owner, without a staff session or its prefetches. */
  privateShopSignIn: [true, { option: true }],

  /**
   * **The minted shop's state, as named facts**, written before the owner signs in; answers are on
   * `privateShop.values`. A fact that needs the signed-in browser goes through `seedFacts` in the test.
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
    // Ordering only: the reset purges the previous test's minted shop before this one mints.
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
    // Best-effort, but loud: a cascade that cannot finish leaves the shop for `purgeMintedDemoShops`,
    // which then fails every later reset on the same FK.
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

  // Pin the browser clock to the server's frozen instant at context creation, before the first
  // navigation (a `beforeEach` raced it). Browser-stamped events must not look "future" to the server.
  // Only argless `new Date()` / `Date.now()` are pinned; real timers are left alone.
  context: async ({ context, workerBaseURL }, use) => {
    // The renderer can stop producing frames while its main thread still answers `evaluate`; the
    // longest frame gap goes into a failed test's transcript.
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
      // A page can sit on a `chrome-error://` interstitial after an offline reload, and addCookies refuses
      // any non-http(s) URL.
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        url = workerBaseURL;
      }
      // At the origin's root: a cookie set from a URL takes its directory as path, and a deeper stale one
      // would be sent first.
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
    // The map iframe loads straight from the browser, out of the server's no-external-HTTP flag's reach.
    // Answered with an empty page, not aborted: an aborted frame commits `chrome-error://` and its glyph
    // lands in every map capture.
    await context.route("https://www.openstreetmap.org/export/embed.html*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title></title>",
      }),
    );
    // Basemap tiles are answered with one flat sea tile, never fetched, so map captures are stable.
    for (const host of BASEMAP_TILE_HOSTS) {
      await context.route(`${host}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "image/png", body: STUB_BASEMAP_TILE }),
      );
    }
    // The route maps' reachability probes are refused, so captures draw the route alone. Later routes
    // win, so these sit after the tile catch-all. A spec that wants the map answers them on its page.
    for (const probe of [...MAP_REACHABILITY_PROBES, ...ARRIVAL_MAP_PROBES]) {
      await context.route(probe, (route) => route.abort());
    }
    // The brand display face is answered with an empty sheet: a late font is a visual flake, and with no
    // route to Google `load` never fires.
    await context.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/css", body: "" }),
    );
    await context.route("https://fonts.gstatic.com/**", (route) => route.abort());
    await use(context);
  },

  // Playwright reads fixture dependencies from the first argument's pattern, so it stays an object pattern.
  workerBaseURL: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires the destructuring pattern.
    async ({}, use, workerInfo) => {
      await use(e2eBaseURL(workerInfo.parallelIndex));
    },
    { scope: "worker" },
  ],

  baseURL: async ({ workerBaseURL }, use) => {
    await use(workerBaseURL);
  },

  // One real UI sign-in per (worker, role), lazy and memoized.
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
            // Signed out on purpose: Playwright applies the test's `use` options to `browser.newContext()`, so
            // inside a `signedInAs(...)` block `/sign-in` would redirect and the second role's sign-in hang.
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
          // A transient storage-state write failure must not fail the whole worker: evict this rejected
          // promise, but only if a retry has not already replaced it.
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

/** Start every test in the calling scope signed in as the seeded staff role, from a per-worker cached session. */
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
