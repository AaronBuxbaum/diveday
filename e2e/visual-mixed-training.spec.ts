import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";
import { openAddAGuest } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard } from "./visual-harness";

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);
const staff = staffTranslator("en-US");

test.describe("mixed training advisory", () => {
  signedInAsOwner();
  test("shows a conditional prompt and links to the overlapping session", async ({
    page,
    request,
  }) => {
    const mixedTraining = factValue(await seedFacts(request, ["mixedTraining"]), "mixedTraining");
    await page.goto(`/shop/blue-mantis/trips/${mixedTraining.tripId}`);
    // The advisory is about who to add, so it sits in Add a guest.
    await openAddAGuest(page);
    await expect(page.getByText(staff("trips.addDiver.mixedTrainingBody"))).toBeVisible();
    const other = page.getByRole("link", { name: "Open Water session" });
    await expect(other).toHaveAttribute(
      "href",
      `/shop/blue-mantis/trips/${mixedTraining.otherTripId}`,
    );
    await capture(page, "trip-mixed-training-advisory", "light");
    await other.click();
    await expect(page).toHaveURL(`/shop/blue-mantis/trips/${mixedTraining.otherTripId}`);
  });
});
