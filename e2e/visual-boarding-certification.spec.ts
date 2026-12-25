/** The departure log separates captured boarding evidence from today's cards. */
import { staffTranslator } from "../src/i18n/staff-messages";
import { formatEvidenceDateTimeTz } from "../src/lib/time/format";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { e2eNow } from "./helpers";
import { seedFacts } from "./shop-facts";
import { FLOW_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, capturePrint, installVisualBuildGuard } from "./visual-harness";

installVisualBuildGuard();
test.use(VISUAL_STEP_BOUNDS);
for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode — boarding certification evidence`, () => {
    test.use({
      colorScheme: scheme,
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "boarding-certification-divers",
    });
    test(`boarding evidence and current cards read separately (${scheme})`, async ({
      page,
      request,
      privateShop,
    }) => {
      test.setTimeout(FLOW_TIMEOUT_MS);
      const operationalTrust = factValue(
        await seedFacts(
          request,
          [{ name: "operationalTrust", state: "capacity", certificationInterval: true }],
          { slug: privateShop.slug },
        ),
        "operationalTrust",
      );
      await page.goto(`/shop/${privateShop.slug}/trips/${operationalTrust.tripId}/log`);
      const t = staffTranslator("en-US");
      const evidence = page.getByRole("listitem").filter({ hasText: "Ari Vale" });
      const at = e2eNow().getTime();
      const stamp = (offset: number) =>
        formatEvidenceDateTimeTz(new Date(at + offset), "en-US", "America/New_York");
      await expect(
        evidence.getByText(
          t("incidentExport.certCapturedAt", { start: stamp(45_125), end: stamp(45_175) }),
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("row").filter({ hasText: "Ari Vale" }).getByText(stamp(1), { exact: false }),
      ).toBeVisible();
      await expect(evidence.getByText(t("incidentExport.certCurrent"))).toBeVisible();
      await expect(evidence.getByText("OPERATIONAL-capacity-0", { exact: true })).toHaveCount(2);
      const rider = page.getByRole("listitem").filter({ hasText: "Dax Reed" });
      await expect(rider.getByText(t("incidentExport.certNone"))).toHaveCount(2);
      await capture(page, "departure-log-boarding-certification", scheme);
      if (scheme === "light") {
        await page.getByRole("link", { name: "Print", exact: true }).click();
        await page.waitForURL(/\/log\/print$/);
        await expect(
          page.locator(".paper-sheet-frame:not([data-paper-print-only]) .paper-sheet"),
        ).toBeVisible();
        await expect(evidence.getByText(t("incidentExport.certCurrent"))).toBeVisible();
        await capturePrint(page, "departure-log-boarding-certification");
      }
    });
  });
}
