import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import { staffCopy } from "./visual-harness";

/** The real grouping pill replaces the server-rendered selected fill after measurement. */
export async function expectPrepGroupingReady(page: Page, label: string) {
  const grouping = page.getByRole("navigation", {
    name: staffCopy("tripPrep.groupLabel"),
    exact: true,
  });
  const current = grouping.getByRole("link", { name: label, exact: true });
  await expect(current).toHaveAttribute("aria-current", "true");
  await expect
    .poll(() =>
      grouping.evaluate((nav) => {
        const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
        return Boolean(
          pill && getComputedStyle(pill).opacity === "1" && pill.getBoundingClientRect().width > 0,
        );
      }),
    )
    .toBe(true);
  let alignmentFailed = false;
  let alignmentError: unknown;
  try {
    await expect
      .poll(() =>
        grouping.evaluate((nav) => {
          const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
          const selected = nav.querySelector<HTMLElement>('[aria-current="true"]');
          if (!pill || !selected) return false;
          const box = selected.getBoundingClientRect();
          const raised = pill.getBoundingClientRect();
          const snap = (value: number) => Math.round(value * devicePixelRatio) / devicePixelRatio;
          return (
            Math.abs(raised.top - snap(box.top)) < 0.05 &&
            Math.abs(raised.bottom - snap(box.bottom)) < 0.05
          );
        }),
      )
      .toBe(true);
  } catch (error) {
    alignmentFailed = true;
    alignmentError = error;
  }
  try {
    // Record only control geometry, to diagnose a future comparison without altering the screenshot.
    const geometry = await grouping.evaluate((nav) => {
      const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
      const selected = nav.querySelector<HTMLElement>('[aria-current="true"]');
      if (!pill || !selected) throw new Error("Prep grouping disappeared before capture");
      const rect = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const style = getComputedStyle(pill);
      return {
        viewport: {
          width: innerWidth,
          height: innerHeight,
          scrollX,
          scrollY,
          dpr: devicePixelRatio,
        },
        nav: rect(nav),
        selected: rect(selected),
        pill: rect(pill),
        pillTop: pill.style.top,
        pillHeight: pill.style.height,
        opacity: style.opacity,
        transform: style.transform,
        animations: pill.getAnimations().map((animation) => animation.playState),
        selectedTransform: getComputedStyle(selected).transform,
        selectedAnimations: selected.getAnimations().map((animation) => animation.playState),
      };
    });
    console.log("diveday-prep-grouping-geometry", JSON.stringify({ label, ...geometry }));
  } catch (error) {
    // A detached page must not replace the original assertion failure.
    if (!alignmentFailed) throw error;
    console.log("diveday-prep-grouping-geometry unavailable");
  }
  if (alignmentFailed) throw alignmentError;
}
