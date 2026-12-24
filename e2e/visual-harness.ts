import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type BrowserContext, errors, type Page } from "@playwright/test";
import sharp from "sharp";
import { requireFreshBuild } from "../scripts/e2e-build-evidence.mjs";
import {
  captureBuildBoundary,
  matchesRoute,
  writeCaptureEvidence,
} from "../scripts/visual-evidence.mjs";
import { visualSpecs } from "../scripts/visual-specs.mjs";
import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { assertPrintInk } from "./print-ink";
import { capturePrintPdfs } from "./print-pdf";
import { ignoreShutterViewport } from "./shutter-viewport";
import { auditInitialPaint, INITIAL_PAINT_FALLBACK } from "./visual-audit-initial-paint";
import {
  PROBE_CALL_MS,
  PROBE_COLLECT_MS,
  PROBE_RINGS_MS,
  PROBE_SHOT_MS,
  PROBE_STATES_MS,
  probeBudgetMs,
  SCREENSHOT_GIVE_UP_MS,
  SCREENSHOT_TIMEOUT_MS,
} from "./visual-budgets";
import { clientFillsSettled } from "./visual-client-fills";
import { closeWedgedPage, probeRenderer, withRendererBound } from "./visual-renderer";
import { paintWholeDocument, withTransitionsOff } from "./visual-settle";
import { PHONE_VIEWPORT, schemeViewports, VIEWPORTS } from "./visual-viewports";

export { PHONE_VIEWPORT, VIEWPORTS } from "./visual-viewports";

export const staffCopy = staffTranslator("en-US");
export const diverCopy = diverTranslator("en-US");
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
 * **The pixel probe** (`scripts/pixel-probe/`): with `PIXEL_PROBE=1`, `capture()` measures every
 * light-scheme surface after each screenshot and writes candidates to `e2e/pixel-probe/`, never under
 * `e2e/screenshots/`. Unset, nothing below runs or is imported. Its budget is the sum of the bounds
 * the probe honours, so a slow probe degrades to a `skipped` record.
 */
const PIXEL_PROBE = process.env.PIXEL_PROBE === "1";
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
