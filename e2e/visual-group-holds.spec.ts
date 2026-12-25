/** Organizer payment ledgers before and after unpaid holds expire. */
import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard } from "./visual-harness";
import { waitForReadyPageSaved } from "./visual-scenes";

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);
const t = diverTranslator("en-US");
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "group-hold-ledger-divers",
    });
    for (const expired of [false, true]) {
      test(`organizer group hold ledger ${expired ? "expired" : "active"} (${scheme})`, async ({
        page,
        request,
        privateShop,
      }) => {
        const name = expired ? "expiredGroupHoldLedger" : "groupHoldLedger";
        const values = await seedFacts(request, ["stripeAccount", name], {
          slug: privateShop.slug,
        });
        const fact = factValue(values, name);
        await page.goto(`/ready/${fact.token}`);
        await expect(
          page.getByText(t("seatClaim.paidSummary", { paid: 1, total: 3 })),
        ).toBeVisible();
        await capture(
          page,
          expired ? "group-hold-ledger-expired" : "group-hold-ledger-active",
          scheme,
          {
            // Expiry releases the unpaid organizer's seat; that ledger has
            // no readiness snapshot to save. The active page keeps its full copy.
            beforeScreenshot: expired ? undefined : () => waitForReadyPageSaved(page),
          },
        );
      });
    }
  });
}
