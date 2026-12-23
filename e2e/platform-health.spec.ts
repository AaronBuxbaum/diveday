import { expect, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";

test("a visitor with no session is sent to sign in", async ({ page }) => {
  await page.goto("/platform");
  await expect(page).toHaveURL(/\/sign-in/);
});

test.describe("the founder", () => {
  signedInAsOwner();

  test("sees each signal and each scheduled job with its date", async ({ page, request }) => {
    await seedFacts(request, ["platformSignals"]);
    await page.goto("/platform");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("2 things need a look");
    const rows = page.getByRole("listitem");
    await expect(rows.filter({ hasText: "CloudWatch alarms" })).toContainText("1 open");
    await expect(rows.filter({ hasText: "Critical security advisories" })).toContainText(
      "Not connected",
    );
    await expect(rows.filter({ hasText: "Database dump" })).toContainText("OK");
    await expect(rows.filter({ hasText: "founder-metrics" })).toContainText("OK");
  });
});
