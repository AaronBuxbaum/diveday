import type { Page } from "@playwright/test";
import { REVEAL_MARKER_ATTRIBUTE, REVEAL_READY_ATTRIBUTE } from "../src/components/MarketingReveal";
import {
  ANIMATION_STALL_MS,
  ANIMATION_WAIT_MS,
  FONTS_WAIT_MS,
  FRAME_WAIT_MS,
  IMAGE_SETTLE_MS,
  PAINT_STALL_MS,
  PROTOCOL_SLACK_MS,
  SCROLL_BUDGET_MS,
  TRIPWIRE_STALL_MS,
} from "./visual-budgets";
import { withRendererBound } from "./visual-renderer";

type FontSettleResult = "ready" | "timed-out" | "renderer-stalled";
/**
 * The one class that can make a surface photograph as nothing: `opacity: 0` in its base style,
 * visible only through its reveal animation's fill. `.marketing-hero-motion` is not here: its
 * inactive state is the visible one.
 */
const PENDING_REVEAL_SELECTOR = ".marketing-reveal-pending";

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
export async function paintWholeDocument(page: Page) {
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

type StyleHost = {
  addStyleTag(options: { content: string }): Promise<{
    evaluate(remove: (node: Element) => unknown): Promise<unknown>;
  }>;
};

/**
 * Runs `shoot` with {@link CAPTURE_TRANSITIONS_OFF}, then takes it out: `useExitAnimation` waits on a
 * real `transitionend` to unmount, and the test keeps running after a capture.
 */
export async function withTransitionsOff<T>(page: StyleHost, shoot: () => Promise<T>): Promise<T> {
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
