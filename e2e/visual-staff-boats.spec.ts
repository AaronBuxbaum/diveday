/**
 * Visual captures: a boat's certificate and safety kit, each on a shop of its own.
 *
 * One of the per-feature `e2e/visual-*.spec.ts` files; the capture mechanics are
 * `e2e/visual-harness.ts`, and the procedure is the e2e-and-visual skill.
 */
import { signedInAsOwner, test } from "./fixtures";
import { offlineCopySaved, openDeckDetails, openTripAbout } from "./helpers";
import {
  capture,
  installVisualBuildGuard,
  SURFACE_TIMEOUT_MS,
  VISUAL_STEP_BOUNDS,
} from "./visual-harness";

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      test.describe("a boat with a certificate", () => {
        test.use({
          privateShopSlug: `trip-certificate-visual-${scheme}`,
          privateShopFacts: ["boatSafety"],
        });
        test(`Edit trip names the boat certificate beside the seats (${scheme})`, async ({
          page,
          privateShop,
        }) => {
          const boatSafety = privateShop.values.boatSafety as { tripId: string } | undefined;
          if (!boatSafety) throw new Error("the fact found no reef departure on a boat");
          await page.goto(`/shop/${privateShop.slug}/trips/${boatSafety.tripId}`);
          await openTripAbout(page);
          await page.getByText(/Certificate: \d+ passengers?/).waitFor();
          await capture(page, "departure-certificate-seats", scheme);
        });
      });

      test.describe("a boat whose kit is lapsing", () => {
        test.use({
          privateShopSlug: `manifest-boat-safety-visual-${scheme}`,
          privateShopFacts: ["troublePanels", "boatSafety"],
        });
        test(`a manifest names the boat's lapsing kit and papers (${scheme})`, async ({
          page,
          privateShop,
        }) => {
          const boatSafety = privateShop.values.boatSafety as { tripId: string } | undefined;
          if (!boatSafety) throw new Error("the fact found no reef departure on a boat");
          await page.goto(`/shop/${privateShop.slug}/trips/${boatSafety.tripId}/manifest`);
          await openDeckDetails(page);
          await page
            .getByRole("heading", { level: 2, name: "Mantis I: papers and safety kit" })
            .waitFor();
          await offlineCopySaved(page);
          await capture(page, "manifest-boat-safety", scheme);
        });
      });
    });
  });
}
