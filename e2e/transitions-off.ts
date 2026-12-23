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
