import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { openCounterFor } from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";

const staff = staffTranslator("en-US");

const showCopy = staffTranslator("en-US")("print.sheet.pass.show");

/**
 * Every test here mints a shop of its own and signs in live, and that setup
 * runs inside the test's own timeout — so the budget has to be set on the
 * describe rather than in a body that has not started yet (the `privateShop`
 * docblock in `e2e/fixtures.ts`). The same 45s `check-in.spec.ts` gives its
 * counter walks.
 */
test.describe.configure({ timeout: 60_000 });

/**
 * **The shop on paper**.
 *
 * The paper pass, printed at the counter for a diver without a phone. What is
 * worth driving in a browser is the part no unit test can reach: that the
 * counter's door reaches the sheet, and that the sheet carries the diver's
 * name and nothing about their readiness.
 */
test.describe("the shop on paper", () => {
  test("the counter prints a pass for the diver it just checked in", async ({
    page,
    privateShop,
  }) => {
    // A boat inside the counter's window, found the way the desk finds one.
    await openCounterFor(page, privateShop.slug, "Diego Alvarez");
    // The desk's own hydration signal: a tap that lands before the row's
    // handler is attached is lost, and on a loaded CI shard that left the
    // checked-in group never appearing.
    await expect(page.locator("[data-check-in-queue]")).toHaveAttribute("data-hydrated", "true");

    // Check in the diver the desk opened, so an arrived row carries a pass door.
    const diverName = "Diego Alvarez";
    const row = await rosterRow(page, diverName);
    await row.getByRole("button", { name: `Check in ${diverName}` }).click();
    // The row's own undo is the destination's answer that the write landed —
    // never a timeout — and the pass door stands beside it on that row.
    await expect(row.getByRole("button", { name: `Undo check-in for ${diverName}` })).toBeVisible();

    await openRosterDetails(row);
    await row.getByRole("link", { name: staff("print.counter.passDoor") }).click();
    await page.waitForURL(new RegExp(`/shop/${privateShop.slug}/trips/[^/?]+\\?pass=`));
    // Scoped to the sheet, not the page: the staff chrome around it carries a
    // nav badge, and what this asserts is what comes out of the printer.
    const sheet = page.locator(".paper-sheet");
    await expect(sheet.getByText(showCopy)).toBeVisible();
    // The diver's name, and nothing about their readiness or their waiver.
    await expect(sheet.getByText(diverName).first()).toBeVisible();
    await expect(sheet.getByText("Blocked")).toHaveCount(0);
  });
});
