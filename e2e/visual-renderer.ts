import type { Page } from "@playwright/test";
import { RENDERER_PROBE_MS, WEDGED_PAGE_CLOSE_MS } from "./visual-budgets";

type RendererPage = Pick<Page, "close" | "evaluate" | "isClosed" | "url">;

/** Can the page answer a trivial evaluate within `RENDERER_PROBE_MS`? `false` is "wedged, not slow". */
export async function probeRenderer(page: RendererPage): Promise<boolean> {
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
export async function closeWedgedPage(page: RendererPage): Promise<void> {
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
