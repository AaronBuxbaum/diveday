import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type Browser,
  type BrowserContext,
  errors,
  type Locator,
  type Page,
} from "@playwright/test";
import sharp from "sharp";
import { requireFreshBuild } from "../scripts/e2e-build-evidence.mjs";
import {
  captureBuildBoundary,
  matchesRoute,
  writeCaptureEvidence,
} from "../scripts/visual-evidence.mjs";
import { visualSpecs } from "../scripts/visual-specs.mjs";
import { REVEAL_MARKER_ATTRIBUTE, REVEAL_READY_ATTRIBUTE } from "../src/components/MarketingReveal";
import { DIVE_SITE_TEMPLATES } from "../src/content/dive-site-templates";
import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { OFFLINE_MANIFEST_PENDING_GRACE_MS } from "../src/features/boarding/offline";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import {
  OFFLINE_MANIFEST_AGING_MS,
  OFFLINE_MANIFEST_RECORD_VERSION,
} from "../src/lib/boarding/offline-manifests";
import { expect, makeActivitySafe, test } from "./fixtures";
import {
  choosePartySize,
  offlineCopySaved,
  openTripFromBoard,
  openTripTab,
  seededTripId,
} from "./helpers";
import { assertPrintInk } from "./print-ink";
import { capturePrintPdfs } from "./print-pdf";
import { E2E_FROZEN_CLOCK } from "./servers";
import { ignoreShutterViewport } from "./shutter-viewport";
import { auditInitialPaint, INITIAL_PAINT_FALLBACK } from "./visual-audit-initial-paint";
import { clientFillsSettled } from "./visual-client-fills";
import { PHONE_VIEWPORT, schemeViewports, VIEWPORTS } from "./visual-viewports";

export { PHONE_VIEWPORT, VIEWPORTS } from "./visual-viewports";

export const staffCopy = staffTranslator("en-US");
export const diverCopy = diverTranslator("en-US");
export const CATALOG_MAP_SITE_COUNT = DIVE_SITE_TEMPLATES.filter(
  ({ briefing }) => briefing.forecastLatitude != null && briefing.forecastLongitude != null,
).length;

/** Start before navigation or a roster mutation; a saved copy alone is not live trust. */
export async function liveRosterConfirmation(
  page: Page,
  scope?: { tripId: string; checkpoint: string },
  locale = "en-US",
) {
  await page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "POST" &&
      response.status() === 204 &&
      (scope
        ? new URL(response.url()).pathname ===
            `/api/offline-manifests/${scope.tripId}/roster-confirmation` &&
          request.postDataJSON().checkpoint === scope.checkpoint
        : response.url().endsWith("/roster-confirmation"))
    );
  });
  await expect(
    page.getByText(staffTranslator(locale)("manifest.rosterUnconfirmed"), { exact: true }),
  ).toHaveCount(0);
}

export async function expectOverviewMapSites(page: Page, count: number) {
  await expect
    .poll(() =>
      page.locator(".leaflet-container").evaluate((map) => {
        const bounds = map.getBoundingClientRect();
        const targets = [
          ...map.querySelectorAll(".leaflet-site-marker button, button.leaflet-site-cluster"),
        ];
        return {
          sites: targets.reduce(
            (sum, target) =>
              sum + (target.matches(".leaflet-site-cluster") ? Number(target.textContent) : 1),
            0,
          ),
          clipped: targets.flatMap((target) => {
            const rect = target.getBoundingClientRect();
            return rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= bounds.left &&
              rect.top >= bounds.top &&
              rect.right <= bounds.right &&
              rect.bottom <= bounds.bottom
              ? []
              : [target.getAttribute("aria-label")];
          }),
        };
      }),
    )
    .toEqual({ sites: count, clipped: [] });
}

export async function expectPopupInMap(page: Page, popup: Locator) {
  await expect
    .poll(async () => {
      const card = await popup.boundingBox();
      const map = await page.locator(".leaflet-container").boundingBox();
      if (!card || !map) return Number.NEGATIVE_INFINITY;
      return Math.min(
        card.x - map.x,
        card.y - map.y,
        map.x + map.width - card.x - card.width,
        map.y + map.height - card.y - card.height,
      );
    })
    .toBeGreaterThanOrEqual(0);
}

export async function waitForSiteMap(page: Page) {
  // The server heading can precede both lazy imports: pins prove the data effect ran, controls that
  // Leaflet initialized.
  const map = page.locator(".leaflet-container");
  await map.locator(".leaflet-site-marker button, button.leaflet-site-cluster").first().waitFor();
  await map.locator(".leaflet-control-zoom-in").waitFor();
  await map.locator(".leaflet-control-attribution").waitFor();
}

export async function openStandaloneLibraryMapPin(page: Page) {
  const pin = page.locator(".leaflet-site-marker button").first();
  const savedZoom = () =>
    page.evaluate(() => {
      const key = Object.keys(sessionStorage).find(
        (candidate) => candidate.startsWith("diveday:map:") && candidate.endsWith(":library"),
      );
      return key ? Number(JSON.parse(sessionStorage.getItem(key) ?? "null")?.zoom ?? -1) : -1;
    });
  // A group can contain closer subgroups: drill in until each click finishes at a higher zoom.
  for (let level = 0; level < 19; level += 1) {
    if ((await pin.count()) > 0) return pin;
    // -1 before the first drill-in: the untouched overview keeps no camera.
    const previousZoom = await savedZoom();
    if (level > 0) expect(previousZoom).toBeGreaterThanOrEqual(0);
    await page.locator(".leaflet-site-cluster").first().click();
    await expect.poll(savedZoom).toBeGreaterThan(previousZoom);
  }
  throw new Error("No individual library site appeared after drilling into its clusters");
}

export async function waitForSiteLibrary(page: Page) {
  await page.getByRole("heading", { level: 1, name: "Dive sites" }).waitFor();
  // The ledger and its final catalog-count link can finish before the lazy map.
  await page.getByRole("link", { name: "Molasses Reef", exact: true }).waitFor();
  await page.getByRole("link", { name: "DiveDay catalog", exact: true }).waitFor();
  await waitForSiteMap(page);
}

/** The saved-copy line appears only after the ready worker confirms its snapshot. */
export async function waitForReadyPageSaved(page: Page) {
  await expect(
    page.getByRole("button", { name: diverCopy("ready.offlineRemove"), exact: true }),
  ).toBeVisible();
}

/**
 * Visual regression captures: one `capture()` per surface, light at phone and desktop, dark at
 * desktop (`DARK_VIEWPORTS`), plus `TABLET_SURFACES`; reg-suit compares the PNGs against the parent
 * commit's baseline (ADR 20260729-reg-suit-visual-regression), so a pixel change is a report diff,
 * never a failed test.
 *
 * **One surface, one `test()`**: a failed readiness wait stops the test, so a tour of surfaces lost
 * every capture after the broken one. **Capture names must never change**: the baseline is keyed by
 * image name, and a rename orphans it.
 *
 * Nothing is masked: the clock is frozen on server and browser instead. Every capture waits for its
 * surface to have rendered (a heading, or a control a Client Component renders once mounted) before
 * `capture()`, which then paints the whole document and settles fonts, images and animations.
 */

const TABLET_VIEWPORT = { width: 820, height: 1180 } as const;

/**
 * The capture names that get `TABLET_VIEWPORT` as a third width, in light only: the surfaces a shop
 * runs on a tablet. Each costs one more screenshot a run; the loop below refuses a name no capture uses.
 */
const TABLET_SURFACES: ReadonlySet<string> = new Set([
  "departure-details-panel",
  "manifest-device-body-53",
  "manifest-warnings-device-body-53",
  "install-entry-device-body-53",
  "staff-navigation-device-body-53",
  "settings-editor-device-body-53",
  "today-home-screen-install-safari",
  "today-home-screen-install-native",
  "trip-desk",
  "manifest",
  "schedule-builder",
  "prep",
  "departure-log",
  "departure-log-every-checkpoint",
  "staff-navigation-spanish-es-ES",
]);

/** A name in `TABLET_SURFACES` that no `capture()` uses would photograph nothing and fail nothing. */
const VISUAL_SPEC_TEXT = visualSpecs()
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");
for (const name of TABLET_SURFACES) {
  const captureName = name.endsWith("-es-ES") ? name.slice(0, -6) : name;
  if (!VISUAL_SPEC_TEXT.includes(`capture(page, "${captureName}"`)) {
    throw new Error(
      `TABLET_SURFACES names "${name}", which no capture() call uses — it would ` +
        "silently photograph nothing. Fix the name or drop it from the set.",
    );
  }
}

/**
 * Force Chromium to paint the whole document, then settle fonts and images, before a `fullPage`
 * screenshot. A tall page can come back unpainted below the first screenful, and an element wait does
 * not prevent it (Playwright counts an off-screen node visible): scrolling through in viewport steps
 * makes the compositor rasterize every band.
 *
 * Images are awaited after the scroll, because a lazy image does not fetch until scrolled to, and in
 * a loop, because a resize can make `srcset` pick another candidate. Every wait is bounded and
 * warns: a broken `src` leaves a capture slightly wrong, never a hang.
 */
/**
 * Every wait below is bounded, because `requestAnimationFrame` is not a promise the page owes you: a
 * renderer that stops producing frames would hang `page.evaluate`, which has no timeout of its own.
 * A band whose frame never arrived may be captured blank, which triage reads at a glance; the count
 * is warned to the log.
 */
const FRAME_WAIT_MS = 500;
const SCROLL_BUDGET_MS = 20_000;
const FONTS_WAIT_MS = 5_000;
type FontSettleResult = "ready" | "timed-out" | "renderer-stalled";
/**
 * The one class that can make a surface photograph as nothing: `opacity: 0` in its base style,
 * visible only through its reveal animation's fill. `.marketing-hero-motion` is not here: its
 * inactive state is the visible one.
 */
const PENDING_REVEAL_SELECTOR = ".marketing-reveal-pending";
// Budget for the whole image pass, not per image: a cold image generation on a loaded runner.
const IMAGE_SETTLE_MS = 15_000;
// Every finite animation is a Reef entrance, at most 600ms (ADR 20260904-reef-all-the-way-down):
// a bound on a wait that should already be over.
const ANIMATION_WAIT_MS = 3_000;

/**
 * The bounds above are page-side, and a page-side bound cannot fire in a renderer that has stopped
 * running the page. So the outer `page.evaluate` gets a driver-side bound too: a stall shoots
 * anyway and warns, where a hang would fail the shard and lose every other surface's comparison.
 * On a stall the page is asked one trivial question, to tell a wedged renderer from a leaked promise.
 */
const PAGE_SIDE_BUDGET_MS = SCROLL_BUDGET_MS + IMAGE_SETTLE_MS + 4 * FRAME_WAIT_MS;
/** Protocol round-trips and a contended runner's scheduling, not page work. */
const PROTOCOL_SLACK_MS = 5_000;
const PAINT_STALL_MS = PAGE_SIDE_BUDGET_MS + PROTOCOL_SLACK_MS;
const ANIMATION_STALL_MS = ANIMATION_WAIT_MS + PROTOCOL_SLACK_MS;
/** The pending-reveal tripwire is one `querySelectorAll`, so protocol slack is its whole budget. */
const TRIPWIRE_STALL_MS = PROTOCOL_SLACK_MS;
/** How long the is-the-renderer-alive probe gets to answer after a stall. */
const RENDERER_PROBE_MS = 5_000;
/** Closing an unresponsive target is bounded by the existing probe allowance. */
const WEDGED_PAGE_CLOSE_MS = RENDERER_PROBE_MS;
/** The screenshot's own bound; Playwright's 30s default would sit outside the ceiling's derivation. */
const SCREENSHOT_TIMEOUT_MS = 15_000;
/**
 * The driver-side bound around each screenshot: Playwright's screenshot `timeout` bounds only the
 * preparation, not the protocol call, so on a wedged renderer it never fires.
 */
const SCREENSHOT_GIVE_UP_MS = SCREENSHOT_TIMEOUT_MS + PROTOCOL_SLACK_MS;

/**
 * The per-test ceiling for a plain navigate-and-shoot surface, derived as the sum of every bounded
 * wait under it, so widening a budget below moves it too. It only ever bounds a failure: a test that
 * does more than shoot one surface raises its own budget and says why at its site.
 */
const PAINT_BUDGET_MS =
  PAINT_STALL_MS + FONTS_WAIT_MS + PROTOCOL_SLACK_MS + ANIMATION_STALL_MS + TRIPWIRE_STALL_MS;
/**
 * The bounded waits that each pay one `RENDERER_PROBE_MS` diagnostic once they have given up:
 * scroll and image settle, font settle, animation settle, the tripwire, and the screenshot. Per
 * viewport, because a fully wedged capture pays one per wait per viewport.
 */
const STALL_PROBES_PER_VIEWPORT = 5;
const STALL_PROBE_BUDGET_MS = RENDERER_PROBE_MS * STALL_PROBES_PER_VIEWPORT * VIEWPORTS.length;
/** The viewport resizes and the navigation that preceded them. */
const CAPTURE_OVERHEAD_MS = 10_000;
export const SURFACE_TIMEOUT_MS =
  (PAINT_BUDGET_MS + SCREENSHOT_GIVE_UP_MS) * VIEWPORTS.length +
  STALL_PROBE_BUDGET_MS +
  CAPTURE_OVERHEAD_MS;

/**
 * **The pixel probe** (`scripts/pixel-probe/`): with `PIXEL_PROBE=1`, `capture()` measures every
 * light-scheme surface after each screenshot and writes candidates to `e2e/pixel-probe/`, never under
 * `e2e/screenshots/`. Unset, nothing below runs or is imported. Its budget is the sum of the bounds
 * the probe honours, so a slow probe degrades to a `skipped` record.
 */
const PIXEL_PROBE = process.env.PIXEL_PROBE === "1";
/** One `collectGeometry` walk of the document. */
const PROBE_COLLECT_MS = 15_000;
/** Any one protocol step: a forced state, a measure, a resize settle. */
const PROBE_CALL_MS = 5_000;
/** The desktop state pass starts no new element after this. */
const PROBE_STATES_MS = 45_000;
/** The focus-ring pass at the other widths starts no new element after this. */
const PROBE_RINGS_MS = 10_000;
/** One clipped screenshot of a forced state. */
const PROBE_SHOT_MS = 10_000;
/** Decoding the capture, cutting crops, writing JSON — node-side work. */
const PROBE_WRITE_MS = 10_000;
/** An element already in flight at a deadline: its forces, measures and shots. */
const PROBE_OVERRUN_MS = 8 * PROBE_CALL_MS + 3 * PROBE_SHOT_MS;
const PROBE_SWEEP_WIDTHS = 4;
const PROBE_VIEWPORT_MS =
  PROBE_COLLECT_MS + PROBE_RINGS_MS + PROBE_OVERRUN_MS + PROBE_WRITE_MS + RENDERER_PROBE_MS;
const PROBE_SWEEP_MS = PROBE_CALL_MS + PROBE_COLLECT_MS + PROBE_WRITE_MS + RENDERER_PROBE_MS;
function probeBudgetMs(viewportCount: number): number {
  return (
    viewportCount * PROBE_VIEWPORT_MS +
    PROBE_STATES_MS +
    PROBE_OVERRUN_MS +
    PROBE_SWEEP_WIDTHS * PROBE_SWEEP_MS
  );
}
/** Control signatures this worker has already photographed for the state atlas. */
const PROBE_ATLAS_SEEN = new Set<string>();
let pixelProbe: Promise<typeof import("../scripts/pixel-probe/probe.mjs")> | undefined;

function probeContext(page: Page, capture: string, scheme: "light" | "dark", width: number) {
  return {
    capture,
    scheme,
    width,
    states: width === VIEWPORTS[1].width,
    targets: width === VIEWPORTS[0].width || width === TABLET_VIEWPORT.width,
    titlePath: test.info().titlePath,
    testFile: test.info().file,
    // The spec that registered the test: `titlePath[0]`, relative to `testDir`.
    entryFile: `e2e/${test.info().titlePath[0]}`,
    exhaustiveAudit: process.env.VISUAL_EXHAUSTIVE_AUDIT === "1",
    initialPaintAudit: process.env.VISUAL_AUDIT_INITIAL_PAINT === "1",
    atlasSeen: PROBE_ATLAS_SEEN,
    atlasRun: process.env.PIXEL_PROBE_RUN_ID ?? "",
    bound: <T>(what: string, ms: number, work: Promise<T>, degraded: T) =>
      withRendererBound(page, what, ms, work, degraded),
    budgets: {
      collectMs: PROBE_COLLECT_MS,
      callMs: PROBE_CALL_MS,
      statesMs: PROBE_STATES_MS,
      ringsMs: PROBE_RINGS_MS,
      shotMs: PROBE_SHOT_MS,
    },
  };
}

/** A test that runs a real flow before it can shoot: the surface ceiling plus the flow. */
const FLOW_ALLOWANCE_MS = 15_000;
export const FLOW_TIMEOUT_MS = SURFACE_TIMEOUT_MS + FLOW_ALLOWANCE_MS;

/**
 * **Each step's own bound, under the test's.** Playwright leaves action and navigation timeouts at
 * 0, so a missing element waited out the whole capture ceiling. An explicit `{ timeout }` still wins.
 */
export const VISUAL_STEP_BOUNDS = { actionTimeout: 15_000, navigationTimeout: 30_000 } as const;

/** The seeded reef charter, the departure most of the staff tour hangs off. */
export const REEF_TRIP = "Two-Tank Reef — Molasses & French";

/** The demo's night charter: 7:30 PM to 11:00 PM, in the water after dark. */

/**
 * A departure far enough out for the re-entry offers: `reEntryWindowOpen` closes inside 24 hours,
 * and `REEF_TRIP` sails today.
 */
export const EASING_BACK_TRIP = "Two-Tank Reef — French Reef";

/** The seeded long-range run that only sails with six (src/db/seed/minimum-seats.ts). */
export const MINIMUM_SEATS_TRIP = "Long-Range Day — Duane & Outer Reef";

/**
 * The three cert-gate departures (`src/db/seed/cert-gates.ts`), each refusable for exactly one
 * reason. They sit off the public schedule's first page, so reaching one crawls the staff board.
 */
export const ADVANCED_CHARTER = "Advanced Drift — French Reef Wall";
export const DEEP_CHARTER = "Deep Adventure — USCGC Duane";
export const AOW_COURSE = "Advanced Open Water Diver — two-day course";

type RendererPage = Pick<Page, "close" | "evaluate" | "isClosed" | "url">;

/** Can the page answer a trivial evaluate within `RENDERER_PROBE_MS`? `false` is "wedged, not slow". */
async function probeRenderer(page: RendererPage): Promise<boolean> {
  return Promise.race([
    page
      .evaluate(() => true)
      .then(
        () => true,
        () => false,
      ),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), RENDERER_PROBE_MS)),
  ]);
}

/**
 * A page whose renderer missed the bounded probe cannot yield a capture or a
 * useful Playwright teardown screenshot. Closing its target from the browser
 * process releases the test context; the caller keeps the wedge diagnosis.
 */
async function closeWedgedPage(page: RendererPage): Promise<void> {
  if (page.isClosed()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closed = await Promise.race([
    page.close({ runBeforeUnload: false }).then(
      () => true,
      () => false,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), WEDGED_PAGE_CLOSE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!closed) {
    console.warn(
      `visual: closing the unresponsive page did not return within ${WEDGED_PAGE_CLOSE_MS}ms; ` +
        "preserving the original renderer failure.",
    );
  }
}

/**
 * Await a page-side pass, but never further than `budgetMs`. An overrun is reported and returns
 * `degraded`; a pass that throws still throws: a broken page is not a stalled one.
 */
export async function withRendererBound<T>(
  page: RendererPage,
  what: string,
  budgetMs: number,
  work: Promise<T>,
  degraded: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Both outcomes become values: the losing arm stays pending, and a later rejection at context
  // teardown would surface as an unhandled rejection in another test.
  const settled = work.then(
    (value) => ({ state: "done" as const, value }),
    (error: unknown) => ({ state: "failed" as const, error }),
  );
  const outcome = await Promise.race([
    settled,
    new Promise<{ state: "stalled" }>((resolve) => {
      timer = setTimeout(() => resolve({ state: "stalled" }), budgetMs);
    }),
  ]);
  clearTimeout(timer);
  if (outcome.state === "failed") throw outcome.error;
  if (outcome.state === "done") return outcome.value;

  const probeStart = Date.now();
  const responsive = await probeRenderer(page);
  // "wedged, not slow" is load-bearing: visual.yml greps the log for it to grant the failed captures
  // their one rerun.
  const diagnostic =
    `visual: ${what} did not return within ${budgetMs}ms at ${page.url()} — the shot may contain ` +
    "an unpainted band; check the diff for a blank stripe. The renderer " +
    (responsive
      ? `answered a trivial evaluate in ${Date.now() - probeStart}ms, so the page is alive and ` +
        "the pass itself never settled"
      : `did not answer a trivial evaluate within ${RENDERER_PROBE_MS}ms, so it is wedged, not slow`) +
    ".";
  console.warn(diagnostic);
  if (!responsive) {
    await closeWedgedPage(page);
    throw new Error(diagnostic);
  }
  return degraded;
}

async function paintWholeDocument(page: Page) {
  const {
    stalled: stalledFrames,
    unsettled: unsettledImages,
    scrolledAway,
    revealPasses,
    revealStamped,
  } = await withRendererBound(
    page,
    "the scroll-through and image settle",
    PAINT_STALL_MS,
    page.evaluate(
      async ({
        frameWaitMs,
        scrollBudgetMs,
        imageSettleMs,
        pendingRevealSelector,
        revealMarkerAttribute,
        revealReadyAttribute,
      }) => {
        let stalled = 0;
        const settle = () =>
          new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              resolve();
            };
            requestAnimationFrame(() => requestAnimationFrame(finish));
            setTimeout(() => {
              if (!done) stalled += 1;
              finish();
            }, frameWaitMs);
          });
        // Promote every image to eager first: a lazy tile the scroll sweeps past without tripping its
        // observer would be skipped as unselected below, and then load across the shutter.
        for (const image of Array.from(document.images)) image.loading = "eager";

        // Real timers: the fixture pins only argless `new Date()` / `Date.now()`.
        const deadline = performance.now() + scrollBudgetMs;
        // Re-read scrollHeight each pass: painting a band can add height. One deadline shared by the
        // corrective pass, so a second sweep cannot cost more than the budget.
        const scrollThrough = async () => {
          // Checked before the first step too: a pass entered with the budget spent must not scroll again.
          if (performance.now() >= deadline) return;
          for (let step = 0; step < 100; step += 1) {
            const y = step * window.innerHeight;
            if (y >= document.documentElement.scrollHeight) break;
            window.scrollTo(0, y);
            await settle();
            if (performance.now() > deadline) break;
          }
          if (performance.now() >= deadline) return;
          window.scrollTo(0, 0);
          await settle();
        };

        // Wait for every reveal wrapper to decide what to hide before scrolling past it: they withhold
        // below-fold chapters in a layout effect after hydration, and a sweep that wins that race leaves
        // them hidden. Bounded by the scroll deadline; a page that never stamps meets the tripwire.
        const undecided = `[${revealMarkerAttribute}]:not([${revealReadyAttribute}])`;
        while (document.querySelector(undecided) !== null && performance.now() < deadline) {
          await settle();
        }
        const revealStamped = document.querySelector(undecided) === null;
        await scrollThrough();

        const imageDeadline = performance.now() + imageSettleMs;
        const selectionOf = () =>
          Array.from(document.images)
            .map((image) => image.currentSrc)
            .join("\n");
        let unsettled = 0;
        for (;;) {
          const images = Array.from(document.images);
          // Sampled before the decode and re-read after it, so a swap during the await is caught.
          const selectionBefore = selectionOf();
          await Promise.all(
            images
              // No source selected never settles (`pending` speaks for those); complete ones decode too: bytes arrived is not a paintable frame.
              .filter((image) => image.currentSrc !== "")
              .map(
                (image): Promise<unknown> =>
                  Promise.race([
                    image.decode().catch(() => undefined),
                    new Promise((resolve) =>
                      setTimeout(resolve, Math.max(0, imageDeadline - performance.now())),
                    ),
                  ]),
              ),
          );
          const selectionStable = selectionOf() === selectionBefore;
          // Pending is `!complete` with a source selected: `complete` also covers a failed load, and an empty
          // `currentSrc` after the eager promotion means nothing is coming.
          const pending = Array.from(document.images).filter(
            (image) => !image.complete && image.currentSrc !== "",
          );
          if (pending.length === 0 && selectionStable) break;
          if (performance.now() > imageDeadline) {
            unsettled = pending.length;
            break;
          }
          await settle();
        }
        // One more frame so anything decoded above is composited before the shot.
        await settle();

        // **A section that never revealed photographs as nothing.** If hydration marked the chapters pending
        // after the sweep passed, sweep again: the observer exists now and reveals them as a reader would.
        // Counted by what they hide: a zero-area section can never meet the observer's threshold.
        const hidingSomething = () =>
          Array.from(document.querySelectorAll(pendingRevealSelector)).filter((element) => {
            const box = element.getBoundingClientRect();
            return box.width > 0 && box.height > 0;
          }).length;
        let revealPasses = 0;
        while (hidingSomething() > 0 && revealPasses < 2) {
          revealPasses += 1;
          await scrollThrough();
        }

        // **Land at the top, last**: anything awaited above is a frame in which `ScrollToHash` could scroll
        // the page, and fixed chrome paints where the stitched screenshot caught it.
        window.scrollTo(0, 0);
        await settle();
        return {
          stalled,
          unsettled,
          scrolledAway: window.scrollY !== 0,
          revealPasses,
          revealStamped,
          pendingReveals: hidingSomething(),
        };
      },
      {
        frameWaitMs: FRAME_WAIT_MS,
        scrollBudgetMs: SCROLL_BUDGET_MS,
        imageSettleMs: IMAGE_SETTLE_MS,
        pendingRevealSelector: PENDING_REVEAL_SELECTOR,
        revealMarkerAttribute: REVEAL_MARKER_ATTRIBUTE,
        revealReadyAttribute: REVEAL_READY_ATTRIBUTE,
      },
    ),
    // A stalled pass has nothing to count; `withRendererBound` has already said what happened.
    {
      stalled: 0,
      unsettled: 0,
      scrolledAway: false,
      revealPasses: 0,
      revealStamped: true,
      pendingReveals: 0,
    },
  );
  if (stalledFrames > 0) {
    console.warn(
      `visual: ${stalledFrames} frame wait(s) hit the ${FRAME_WAIT_MS}ms bound at ${page.url()} — ` +
        "a band may be captured unpainted; check the diff for a blank stripe.",
    );
  }
  if (unsettledImages > 0) {
    console.warn(
      `visual: ${unsettledImages} image(s) had not finished loading within the ` +
        `${IMAGE_SETTLE_MS}ms bound at ${page.url()} — the shot may contain a partly-loaded ` +
        "photo; check the diff for a changed image tile.",
    );
  }
  if (!revealStamped) {
    console.warn(
      `visual: ${page.url()} carries the marketing reveal but not every marker was stamped ` +
        `\`${REVEAL_READY_ATTRIBUTE}\` within the scroll budget — its sections were scrolled past ` +
        "before the page had finished deciding what to hide, which is the race of issue #1910. The " +
        "corrective sweep and the tripwire below still speak for the result; this names the cause.",
    );
  }
  if (scrolledAway) {
    console.warn(
      `visual: ${page.url()} scrolled itself away from the top three times running — the shot's ` +
        "sticky chrome may sit anywhere, which reads as a phantom diff. Find what is scrolling.",
    );
  }
  // A webfont that misses its bound refuses this shot, so fallback glyphs never become a baseline.
  // The page-side timer cannot fire if the renderer itself has stopped.
  const fonts = await settleCaptureFonts(page);
  if (fonts !== "ready") {
    throw new Error(
      `visual: capture refused at ${page.url()} because fonts were ${fonts}; ` +
        "the screenshot was not taken. Check the font requests and renderer state.",
    );
  }
  // Last, because the scroll above starts the entrance animations and a font swap can start more.
  await waitForEntranceAnimations(page);

  // **The tripwire, at the last moment there is**: anything still pending would be photographed at
  // `opacity: 0`, so this throws. Re-queried, because a late hydration can land during the settles.
  // On a stall it reads as nothing pending; `screenshotOrGiveUp` then fails the shot with the verdict.
  const stillPending = await withRendererBound(
    page,
    "the pending-reveal tripwire",
    TRIPWIRE_STALL_MS,
    page.evaluate(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        }).length,
      PENDING_REVEAL_SELECTOR,
    ),
    0,
  );
  if (stillPending > 0) {
    throw new Error(
      `visual: ${stillPending} marketing section(s) at ${page.url()} were still ` +
        `\`${PENDING_REVEAL_SELECTOR}\` after ${revealPasses + 1} scroll-through(s). They hold ` +
        "`opacity: 0` and would photograph as blank bands — see issue #1910, where exactly that " +
        "became the `product-dark-vw-390` baseline. The reveal is driven by an " +
        "IntersectionObserver that `MarketingSectionMotion` or `MarketingReveal` sets up in a layout " +
        "effect, after the page stamps every `data-marketing-reveal` marker; if this " +
        "fires, find what is keeping it from running rather than raising the pass count.",
    );
  }
}

/** Resolve font readiness without collapsing a timeout into success. */
export async function settleCaptureFonts(
  page: Page,
  waitMs = FONTS_WAIT_MS,
): Promise<FontSettleResult> {
  return withRendererBound(
    page,
    "the font settle",
    waitMs + PROTOCOL_SLACK_MS,
    page.evaluate(
      (ms) =>
        Promise.race([
          document.fonts.ready.then(() => "ready" as const),
          new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), ms)),
        ]),
      waitMs,
    ),
    "renderer-stalled",
  );
}

const visualBuild = captureBuildBoundary(requireFreshBuild);
export function installVisualBuildGuard() {
  test.beforeAll(() => visualBuild.begin());
  test.afterAll(() => visualBuild.end());
  test.beforeEach(({ context }) => context.addInitScript(ignoreShutterViewport));
  test.beforeEach(({ context }) => tileShopPhotos(context));
}

/**
 * **A shop photo is one flat tile in every capture** (H-20261023-shop-photo-tile-in): the strip's
 * JPEG decode noise kept reporting changes. `e2e/storefront-brand.spec.ts` proves the real ones load.
 */
export const SHOP_PHOTO_TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEUlEQVR42mOIrurBihgGUgIAXJNCMW/U1hoAAAAASUVORK5CYII=",
  "base64",
);
function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
const SHOP_PHOTO_PATHS = new Set(DEMO_SHOP_BRAND.shopfrontPhotoUrls.map(decodedPath));

export function isShopPhotoRequest(url: URL): boolean {
  if (url.pathname === "/_next/image") {
    const source = url.searchParams.get("url");
    return source !== null && SHOP_PHOTO_PATHS.has(decodedPath(source));
  }
  return SHOP_PHOTO_PATHS.has(decodedPath(url.pathname));
}

async function tileShopPhotos(context: BrowserContext) {
  await context.route(isShopPhotoRequest, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: SHOP_PHOTO_TILE }),
  );
}

/**
 * **A photo drawn far smaller than its file is resampled once, before the browser sees it**: a
 * source several times its box has more than one legal JPEG decode scale, and the cache state picks.
 * Every `/dive-sites/` file is answered with one photo resized to `width` as lossless PNG. `width`
 * must sit strictly inside (box/2, 2*box) of every box the page draws it into.
 */
export async function fitDiveSitePhotos(context: BrowserContext, width: number) {
  const fitted = new Map<string, Promise<Buffer>>();
  await context.route(
    (url) => decodedPath(url.pathname).startsWith("/dive-sites/"),
    async (route) => {
      const file = path.join("public", decodedPath(new URL(route.request().url()).pathname));
      let body = fitted.get(file);
      if (!body) {
        body = sharp(file).resize({ width, withoutEnlargement: true }).png().toBuffer();
        fitted.set(file, body);
      }
      await route.fulfill({ status: 200, contentType: "image/png", body: await body });
    },
  );
}

async function assertCaptureState(page: Page) {
  const build = visualBuild.current();
  if (
    process.env.VISUAL_ROUTE &&
    !matchesRoute(process.env.VISUAL_ROUTE, new URL(page.url()).pathname)
  ) {
    throw new Error(
      "Capture did not reach its declared route template; no screenshot evidence written.",
    );
  }
  if (process.env.VISUAL_EXPECT)
    await expect(page.locator(process.env.VISUAL_EXPECT)).toBeVisible();
  return build;
}

async function recordCapture(
  page: Page,
  image: string,
  build: ReturnType<typeof requireFreshBuild>,
) {
  writeCaptureEvidence({
    directory: process.env.VISUAL_EVIDENCE_DIR ?? "test-results/visual-evidence",
    image,
    build,
    viewport: page.viewportSize(),
    browser: page.context().browser()?.version(),
    title: test.info().titlePath,
    locale: await readerLanguage(page),
    contract: process.env.VISUAL_EXPECT
      ? {
          route: process.env.VISUAL_ROUTE,
          role: process.env.VISUAL_ROLE,
          fixture: process.env.VISUAL_FIXTURE,
          state: process.env.VISUAL_STATE,
          expectedVisible: process.env.VISUAL_EXPECT,
        }
      : null,
  });
}

/** Record the intended filename before capture so publication can detect a missing image. */
export function registerExpectedVisualCapture(image: string) {
  const name = path.basename(image);
  if (
    path.dirname(image) !== path.join("e2e", "screenshots") ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,179}\.png$/u.test(name)
  ) {
    throw new Error("visual capture manifest requires a safe screenshot filename");
  }

  const directory = path.join("e2e", "capture-manifest");
  mkdirSync(directory, { recursive: true });
  const manifestPath = path.join(directory, `${name}.json`);
  const info = test.info();
  const manifest = {
    version: 1,
    screenshot: name,
    testId: info.testId,
    // The test without its repeat: `--repeat-each` gives each run its own `testId`.
    identity: [info.project.name, info.file, ...info.titlePath].join(" › "),
  };
  try {
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`, { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    const previous = JSON.parse(readFileSync(manifestPath, "utf8"));
    // A repeat of the same test plans the same capture; two different tests do not. A manifest without
    // `identity` is compared by `testId`.
    const sameTest =
      typeof previous.identity === "string"
        ? previous.identity === manifest.identity
        : previous.testId === manifest.testId;
    if (
      previous.version !== manifest.version ||
      previous.screenshot !== manifest.screenshot ||
      !sameTest
    ) {
      throw new Error(`visual capture filename was planned by more than one test: ${name}`);
    }
    // The main-branch wedge retry can revisit the same test: keep the first intent.
  }
}

/**
 * What a failed `page.screenshot` throws. Playwright's own deadline can fire before the give-up race,
 * saying only "Timeout exceeded": a timeout earns the wedge probe; any other error passes through.
 */
export async function screenshotFailure(
  page: Page,
  path: string,
  error: unknown,
): Promise<unknown> {
  if (!(error instanceof errors.TimeoutError) || (await probeRenderer(page))) return error;
  await closeWedgedPage(page);
  return new Error(
    `visual: page.screenshot timed out at ${page.url()} (${path}) and the renderer did not ` +
      "answer a trivial evaluate, so it is wedged, not slow — the known, unattributed " +
      `Chromium wedge (see the debug skill's visual-capture section). ${error.message}`,
  );
}

async function screenshotOrGiveUp(page: Page, path: string) {
  const build = await assertCaptureState(page);
  registerExpectedVisualCapture(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Folded to a value, like `withRendererBound`: the losing arm must not reject at teardown.
  const shot = page
    .screenshot({
      path,
      fullPage: true,
      // Finish finite animations and pin infinite ones to their first frame: a motion caught mid-curve
      // diffs like antialiasing noise.
      animations: "disabled",
      // Bounds the preparation only; the give-up race below caps the call.
      timeout: SCREENSHOT_TIMEOUT_MS,
    })
    .then(
      () => ({ state: "done" as const }),
      (error: unknown) => ({ state: "failed" as const, error }),
    );
  const outcome = await Promise.race([
    shot,
    new Promise<{ state: "hung" }>((resolve) => {
      timer = setTimeout(() => resolve({ state: "hung" }), SCREENSHOT_GIVE_UP_MS);
    }),
  ]);
  clearTimeout(timer);
  if (outcome.state === "failed") throw await screenshotFailure(page, path, outcome.error);
  if (outcome.state === "done") {
    await recordCapture(page, path, build);
    return;
  }

  const responsive = await probeRenderer(page);
  if (!responsive) await closeWedgedPage(page);
  throw new Error(
    `visual: page.screenshot did not return within ${SCREENSHOT_GIVE_UP_MS}ms at ${page.url()} ` +
      `(${path}). The renderer ` +
      (responsive
        ? "answered a trivial evaluate, so the page is alive and the screenshot itself is stuck — " +
          "investigate; this is not the known wedge."
        : "did not answer a trivial evaluate, so it is wedged, not slow — the known, " +
          "unattributed Chromium wedge (see the debug skill's visual-capture section)."),
  );
}

/**
 * Settles every finite CSS animation before the shot, at the end of `paintWholeDocument`, whose scroll
 * starts the entrance reveals. `animations: "disabled"` alone left cards a frame from their end.
 *
 * Each is **committed and cancelled**, not just awaited: a finished `both` animation keeps its element
 * on a compositing layer that rounds edges and shadows twice until a later demotion the shutter races.
 * `commitStyles()` first carries the fill, which `.marketing-reveal-pending` needs to stay visible.
 * Infinite animations are left alone. Bounded: one that never finishes degrades to a warning.
 */
async function waitForEntranceAnimations(page: Page) {
  await withRendererBound(
    page,
    "the entrance-animation settle",
    ANIMATION_STALL_MS,
    page.evaluate(
      (ms) =>
        Promise.race([
          Promise.all(
            document
              .getAnimations()
              .filter(
                (animation) =>
                  animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
              )
              .map((animation) => animation.finished.catch(() => undefined)),
          ).then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(true), ms)),
        ]),
      ANIMATION_WAIT_MS,
    ),
    true,
  );

  await withRendererBound(
    page,
    "the entrance-animation commit",
    ANIMATION_STALL_MS,
    page.evaluate((frameMs) => {
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY) continue;
        // A scroll-driven animation is positioned, not finished: cancelling it froze the fold, and
        // `captureFolded` waited forever. Only the document timeline's end state is a time.
        if (animation.timeline !== document.timeline) continue;
        try {
          animation.commitStyles();
          animation.cancel();
        } catch {
          // A target that is not rendered, or a pseudo-element: nothing to commit.
        }
      }
      // Two frames for the demotion the cancel asked for, raced against a timeout.
      return Promise.race([
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        }),
        new Promise((resolve) => setTimeout(() => resolve(true), frameMs)),
      ]);
    }, FRAME_WAIT_MS),
    true,
  );
}

/**
 * **Every capture is shot with CSS transitions switched off, not waited out.** `animations: "disabled"`
 * reads `document.getAnimations()`, which in this Chromium does not list a transition on
 * `::details-content`; `capture()`'s own resize starts that fade, and a starved runner photographed it
 * mid-flight. Turning transitions off also snaps one in flight to its target.
 *
 * `::details-content` is named because the universal selector does not reach it. Not
 * `reducedMotion: "reduce"`, which would flip every reduced-motion branch in the app; not
 * `animation: none`, which would leave `.marketing-reveal-pending` at `opacity: 0`.
 */
const CAPTURE_TRANSITIONS_OFF = `
  *,
  *::before,
  *::after,
  *::backdrop,
  details::details-content,
  details[open]::details-content {
    transition: none !important;
  }
  /* Map markers only (#3218): the selected dive-site pin's Tailwind drop shadow
     rasterized to one of two outputs (13 pixels, max 3 colour units, on its
     lower contour) from the same build and state. Zeroing the variable it
     composes through, not \`box-shadow\`, leaves the pin's ring (\`ring-*\`),
     borders and every shadow outside the map as they are. */
  .leaflet-container *,
  .leaflet-container *::before,
  .leaflet-container *::after {
    --tw-shadow: 0 0 #0000 !important;
    --tw-shadow-colored: 0 0 #0000 !important;
  }
`;

/**
 * **Wait for a fragment-opened page to have finished scrolling itself**: the browser scrolls to the
 * fragment, then `ScrollToHash` scrolls again on mount, and a screenshot between them stitches fixed
 * chrome at the wrong offset. `ScrollToHash` stamps `data-hash-landed` on every path it returns by.
 */
export async function waitForHashLanding(page: Page) {
  await page.waitForFunction(
    () => document.documentElement.hasAttribute("data-hash-landed"),
    undefined,
    { timeout: 15_000 },
  );
}

/**
 * Runs `shoot` with {@link CAPTURE_TRANSITIONS_OFF}, then takes it out: `useExitAnimation` waits on a
 * real `transitionend` to unmount, and the test keeps running after a capture.
 */
export async function withTransitionsOff<T>(page: Page, shoot: () => Promise<T>): Promise<T> {
  const style = await page.addStyleTag({ content: CAPTURE_TRANSITIONS_OFF });
  let captureCompleted = false;
  try {
    const result = await shoot();
    captureCompleted = true;
    return result;
  } finally {
    // A failed capture's page is about to be torn down; calling into a wedged renderer can hang.
    if (captureCompleted) {
      await style.evaluate((node) => node.parentNode?.removeChild(node)).catch(() => undefined);
    }
  }
}

/**
 * **The one language other than English these baselines are rendered in**: Spanish strings run
 * longest. A constant, like `TABLET_SURFACES`, so which surfaces earn a second language is decided in
 * one place. Route coverage reads the English name, so a Spanish sibling needs no ledger row.
 */
export const SPANISH = "es-ES" as const;

/**
 * The language the page itself reports. Staff surfaces negotiate per request from `Accept-Language`;
 * the offline manifest reads `navigator.language`, since it renders with no request.
 * `test.use({ locale })` sets both.
 */
async function readerLanguage(page: Page): Promise<string> {
  return withRendererBound(
    page,
    "reading navigator.language",
    5_000,
    page.evaluate(() => navigator.language),
    "unknown",
  );
}

/**
 * **Client-filled state the server cannot draw, settled before any shot**: an editor section's
 * folded preview line (`data-preview-ready`) and the offline copy card (`data-offline-copy`).
 */
async function waitForClientFills(page: Page) {
  await page.waitForFunction(clientFillsSettled, undefined, { timeout: 15_000 });
}

export async function capture(
  page: Page,
  name: string,
  scheme: "light" | "dark",
  options: {
    locale?: typeof SPANISH;
    /** One-off audit of actual SSR fallbacks with application JavaScript off. */
    initialPaint?: true;
    /** Explicit acceptance coverage at phone width in dark, leaving the default matrix unchanged. */
    darkPhone?: true;
    /** Run after each width is set: a focus ring on a field a narrower width folds away loses its focus. */
    beforeShot?: () => Promise<void>;
    /** Runs after map resizing and document paint so transient labels remain visible. */
    beforeScreenshot?: () => Promise<void>;
  } = {},
) {
  // A second language is a second baseline, never a replacement.
  const baseline = options.locale ? `${name}-${options.locale}` : name;
  if (options.locale) {
    // A capture named for a locale the page is not read in would photograph English under a Spanish name.
    const reading = await readerLanguage(page);
    if (reading !== options.locale) {
      throw new Error(
        `capture(${name}) asked for ${options.locale} but the page reports navigator.language ` +
          `"${reading}" — the locale comes from a test.use({ locale }) block, not from here.`,
      );
    }
  }
  const baseViewport = page.viewportSize();
  // Park the pointer over nothing: Chromium recomputes `:hover` on resize and scroll, so whatever
  // lands under the last click's coordinates picks up a hover fill.
  await page.mouse.move(0, 0);
  // Never shoot the shell standing in for the page: every route prerenders its `<h1>`, so a heading wait
  // can pass while `loading.tsx`'s skeleton stands, and the public shop chrome streams behind a
  // `[data-suspense-placeholder]` band outside `<main>`.
  if (options.initialPaint) {
    await expect(page.locator(INITIAL_PAINT_FALLBACK).filter({ visible: true })).not.toHaveCount(0);
  } else {
    await page.waitForFunction(
      () =>
        !document.querySelector(
          "main .animate-pulse:not([data-live-pulse]), [data-suspense-placeholder]",
        ),
      undefined,
      {
        timeout: 15_000,
      },
    );
  }
  // The settings rail moves to the current row from an effect after paint, then marks itself.
  if (!options.initialPaint) {
    await page.waitForFunction(
      () => !document.querySelector("[data-settings-rail-scroller]:not([data-rail-settled])"),
      undefined,
      { timeout: 15_000 },
    );
    await waitForClientFills(page);
    // Today's arrival search takes the first focus in the effect that marks it hydrated. Only Today
    // draws that mark; any other page passes straight through.
    await page.waitForFunction(
      () => {
        if (!/^\/shop\/[^/]+\/?$/.test(location.pathname)) return true;
        const search = document.querySelector("#arrival-search");
        return !search || search.hasAttribute("data-hydrated");
      },
      undefined,
      { timeout: 15_000 },
    );
  }
  // Widest last, so a capture failing mid-loop leaves a width a trace viewer can read. Keyed on the
  // baseline name, so a Spanish sibling takes the standard pair. Dark takes desktop alone unless asked.
  const viewports = [
    ...schemeViewports(scheme, options.darkPhone),
    ...(scheme === "light" && TABLET_SURFACES.has(baseline) ? [TABLET_VIEWPORT] : []),
  ];
  // Light only: geometry does not change with the scheme. Imported only when the flag is set.
  if (PIXEL_PROBE && scheme === "light") pixelProbe ??= import("../scripts/pixel-probe/probe.mjs");
  const probe = PIXEL_PROBE && scheme === "light" ? await pixelProbe : undefined;
  if (probe) test.info().setTimeout(test.info().timeout + probeBudgetMs(viewports.length));
  await withTransitionsOff(page, async () => {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await options.beforeShot?.();
      if (options.initialPaint) {
        await expect(
          page.locator(INITIAL_PAINT_FALLBACK).filter({ visible: true }),
        ).not.toHaveCount(0);
      }
      await paintWholeDocument(page);
      await options.beforeScreenshot?.();
      const shot = `e2e/screenshots/${baseline}-${scheme}-vw-${viewport.width}.png`;
      await screenshotOrGiveUp(page, shot);
      // After the shot and before the next resize, so nothing the probe does can reach a baseline.
      if (probe) {
        await probe.probeViewport(page, {
          ...probeContext(page, baseline, scheme, viewport.width),
          shot,
        });
      }
    }
    if (probe) await probe.probeSweep(page, probeContext(page, baseline, scheme, 0));
    // capture() runs mid-flow, so restore the test's viewport, still with transitions off.
    if (baseViewport) await page.setViewportSize(baseViewport);
  });
  if (scheme === "light" && !options.initialPaint) {
    await auditInitialPaint(page, baseline, withRendererBound, (initialPage, initialName) =>
      capture(initialPage, initialName, "light", { initialPaint: true }),
    );
  }
}

/**
 * **A sticky footer, photographed, because `capture()` cannot see one**: Chromium's full-page
 * screenshot does not paint a stuck `position: sticky` element. Scrolled to the form's foot (an open
 * add panel's bottom, else the document's), its offset is zero and it paints. Any surface adopting
 * `StickyFormActions` needs one.
 */
export async function captureStickyFoot(page: Page, name: string, scheme: "light" | "dark") {
  const baseViewport = page.viewportSize();
  await waitForClientFills(page);
  await withTransitionsOff(page, async () => {
    for (const viewport of schemeViewports(scheme)) {
      await page.setViewportSize(viewport);
      await paintWholeDocument(page);
      // A form in an add panel ends at the panel; its end goes just above the phone's tab bar.
      await page.evaluate(() => {
        const panel = document.querySelector("[data-add-panel]");
        if (!panel) {
          window.scrollTo(0, document.documentElement.scrollHeight);
          return;
        }
        const probe = document.createElement("div");
        probe.style.height = "var(--tabbar-h)";
        document.body.append(probe);
        const tabBar = probe.getBoundingClientRect().height;
        probe.remove();
        const bottom = panel.getBoundingClientRect().bottom;
        window.scrollTo(0, window.scrollY + bottom - window.innerHeight + tabBar);
      });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const build = await assertCaptureState(page);
      const shot = `e2e/screenshots/${name}-${scheme}-vw-${viewport.width}.png`;
      registerExpectedVisualCapture(shot);
      await page.screenshot({
        path: shot,
        animations: "disabled",
      });
      await recordCapture(page, shot, build);
    }
    if (baseViewport) await page.setViewportSize(baseViewport);
  });
}

/**
 * **The bar, folded** (ADR 20260907-nothing-from-nowhere): a phone-width shot after scrolling, since
 * the fold only runs below `lg` and past 120px. No `animations: "disabled"`: the progress comes from
 * the scroll offset, and disabling it would show the end state whether the mechanism worked or not.
 */
export async function captureFolded(page: Page, name: string, scheme: "light") {
  const baseViewport = page.viewportSize();
  await waitForClientFills(page);
  await withTransitionsOff(page, async () => {
    await page.setViewportSize(PHONE_VIEWPORT);
    await paintWholeDocument(page);
    // Past the 120px range, so the fold is complete rather than mid-cross.
    await page.evaluate(() => window.scrollTo(0, 240));
    await page.waitForFunction(() => {
      const slot = document.querySelector("[data-chrome-title-slot]");
      const name = document.querySelector("[data-chrome-shop-name]");
      if (!slot || !name) return false;
      return getComputedStyle(slot).opacity === "1" && Number(getComputedStyle(name).opacity) === 0;
    });
    const build = await assertCaptureState(page);
    const shot = `e2e/screenshots/${name}-${scheme}-vw-390.png`;
    registerExpectedVisualCapture(shot);
    await page.screenshot({ path: shot });
    await recordCapture(page, shot, build);
    if (baseViewport) await page.setViewportSize(baseViewport);
  });
}

/**
 * Capture a document as it comes out of the printer. **Only a page that holds a sheet is a document**,
 * so one with no `.paper-sheet` is refused. One shot at Letter width: print is scheme- and viewport-
 * independent. A `fullPage` screenshot never draws page breaks, so `break-inside: avoid` left gaps of
 * unreproducible height; the shot gets a page tall enough for none, scoped to this capture.
 *
 * A sheet (`SheetDocument`) keeps its own `@page`, and the viewport widens by however far its frame
 * scrolls sideways; a sheet still cut off throws rather than becoming a baseline.
 */
export async function capturePrint(page: Page, name: string) {
  const baseViewport = page.viewportSize();
  // Switching media can start transitions, like the resize in `capture()`, so both `emulateMedia` calls
  // and a wide sheet's resize sit inside the switch-off.
  if ((await page.locator(".paper-sheet").count()) === 0) {
    throw new Error(
      `visual: ${page.url()} holds no .paper-sheet, so it is a screen, and a screen never ` +
        "prints (issue #2745). Capture it with `capture`; if people print it, make it a " +
        "sheet document (`SheetDocument`, `PaperSheet`) first.",
    );
  }
  await withTransitionsOff(page, async () => {
    await page.emulateMedia({ media: "print" });
    if (process.env.VISUAL_EXHAUSTIVE_AUDIT === "1") {
      // Save real pagination before the screenshot-only long-sheet rule.
      // Small documents keep their own CSS size; others get Letter and A4.
      await paintWholeDocument(page);
      await capturePrintPdfs(page, name);
    }
    const statesItsOwnPaper = (await page.locator("style[data-print-sheet]").count()) > 0;
    if (!statesItsOwnPaper) {
      await page.addStyleTag({ content: "@page { size: 8.5in 200in; }" });
    }
    // How far the widest sheet runs past the frame holding it. Read after the
    // media switch, because the print frame drops its screen padding.
    const sheetOverflow = () =>
      page.evaluate(() =>
        Math.max(
          0,
          ...Array.from(
            document.querySelectorAll(".paper-sheet-frame"),
            (frame) => frame.scrollWidth - frame.clientWidth,
          ),
        ),
      );
    const overflow = await sheetOverflow();
    const widened = overflow > 0;
    if (baseViewport && widened) {
      await page.setViewportSize({
        width: baseViewport.width + overflow,
        height: baseViewport.height,
      });
    }
    await paintWholeDocument(page);
    const stillCut = await sheetOverflow();
    if (stillCut > 0) {
      throw new Error(
        `visual: a paper sheet at ${page.url()} still runs ${stillCut}px past its frame at a ` +
          `${page.viewportSize()?.width}px viewport, so its print capture would lose its right ` +
          "edge. `capturePrint` widens the viewport by the frame's overflow before painting; " +
          "find what grew after that read rather than widening further.",
      );
    }
    // Every printed capture is also an ink audit: paper has no colour, fill or bar.
    await assertPrintInk(page);
    await screenshotOrGiveUp(page, `e2e/screenshots/${name}-print.png`);
    await page.emulateMedia({ media: "screen" });
    if (baseViewport && widened) await page.setViewportSize(baseViewport);
  });
}

// Shared setup: these only reach a surface; every capture still does its own readiness wait.

/** The demo's first-light boat: 5:30–8:30 AM against a 9:30 AM clock, so it is home. */
export const SAILED_TRIP = "Dawn Two-Tank — Molasses Reef";

/** The seeded reef charter's card on the public schedule; by role, so React's hidden streaming buffer never counts. */
export function publicReefCard(page: Page) {
  return page.getByRole("listitem").filter({ hasText: REEF_TRIP });
}

/** A seat's dispute sheet, reached as an owner does, waiting on its last section's heading. */
export async function openDisputeSheet(page: Page) {
  await page.goto("/shop/blue-mantis/orders?q=Trip+deposit");
  const ledgerRow = page.locator('ul[aria-labelledby^="orders-day-"] > li');
  await ledgerRow.filter({ visible: true }).first().waitFor();
  await ledgerRow.locator('a[href*="/orders/"]').filter({ visible: true }).first().click();
  await page.getByRole("main").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: "Dispute sheet" }).click();
  await page.getByRole("heading", { level: 2, name: "What staff did" }).waitFor();
}

/** Open the seeded reef charter's staff record, the way staff reach it. */
export async function openReefTrip(page: Page) {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, REEF_TRIP);
}

/** The demo's first-light boat, the one departure today that has sailed: the Seen group exists only then. */
export async function openSailedTrip(page: Page) {
  // The day's own spine, not the board: the board lists what is still to come.
  await page.goto("/shop/blue-mantis");
  await page.getByRole("link", { name: SAILED_TRIP, exact: true }).first().click();
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
}

/**
 * The departure-log path for the seeded four-dive Deep Diver session, whose roll-call tables reach
 * eight columns. Reached through the course page, which lists its sessions, not the paged board.
 */
export async function deepDiverLogPath(page: Page): Promise<string> {
  await page.goto("/s/blue-mantis/courses/deep-diver");
  const href = await page.locator('#dates a[href*="/trips/"]').first().getAttribute("href");
  const tripId = href?.split("/trips/")[1];
  // A null here would navigate to a 404, and a capture of a 404 is a useless baseline.
  expect(tripId, "the Deep Diver course page lists its seeded session").toBeTruthy();
  return `/shop/blue-mantis/trips/${tripId}/log`;
}

/**
 * Wait until the offline service worker is *activated* before navigating into a shell surface: a
 * navigation that starts against an active worker is controlled from its first byte, so
 * `OfflineShellVersionBanner`'s `controllerchange` never fires mid-capture. Activated, not "this page
 * is controlled": a page whose navigation was in flight at activation is never claimed. Only for
 * captures that reach the shell through a primed manifest page.
 */
export async function settleOfflineShellWorker(page: Page) {
  const workerState = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker?.getRegistration("/");
      if (!registration) return "no registration";
      const { installing, waiting, active } = registration;
      if (active?.state === "activated") return "activated";
      return `installing ${installing?.state ?? "none"} · waiting ${waiting?.state ?? "none"} · active ${active?.state ?? "none"}`;
    });
  try {
    await expect.poll(workerState).toBe("activated");
  } catch (error) {
    const served = await Promise.all(
      ["/manifest-sw.js", "/offline-manifest"].map(async (path) => {
        const response = await page.request.get(new URL(path, page.url()).toString());
        return `GET ${path} ${response.status()}`;
      }),
    );
    throw new Error(
      `the offline shell's worker never activated: its registration reads "${await workerState()}" (${served.join(", ")})`,
      { cause: error },
    );
  }
}

/**
 * One diver's record, found by search: the roster pages. Parks the pointer at (0,0) afterwards: at 390
 * the clicked row sits where the record's jump row lands, and its hover state looked selected.
 */
export async function openDiverProfile(page: Page, search: string, fullName: string) {
  await page.goto(`/shop/blue-mantis/divers?q=${search}`);
  await page.getByRole("link", { name: fullName, exact: true }).click();
  await page.getByRole("heading", { level: 1, name: fullName }).waitFor();
  await page.mouse.move(0, 0);
}

/** The same id, read on a disposable staff context so `page` stays the unauthenticated visitor. */
export async function tripIdWithoutSigningIn(
  browser: Browser,
  workerBaseURL: string,
  storageState: string,
  title: string,
): Promise<string> {
  const context = await browser.newContext({ baseURL: workerBaseURL, storageState });
  try {
    return await seededTripId(makeActivitySafe(await context.newPage()), "blue-mantis", title);
  } finally {
    await context.close();
  }
}

/**
 * Book the seeded reef charter as a fresh visitor and settle on the diver's `/ready?booked=1`. Name
 * and email are fixed per scheme: both render on the page.
 */
export async function bookAVisualRegressionSeat(page: Page, scheme: "light" | "dark") {
  await page.goto("/s/blue-mantis");
  await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Visual Regression Diver");
  await page.getByLabel("Email", { exact: true }).fill(`visual-regression-${scheme}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await page.getByRole("heading", { name: /You’ve got a seat/ }).waitFor();
  await expect(page).toHaveURL(/\/ready\//);
}

/** The IndexedDB names `src/features/boarding/offline/` writes under. */
const OFFLINE_DB = "diveday-offline-manifests";
const OFFLINE_KEY_STORE = "keys";
const OFFLINE_MANIFEST_STORE = "manifests";
const OFFLINE_KEY_ID = "manifest-aes-gcm-v1";

/** An `expiresAt` past the pending-event reprieve, derived from the constant so the seed follows it. */
export const PAST_PENDING_GRACE = new Date(
  Date.parse(E2E_FROZEN_CLOCK) - OFFLINE_MANIFEST_PENDING_GRACE_MS - 24 * 60 * 60 * 1000,
).toISOString();

/** A `savedAt` in the "aging" tier against the frozen clock, derived from the product's constant. */
export const AGING_SAVED_AT = new Date(
  Date.parse(E2E_FROZEN_CLOCK) - OFFLINE_MANIFEST_AGING_MS / 2,
).toISOString();

/** A shop that is not the seeded one, for the cross-shop purge. */
export const OTHER_SHOP = { slug: "reef-runners", name: "Reef Runners" };

/**
 * Rewrite one saved offline record in place, through the store's own AES key, for states the app
 * cannot produce on a fresh fixture (weeks past retention with unsent roll call; another shop's copy).
 * Decrypts and re-encrypts a real record, so everything not named stays what the product wrote.
 * **Call it from `/offline-manifest`, never a `/shop/**` page**: the staff shell's auto-save can
 * overwrite the record.
 */
export async function rewriteSavedOfflineRecord(
  page: Page,
  tripId: string,
  change: {
    shop?: { slug: string; name: string };
    expiresAt?: string;
    /** When this device last took a copy; the app always writes "just now". */
    savedAt?: string;
    /** Roll-call events to queue as never-sent, one per diver on the roster. */
    pendingRollCalls?: number;
    /** Mark queued observations as awaiting staff review. */
    reviewRollCalls?: boolean;
  },
) {
  await page.evaluate(
    async ({ tripId, change, recordVersion, names }) => {
      const openDatabase = () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(names.db);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("could not open the store"));
        });
      const read = <T>(db: IDBDatabase, store: string, key: string) =>
        new Promise<T | undefined>((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("could not read the store"));
        });

      const db = await openDatabase();
      try {
        const key = await read<CryptoKey>(db, names.keyStore, names.keyId);
        const record = await read<{ iv: ArrayBuffer; ciphertext: ArrayBuffer }>(
          db,
          names.manifestStore,
          tripId,
        );
        if (!key || !record) throw new Error(`no offline record saved for trip ${tripId}`);
        const additionalData = new TextEncoder().encode(`${recordVersion}:${tripId}`);
        const plaintext = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: record.iv, additionalData },
          key,
          record.ciphertext,
        );
        const envelope: {
          snapshot: {
            shop: { slug: string; name: string };
            snapshotId: string;
            savedAt: string;
            expiresAt: string;
            manifests: Array<{ divers: Array<{ bookingId: string }> }>;
          };
          events: unknown[];
        } = JSON.parse(new TextDecoder().decode(plaintext));
        if (!envelope.snapshot?.shop || !Array.isArray(envelope.events)) {
          throw new Error("the saved record is not a roll call copy");
        }

        if (change.shop) envelope.snapshot.shop = { ...envelope.snapshot.shop, ...change.shop };
        if (change.expiresAt) envelope.snapshot.expiresAt = change.expiresAt;
        // Before the event loop below stamps each queued roll call with the snapshot's `savedAt`.
        if (change.savedAt) envelope.snapshot.savedAt = change.savedAt;
        for (let index = 0; index < (change.pendingRollCalls ?? 0); index += 1) {
          const bookingId = envelope.snapshot.manifests[0]?.divers[index]?.bookingId;
          if (!bookingId) throw new Error("the saved roster has too few divers to record against");
          envelope.events.push({
            // Fixed: it rides in the encrypted payload, and a per-run value is a per-run ciphertext.
            clientEventId: `visual-${tripId}-${index}`,
            snapshotId: envelope.snapshot.snapshotId,
            snapshotSavedAt: envelope.snapshot.savedAt,
            tripId,
            bookingId,
            checkpoint: "departure",
            status: "not_boarded",
            note: null,
            occurredAt: envelope.snapshot.savedAt,
            syncStatus: "pending",
            ...(change.reviewRollCalls
              ? { reviewRequired: true, rejectionReason: "booking_unavailable" }
              : {}),
          });
        }

        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData },
          key,
          new TextEncoder().encode(JSON.stringify(envelope)),
        );
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(names.manifestStore, "readwrite");
          // `expiresAt` is also stored in the clear and read by the retention check, so both copies move.
          transaction.objectStore(names.manifestStore).put({
            tripId,
            expiresAt: envelope.snapshot.expiresAt,
            iv: iv.buffer,
            ciphertext,
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () =>
            reject(transaction.error ?? new Error("could not write the store"));
          transaction.onabort = () =>
            reject(transaction.error ?? new Error("the store write was aborted"));
        });
      } finally {
        db.close();
      }
    },
    {
      tripId,
      change,
      recordVersion: OFFLINE_MANIFEST_RECORD_VERSION,
      names: {
        db: OFFLINE_DB,
        keyStore: OFFLINE_KEY_STORE,
        manifestStore: OFFLINE_MANIFEST_STORE,
        keyId: OFFLINE_KEY_ID,
      },
    },
  );
}

/**
 * The offline shell's tenant lookup. Refusing it holds the cross-shop purge still: a refused request
 * reads as no signal, and the purge declines to guess a shop.
 */
export const IDENTITY_ROUTE = "**/api/offline-manifests/identity*";

/**
 * Open the reef charter's manifest, wait for its device copy, and leave the page on the offline shell
 * with the tenant lookup refused, ready for `rewriteSavedOfflineRecord`. Refused before the shell
 * opens: its mount starts a purge that would delete a record rewritten to another shop.
 */
export async function savedOfflineRecordFor(page: Page): Promise<string> {
  await openReefTrip(page);
  await openTripTab(page, "Manifest");
  await offlineCopySaved(page);
  // Priming just registered a worker: settle it so the version banner cannot land in the capture.
  await settleOfflineShellWorker(page);
  const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/?]+)/)?.[1];
  if (!tripId) throw new Error(`could not read a trip id from ${page.url()}`);
  await page.route(IDENTITY_ROUTE, (route) => route.abort());
  await page.goto("/offline-manifest");
  // The with-trips heading proves the store was read and the rows are on screen.
  await page.getByRole("heading", { name: "Saved on this device" }).waitFor();
  return tripId;
}

/** A real three-seat booking with companions left unnamed; returns the narrow group door. */
export async function bookUnnamedVisualGroup(page: Page) {
  await page.goto("/s/blue-mantis");
  await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
  await choosePartySize(page, 3);
  await page.getByLabel("Name", { exact: true }).fill("Group Organizer");
  await page.getByLabel("Email", { exact: true }).fill("group-organizer@example.com");
  await page.getByRole("button", { name: "Book 3 seats" }).click();
  await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toBeVisible();
  const share = page.getByTestId("group-share");
  await expect(
    share.getByRole("button", { name: diverCopy("seatClaim.shareGroup") }),
  ).toBeVisible();
  const text = await share.locator("p.font-mono").textContent();
  const path = text?.match(/\/claim\/[^\s/?#]+\/group/)?.[0];
  if (!path) throw new Error("group share path missing");
  return path;
}
