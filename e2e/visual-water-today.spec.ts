/**
 * Visual captures: The water today, DiveDay's public area pages.
 *
 * One of the per-feature `e2e/visual-*.spec.ts` files; the capture mechanics are
 * `e2e/visual-harness.ts`, and the procedure is the e2e-and-visual skill.
 */
import { test } from "./fixtures";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, diverCopy, installVisualBuildGuard } from "./visual-harness";

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // The water today: the list of areas, an area with listed shops in it
    // (a crew record and boats with space) and one with none.
    test(`the water today renders true to the design (${scheme})`, async ({ page }) => {
      await page.goto("/water");
      await page.locator("h1").first().waitFor();
      await capture(page, "water-today-index", scheme);
      await page.goto("/water/key-largo");
      await page.getByRole("region", { name: diverCopy("waterToday.boatsTomorrow") }).waitFor();
      await capture(page, "water-today-key-largo", scheme);
      await page.goto("/water/destin");
      await page.getByText(diverCopy("waterToday.noVerdict")).waitFor();
      await capture(page, "water-today-destin", scheme);
    });
  });
}
