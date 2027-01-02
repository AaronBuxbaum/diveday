import { signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard } from "./visual-harness";

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });
    signedInAsOwner();

    test(`the analytics page renders true to the design (${scheme})`, async ({ page, request }) => {
      await seedFacts(request, ["platformSignals", "siteVisits"]);
      await page.goto("/platform/analytics");
      await page.getByRole("heading", { level: 1 }).waitFor();
      await capture(page, "platform-analytics", scheme);
    });
  });
}
