import { VIEWPORTS } from "./visual-viewports";

/**
 * Every wait below is bounded, because `requestAnimationFrame` is not a promise the page owes you: a
 * renderer that stops producing frames would hang `page.evaluate`, which has no timeout of its own.
 * A band whose frame never arrived may be captured blank, which triage reads at a glance; the count
 * is warned to the log.
 */
export const FRAME_WAIT_MS = 500;
export const SCROLL_BUDGET_MS = 20_000;
export const FONTS_WAIT_MS = 5_000;
// Budget for the whole image pass, not per image: a cold image generation on a loaded runner.
export const IMAGE_SETTLE_MS = 15_000;
// Every finite animation is a Reef entrance, at most 600ms (ADR 20260904-reef-all-the-way-down):
// a bound on a wait that should already be over.
export const ANIMATION_WAIT_MS = 3_000;

/**
 * The bounds above are page-side, and a page-side bound cannot fire in a renderer that has stopped
 * running the page. So the outer `page.evaluate` gets a driver-side bound too: a stall shoots
 * anyway and warns, where a hang would fail the shard and lose every other surface's comparison.
 * On a stall the page is asked one trivial question, to tell a wedged renderer from a leaked promise.
 */
const PAGE_SIDE_BUDGET_MS = SCROLL_BUDGET_MS + IMAGE_SETTLE_MS + 4 * FRAME_WAIT_MS;
/** Protocol round-trips and a contended runner's scheduling, not page work. */
export const PROTOCOL_SLACK_MS = 5_000;
export const PAINT_STALL_MS = PAGE_SIDE_BUDGET_MS + PROTOCOL_SLACK_MS;
export const ANIMATION_STALL_MS = ANIMATION_WAIT_MS + PROTOCOL_SLACK_MS;
/** The pending-reveal tripwire is one `querySelectorAll`, so protocol slack is its whole budget. */
export const TRIPWIRE_STALL_MS = PROTOCOL_SLACK_MS;
/** How long the is-the-renderer-alive probe gets to answer after a stall. */
export const RENDERER_PROBE_MS = 5_000;
/** Closing an unresponsive target is bounded by the existing probe allowance. */
export const WEDGED_PAGE_CLOSE_MS = RENDERER_PROBE_MS;
/** The screenshot's own bound; Playwright's 30s default would sit outside the ceiling's derivation. */
export const SCREENSHOT_TIMEOUT_MS = 15_000;
/**
 * The driver-side bound around each screenshot: Playwright's screenshot `timeout` bounds only the
 * preparation, not the protocol call, so on a wedged renderer it never fires.
 */
export const SCREENSHOT_GIVE_UP_MS = SCREENSHOT_TIMEOUT_MS + PROTOCOL_SLACK_MS;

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

/** One `collectGeometry` walk of the document. */
export const PROBE_COLLECT_MS = 15_000;
/** Any one protocol step: a forced state, a measure, a resize settle. */
export const PROBE_CALL_MS = 5_000;
/** The desktop state pass starts no new element after this. */
export const PROBE_STATES_MS = 45_000;
/** The focus-ring pass at the other widths starts no new element after this. */
export const PROBE_RINGS_MS = 10_000;
/** One clipped screenshot of a forced state. */
export const PROBE_SHOT_MS = 10_000;
/** Decoding the capture, cutting crops, writing JSON — node-side work. */
const PROBE_WRITE_MS = 10_000;
/** An element already in flight at a deadline: its forces, measures and shots. */
const PROBE_OVERRUN_MS = 8 * PROBE_CALL_MS + 3 * PROBE_SHOT_MS;
const PROBE_SWEEP_WIDTHS = 4;
const PROBE_VIEWPORT_MS =
  PROBE_COLLECT_MS + PROBE_RINGS_MS + PROBE_OVERRUN_MS + PROBE_WRITE_MS + RENDERER_PROBE_MS;
const PROBE_SWEEP_MS = PROBE_CALL_MS + PROBE_COLLECT_MS + PROBE_WRITE_MS + RENDERER_PROBE_MS;
export function probeBudgetMs(viewportCount: number): number {
  return (
    viewportCount * PROBE_VIEWPORT_MS +
    PROBE_STATES_MS +
    PROBE_OVERRUN_MS +
    PROBE_SWEEP_WIDTHS * PROBE_SWEEP_MS
  );
}
/** A test that runs a real flow before it can shoot: the surface ceiling plus the flow. */
const FLOW_ALLOWANCE_MS = 15_000;
export const FLOW_TIMEOUT_MS = SURFACE_TIMEOUT_MS + FLOW_ALLOWANCE_MS;

/**
 * **Each step's own bound, under the test's.** Playwright leaves action and navigation timeouts at
 * 0, so a missing element waited out the whole capture ceiling. An explicit `{ timeout }` still wins.
 */
export const VISUAL_STEP_BOUNDS = { actionTimeout: 15_000, navigationTimeout: 30_000 } as const;
