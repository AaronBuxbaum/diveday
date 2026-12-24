import { expect, type Locator } from "@playwright/test";
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Native `open` is DOM state React never touches, so check before toggling. `> summary`: a nested
 * disclosure's summary would be ambiguous, or the wrong one.
 */
export async function openIfClosed(details: Locator): Promise<void> {
  const isOpen = await details.evaluate((el) => el instanceof HTMLDetailsElement && el.open);
  if (!isOpen) await details.locator("> summary").click();
  await disclosureSettled(details);
}

/**
 * **Wait for a disclosure's body to finish arriving, not merely to be open**: `content-visibility`
 * transitions discretely, so for a frame after `open` flips the panel has no height. Opacity reaches
 * `1` only once the arrival has run.
 */
export async function disclosureSettled(details: Locator): Promise<void> {
  const arrived = () =>
    details.evaluate((el) => {
      const transitioning = el.getAnimations().some((animation) => {
        const effect = animation.effect;
        return (
          effect instanceof KeyframeEffect &&
          effect.pseudoElement === "::details-content" &&
          animation.playState !== "finished" &&
          animation.playState !== "idle"
        );
      });
      return getComputedStyle(el, "::details-content").opacity === "1" && !transitioning;
    });
  const samplesWithinOneMotionBase = { intervals: [25] };
  await expect.poll(arrived, samplesWithinOneMotionBase).toBe(true);
}
