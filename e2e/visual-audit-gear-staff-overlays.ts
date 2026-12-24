import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow } from "./helpers";
import type { AuditCapture } from "./visual-audit-capture";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/** Open controls whose resting pages already have their own captures. */
export function registerGearStaffOverlayAuditCaptures(capture: AuditCapture) {
  test.describe("light mode — gear record editors and overlays", () => {
    signedInAsOwner();
    test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });

    test("the pull-for-service dialog renders the unit's own reason field", async ({ page }) => {
      await page.goto("/shop/blue-mantis/gear");
      await page.getByRole("link", { name: "BCD #6", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "BCD #6" }).waitFor();
      await page.getByRole("button", { name: staff("gear.unit.status.pull") }).click();
      const dialog = page.getByRole("dialog", { name: staff("gear.unit.status.pull") });
      await dialog.getByLabel(staff("gear.unit.status.pullNote")).fill("Dump valve leaks");
      await capture(page, "gear-pull-for-service-dialog", "light");
    });

    test("the unit's service log opens its date and clock fields together", async ({ page }) => {
      await page.goto("/shop/blue-mantis/gear");
      await page.getByRole("link", { name: "Reg #1", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "Reg #1" }).waitFor();
      const service = page.getByRole("region", {
        name: staff("gear.unit.service.title"),
        exact: true,
      });
      await service
        .locator("summary")
        .filter({ hasText: staff("gear.unit.service.logDoor") })
        .click();
      await service.getByLabel(staff("gear.unit.service.note")).waitFor();
      await capture(page, "gear-log-service-editor", "light");
    });

    test("the unit's service history renders a saved bench entry", async ({ page }) => {
      await page.goto("/shop/blue-mantis/gear");
      await page.getByRole("link", { name: "Reg #1", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "Reg #1" }).waitFor();
      const service = page.getByRole("region", {
        name: staff("gear.unit.service.title"),
        exact: true,
      });
      await service
        .locator("summary")
        .filter({ hasText: staff("gear.unit.service.logDoor") })
        .click();
      await service
        .getByLabel(staff("gear.unit.service.note"))
        .fill("Second stage rebuilt on the bench");
      await service.getByRole("button", { name: staff("gear.unit.service.log") }).click();
      await expect(page.getByRole("status").filter({ hasText: "Logged" })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Logged" })).toBeHidden();
      await service
        .locator("summary")
        .filter({ hasText: staff("workOrders.detail.historyHeading") })
        .click();
      await service.getByText("Second stage rebuilt on the bench", { exact: true }).waitFor();
      await capture(page, "gear-service-history-open", "light");
    });

    test("the unit's notes editor opens beside the existing record", async ({ page }) => {
      await page.goto("/shop/blue-mantis/gear");
      await page.getByRole("link", { name: "Reg #1", exact: true }).click();
      await page.getByRole("heading", { level: 1, name: "Reg #1" }).waitFor();
      const notes = page.locator("details").filter({
        has: page.locator("summary").filter({ hasText: staff("gear.unit.notes.addLabel") }),
      });
      await notes
        .locator("summary")
        .filter({ hasText: staff("gear.unit.notes.addLabel") })
        .click();
      await notes.getByLabel(staff("gear.unit.notes.addLabel")).fill("Mouthpiece needs replacing");
      await capture(page, "gear-add-note-editor", "light");
    });
  });

  test.describe("light mode — staffing shift editors", () => {
    test.use({
      colorScheme: "light",
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "reef-review-shifts",
    });

    test("adding a shift and opening its Remove action render in their own day", async ({
      page,
      privateShop,
    }) => {
      await page.goto(`/shop/${privateShop.slug}/staffing?view=plan`);
      await page.getByRole("heading", { level: 1, name: "Schedule" }).waitFor();
      const form = page.locator("details", {
        has: page.locator(`input[name="date"][value="${daysFromNow(2)}"]`),
      });
      await form.locator("> summary").click();
      await form.getByLabel("Staff member").selectOption({ label: "Keiko Tanaka" });
      await form.getByLabel(staff("staffing.addShift.starts")).fill("01:00");
      await form.getByLabel(staff("staffing.addShift.ends")).fill("01:30");
      await form.getByLabel("Note").fill("Boat 2");
      await capture(page, "staffing-add-shift-editor", "light");
      await form.getByRole("button", { name: staff("staffing.addShift.submit") }).click();
      await expect(page.getByText(staff("staffing.notice.shiftSaved"))).toBeVisible();
      // The toast leaves on a real 4-second timer: whether the first width
      // caught it depended on how long the capture took (two one-worker runs
      // of one tree disagreed at vw-390). The shift is the subject.
      await expect(page.getByText(staff("staffing.notice.shiftSaved"))).toBeHidden();
      // The form lives on the Shifts tab; the week it adds to is the Crew tab.
      // The phone calendar opens one day, so open the day the shift is on.
      const shiftDay = daysFromNow(2);
      await page.goto(`/shop/${privateShop.slug}/staffing?week=${shiftDay}&day=${shiftDay}`);
      const week = page.getByRole("region", { name: staff("staffing.week.ariaLabel") });
      await week.getByText("Boat 2", { exact: true }).first().waitFor();
      await capture(page, "staffing-shift-remove-disclosure", "light", {
        // The grid has a disclosure; the phone day-list keeps Remove in the
        // shift's own "⋯" (visual review A40). Locate the shift in the
        // visible layout after each resize.
        beforeShot: async () => {
          const shift = week
            .locator("details, li")
            .filter({ hasText: "Boat 2" })
            .filter({ visible: true });
          await expect(shift).toHaveCount(1);
          const summary = shift.locator("> summary");
          if ((await summary.count()) > 0) {
            if (!(await shift.evaluate((element) => element.hasAttribute("open")))) {
              await summary.click();
            }
          } else {
            // A phone row can hold several shifts for this person. Scope the
            // menu to the shift whose note was created above.
            const shiftLine = shift.getByText("Boat 2", { exact: true }).locator("../..");
            const menu = shiftLine.getByRole("button", { name: /^Shift for Keiko Tanaka on / });
            if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
            await expect(
              shiftLine.getByRole("button", { name: "Remove", exact: true }),
            ).toBeVisible();
          }
          if ((await summary.count()) > 0)
            await expect(shift.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
        },
      });
    });
  });

  test.describe("light mode — public language chooser", () => {
    test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });

    test("the public header's language picker shows the current language and alternatives", async ({
      page,
    }) => {
      await page.goto("/s/blue-mantis");
      const header = page.getByRole("banner");
      await header.getByRole("button", { name: diver("shopChrome.languageAriaLabel") }).click();
      await expect(
        header.getByRole("button", {
          name: staff("settings.diverMessages.languages.en-US"),
          exact: true,
        }),
      ).toHaveAttribute("aria-current", "true");
      await header.getByRole("button", { name: "Español", exact: true }).waitFor();
      await capture(page, "public-language-picker-open", "light");
    });
  });
}
