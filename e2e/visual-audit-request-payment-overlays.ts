import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { daysFromNow } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import {
  createTrip,
  openNewGuestForm,
  openRosterRow,
  openTripFromBoard,
  openTripTab,
} from "./trip-page-helpers";
import type { AuditCapture } from "./visual-audit-capture";

const diverCopy = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");
const NAMESAKE = "Jordan Alexanderson";
const namesakeEmail = (index: number) => `jordan.review.${index}@example.com`;

/** Each duplicate is created through the counter's actual confirmation door. */
async function addNamesake(page: Page, shopSlug: string, index: number) {
  await page.goto(`/shop/${shopSlug}/divers?add=1`);
  await page
    .getByRole("heading", { level: 2, name: staffCopy("divers.page.newDiverTitle") })
    .waitFor();
  await page.getByLabel(staffCopy("divers.page.fullNameLabel")).fill(NAMESAKE);
  await page.getByLabel(staffCopy("divers.page.emailLabel")).fill(namesakeEmail(index));
  await page.getByRole("button", { name: staffCopy("divers.page.addDiver"), exact: true }).click();
  if (index > 1) {
    await page.getByRole("heading", { name: /^Is this the same Jordan Alexanderson/ }).waitFor();
    await page.getByRole("button", { name: staffCopy("divers.page.confirmMatchesSubmit") }).click();
  }
  await page.waitForURL(new RegExp(`/shop/${shopSlug}/divers/[0-9a-f-]{36}(?:\\?|$)`));
}

export function registerRequestPaymentOverlayAuditCaptures(
  capture: AuditCapture,
  flowTimeout: number,
) {
  test.describe("light mode — held-identity editors", () => {
    test.use({
      colorScheme: "light",
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "reef-review-identity-editors",
    });

    test("a held seat's Different person form renders its age and contact fields", async ({
      page,
      privateShop,
    }) => {
      await page.goto(`/shop/${privateShop.slug}/schedule/board`);
      await openTripFromBoard(page, "Night Dive — City of Washington");
      await openTripTab(page, "Trip");
      await openRosterRow(page, "June Park");
      const row = (await rosterRow(page, "June Park")).first();
      const split = row
        .getByTestId("identity-check")
        .locator('details:has(input[name="fullName"])');
      await openIfClosed(split);
      await expect(split.getByLabel(staffCopy("shared.identityCheck.newNameLabel"))).toHaveValue(
        "Hana Park",
      );
      await capture(page, "held-seat-different-person-editor", "light");
      await split.getByRole("button", { name: staffCopy("shared.identityCheck.split") }).click();
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: staffCopy("trips.notices.identitySplitAgeUnstated") }),
      ).toBeVisible();
      await openIfClosed(split);
      await capture(page, "held-seat-different-person-age-refusal", "light");
    });

    test("a same-name hold offers unselected alternate records and an intentional radio choice", async ({
      page,
      privateShop,
    }) => {
      // Three real diver writes, trip creation and the held booking are one
      // setup journey; the existing visual flow budget covers those actions.
      test.setTimeout(flowTimeout);
      for (const index of [1, 2, 3]) await addNamesake(page, privateShop.slug, index);
      const title = "Identity review reef morning";
      await createTrip(page, {
        shopSlug: privateShop.slug,
        title,
        date: daysFromNow(6),
        departsAt: "09:00",
        returnsAt: "11:30",
        capacity: 6,
      });
      await page.goto(`/shop/${privateShop.slug}/schedule/board`);
      await openTripFromBoard(page, title);
      await openTripTab(page, "Trip");
      await openNewGuestForm(page);
      await page.getByLabel(staffCopy("divers.page.fullNameLabel")).fill(NAMESAKE);
      // This trip hand-entry door requires contact details before its on-file prompt.
      await page
        .getByLabel(staffCopy("divers.page.emailLabel"), { exact: true })
        .fill("jordan.booking.review@example.com");
      await page.getByRole("button", { name: staffCopy("trips.addDiver.addToTrip") }).click();
      await page.getByRole("heading", { name: /^Is this the same Jordan Alexanderson/ }).waitFor();
      await page
        .getByRole("listitem")
        .filter({ hasText: namesakeEmail(1) })
        .getByRole("button", { name: NAMESAKE, exact: true })
        .click();
      await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: staffCopy("trips.notices.diverAddedIdentityUnconfirmed") }),
      ).toBeVisible();
      const row = await rosterRow(page, NAMESAKE);
      await expect(row.getByTestId("identity-check")).toBeVisible();
      await expect(row.getByRole("button", { name: `Same person as ${NAMESAKE}` })).toBeVisible();
      await openRosterRow(page, NAMESAKE);
      const choices = row
        .getByTestId("identity-check")
        .locator('details:has(input[name="toPersonId"])');
      await openIfClosed(choices);
      const radios = choices.getByRole("radio", { name: NAMESAKE, exact: true });
      await expect(radios).toHaveCount(2);
      await expect(choices.locator('input[name="toPersonId"]:checked')).toHaveCount(0);
      await capture(page, "held-seat-alternate-records-unselected", "light");
      await radios.first().check();
      await expect(radios.first()).toBeChecked();
      await capture(page, "held-seat-alternate-record-selected", "light");
    });
  });

  test.describe("light mode — code and payment editors", () => {
    test.use({
      colorScheme: "light",
      viewport: { width: 1280, height: 800 },
      privateShopSlug: "reef-review-payment-editors",
    });

    test("the New code composer renders its fields and the disabled-provider refusal", async ({
      page,
      privateShop,
      request,
    }) => {
      await seedFacts(request, ["stripeAccount"], { slug: privateShop.slug });
      await page.goto(`/shop/${privateShop.slug}/promos?add=1`);
      const composer = page.locator("#new-code");
      await composer.waitFor();
      await composer
        .getByRole("textbox", {
          name: `${staffCopy("promos.fields.code")} ${staffCopy("promos.fields.codeHint")}`,
          exact: true,
        })
        .fill("REEFREVIEW15");
      await composer
        .getByRole("spinbutton", { name: staffCopy("promos.fields.discount"), exact: true })
        .fill("15");
      await capture(page, "promo-new-code-composer", "light");
      await composer
        .getByRole("button", { name: staffCopy("promos.createCode"), exact: true })
        .click();
      await page.getByText(staffCopy("promos.notice.stripeFailed"), { exact: true }).waitFor();
      const failed = page
        .locator("li")
        .filter({ hasText: "REEFREVIEW15" })
        .filter({ visible: true });
      await expect(
        failed.getByText(staffCopy("promos.status.failed"), { exact: true }),
      ).toBeVisible();
      await capture(page, "promo-new-code-provider-refusal", "light");
    });

    test("an open non-demo invoice expands the real Charge to room editor", async ({
      page,
      privateShop,
      request,
    }) => {
      // The fact leaves the shop real-shaped; the private-shop teardown still
      // drops it, because this server remembers converting it.
      const chargeToRoomInvoice = factValue(
        await seedFacts(request, ["stripeAccount", "chargeToRoomInvoice"], {
          slug: privateShop.slug,
        }),
        "chargeToRoomInvoice",
      );
      await page.goto(`/shop/${privateShop.slug}/orders/${chargeToRoomInvoice.orderId}`);
      await page.getByRole("heading", { level: 1, name: "Nina Patel" }).waitFor();
      const room = page.locator('details:has(input[name="roomNumber"])');
      await openIfClosed(room);
      await room
        .getByLabel(staffCopy("orders.detail.recordPayment.roomNumber"), { exact: true })
        .fill("214B");
      await room
        .getByLabel(`${staffCopy("orders.detail.recordPayment.roomHotel")} (optional)`, {
          exact: true,
        })
        .fill("Harbor House Resort");
      await room
        .getByRole("button", { name: staffCopy("orders.detail.recordPayment.roomConfirm") })
        .waitFor();
      await capture(page, "order-charge-to-room-editor", "light");
    });
  });

  test.describe("light mode — public date-request outcomes", () => {
    test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });

    test("the schedule request renders More details, inline refusal and its sent replacement", async ({
      page,
    }) => {
      await page.goto("/s/blue-mantis");
      const request = page.locator("#request-a-date");
      await openIfClosed(request);
      await request
        .locator("summary")
        .filter({ hasText: diverCopy("inquiry.moreDetails") })
        .click();
      await request.getByLabel(diverCopy("inquiry.alternateDate")).fill("2027-03-13");
      await request.getByLabel(diverCopy("inquiry.whereYouAreUpTo")).selectOption("certified");
      await request
        .getByLabel(diverCopy("inquiry.anythingElse"))
        .fill("Two morning dives, with time to return to the hotel by lunch");
      await capture(page, "date-request-more-details-editor", "light");
      await request.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
      await request
        .getByText(diverCopy("inquiry.errors.interestRequired"), { exact: true })
        .waitFor();
      await request
        .getByText(diverCopy("inquiry.errors.contactRequired"), { exact: true })
        .waitFor();
      await capture(page, "date-request-inline-refusal", "light");
      await request.getByLabel(diverCopy("inquiry.whatToDive")).fill("Two dives on the Duane");
      await request.getByLabel(diverCopy("inquiry.yourEmail")).fill("wreck.review@example.com");
      await request.getByLabel(diverCopy("inquiry.preferredDate")).fill("2027-03-06");
      await request.getByRole("button", { name: diverCopy("inquiry.send"), exact: true }).click();
      await request.getByText(diverCopy("inquiry.sentHeading"), { exact: true }).waitFor();
      await capture(page, "date-request-sent-replacement", "light");
    });
  });
}
