import { staffTranslator } from "../src/i18n/staff-messages";
import { signedInAsOwner, test } from "./fixtures";
import type { AuditPrintCapture } from "./visual-audit-capture";

const staff = staffTranslator("en-US");

export function registerPrintAuditCaptures(capturePrint: AuditPrintCapture) {
  test.describe("print — additional document states", () => {
    signedInAsOwner();
    test.use({ viewport: { width: 816, height: 1056 } });

    test("the work-order claim tag prints its actual paper layout", async ({ page }) => {
      await page.goto("/shop/blue-mantis/gear/work-orders");
      await page
        .getByRole("link", { name: /Breathes wet at depth/ })
        .first()
        .click();
      await page.getByRole("link", { name: staff("workOrders.detail.claimTag") }).click();
      // This printable document deliberately has no main landmark.
      await page.getByRole("heading", { name: staff("workOrders.tag.piecesHeading") }).waitFor();
      await capturePrint(page, "work-order-claim-tag");
    });
  });
}
