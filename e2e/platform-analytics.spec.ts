import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";

const staff = staffTranslator("en-US");

test("a visitor with no session is sent to sign in", async ({ page }) => {
  await page.goto("/platform/analytics");
  await expect(page).toHaveURL(/\/sign-in/);
});

test.describe("the founder", () => {
  signedInAsOwner();

  test("sees where visitors came from, and can look at a shorter stretch", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["platformSignals", "siteVisits"]);
    await page.goto("/platform");
    await page.getByRole("link", { name: staff("platform.analytics.title") }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("47 visitors");
    await expect(page.getByRole("listitem").filter({ hasText: "email (december)" })).toContainText(
      "11 visitors",
    );
    await page.getByRole("link", { name: staff("platform.analytics.days", { days: 7 }) }).click();
    await expect(page).toHaveURL(/days=7/);
    await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("47 visitors");
  });
});
