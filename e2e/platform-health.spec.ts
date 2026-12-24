import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seedFacts } from "./shop-facts";

const staff = staffTranslator("en-US");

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
    await expect(
      rows.filter({ hasText: staff("platform.signal.cloudwatch_alarms") }),
    ).toContainText("1 open");
    await expect(
      rows.filter({ hasText: staff("platform.signal.critical_advisories") }),
    ).toContainText(staff("platform.state.not_connected"));
    await expect(rows.filter({ hasText: staff("platform.signal.last_dump") })).toContainText(
      staff("platform.state.ok"),
    );
    await expect(rows.filter({ hasText: "founder-metrics" })).toContainText(
      staff("platform.state.ok"),
    );
  });
});
