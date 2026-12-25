import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { seedFacts } from "./shop-facts";
import { findTripOnBoard } from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const promosNotAuthorizedCopy = staffTranslator("en-US")("shared.refusal.promosNotAuthorized");
const stripeHintCopy = diverTranslator("en-US")("booking.stripeHint");

/** The composer is a panel the header's "New code" opens; every spec that types a code opens it first. */
async function openNewCodeForm(page: Page) {
  await page.getByRole("link", { name: staff("promos.newCode.heading") }).click();
  await expect(page.locator("#new-code")).toBeVisible();
}

// The fleet has no real STRIPE_SECRET_KEY, so a create always fails at Stripe and the row reads `failed`.

test("the promo page is owner/manager work, not open to every staff member", async ({ page }) => {
  await page.goto("/shop/blue-mantis/promos");
  await expect(page).toHaveURL(/\/sign-in/);
});

test.describe("as captain", () => {
  signedInAs("captain");

  test("a non-owner is bounced with the promo-specific refusal, not a generic one", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/promos");
    // FlashParams strips `?notice=` via history.replaceState, so the rendered banner is the signal.
    await expect(page).toHaveURL(/\/shop\/blue-mantis(\?.*)?$/);
    // The text filter keeps Next's `#__next-route-announcer__` live region out.
    const flash = page.getByRole("status").filter({ hasText: "Promo codes are limited" });
    await expect(flash).toContainText(promosNotAuthorizedCopy);
    await expect(flash).not.toContainText(
      staffTranslator("en-US")("settings.main.notice.notAuthorized"),
    );
    await expect(flash).not.toContainText(
      staffTranslator("en-US")("settings.main.paymentsGate.notice"),
    );
    await expect(flash).not.toContainText("Shop settings are managed by the owner");
  });
});

test.describe("as owner", () => {
  signedInAsOwner();

  test("an owner sees the shop's codes with their scope, window, and redemption count", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/promos");
    await expect(
      page.getByRole("heading", { name: staff("settings.main.groups.money") }),
    ).toBeVisible();

    const standing = page.locator("li").filter({ hasText: "REEF10" }).filter({ visible: true });
    await expect(standing.getByText("10% off")).toBeVisible();
    await expect(standing.getByText(/Trips and courses/)).toBeVisible();
    await expect(standing.getByText(/Redeemed 1 time/)).toBeVisible();

    const live = page.getByRole("list", { name: staff("promos.group.live") });
    await expect(live.locator("li").filter({ hasText: "REEF10" })).toHaveCount(1);
    await expect(page.getByText(staff("promos.group.live"), { exact: true })).toHaveCount(1);

    const ended = page.getByRole("list", { name: staff("promos.group.ended") });
    await expect(ended.locator("li").filter({ hasText: "OPENWATER25" })).toHaveCount(1);
    await expect(page.getByText("Not live right now")).toHaveCount(0);
  });

  test("Discounts keeps the new-code door visible and explains required setup", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/promos");
    await expect(
      page.locator("li").filter({ hasText: "REEF10" }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(page.getByRole("link", { name: staff("promos.newCode.heading") })).toBeVisible();
    await openNewCodeForm(page);
    await expect(page.getByText(/before creating a code/)).toBeVisible();
  });

  test("a code Stripe never minted is kept as failed evidence, and cannot be switched on", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["stripeAccount"]);
    await page.goto("/shop/blue-mantis/promos");
    await openNewCodeForm(page);

    await page.getByRole("textbox", { name: staff("promos.fields.code") }).fill("E2ETEST");
    await page.getByRole("spinbutton", { name: staff("promos.fields.discount") }).fill("15");
    await page.getByRole("button", { name: staff("promos.createCode") }).click();
    await expect(page.getByText(/Stripe didn’t create that code/)).toBeVisible();

    const failed = page.locator("li").filter({ hasText: "E2ETEST" }).filter({ visible: true });
    await expect(failed.getByText(staff("promos.status.failed"))).toBeVisible();
    // No switch-on/off affordance: enabling it would validate locally then
    // fail at checkout, which is worse than staying visibly broken. "Copy
    // code", "Try again", and "Delete" are all legitimate for a failed row.
    await expect(failed.getByRole("button", { name: /^Switch/ })).toHaveCount(0);
  });

  test("a fixed-amount code says it comes off once per booking", async ({ page, request }) => {
    // Owner decision 2026-10-09 (amendment to ADR 20260729-shop-promo-codes):
    // "$20 off" is per booking, not per diver. The row says so in its own
    // words, even when Stripe refused to mint it.
    await seedFacts(request, ["stripeAccount"]);
    await page.goto("/shop/blue-mantis/promos");
    await openNewCodeForm(page);

    await page.getByRole("textbox", { name: staff("promos.fields.code") }).fill("E2EFLAT");
    await page
      .getByRole("combobox", { name: staff("promos.fields.discountKind") })
      .selectOption("amount");
    await page.getByRole("spinbutton", { name: staff("promos.fields.discount") }).fill("20");
    await page.getByRole("button", { name: staff("promos.createCode") }).click();

    const row = page.locator("li").filter({ hasText: "E2EFLAT" }).filter({ visible: true });
    await expect(row.getByText("$20 off each booking")).toBeVisible();
  });

  test("a code that already exists is refused on the Code box, not in a banner", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["stripeAccount"]);
    await page.goto("/shop/blue-mantis/promos");

    // REEF10 is seeded, so this is a genuine duplicate.
    await expect(page.getByRole("textbox", { name: staff("promos.fields.code") })).toHaveCount(0);
    await openNewCodeForm(page);
    await page.getByRole("textbox", { name: staff("promos.fields.code") }).fill("REEF10");
    await page.getByRole("spinbutton", { name: staff("promos.fields.discount") }).fill("15");
    await page.getByRole("button", { name: staff("promos.createCode") }).click();

    const codeBox = page.getByRole("textbox", { name: staff("promos.fields.code") });
    await expect(codeBox).toHaveAttribute("aria-invalid", "true");
    const describedBy = await codeBox.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    // By attribute, not `#id`: React's `useId()` output is not a bare CSS id.
    await expect(page.locator(`[id="${describedBy}"]`)).toContainText(/already/i);
    await expect(codeBox).toBeFocused();
  });

  test("deleting a failed code can be undone from the toast, which re-runs Stripe creation", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["stripeAccount"]);
    await page.goto("/shop/blue-mantis/promos");

    await openNewCodeForm(page);
    await page.getByRole("textbox", { name: staff("promos.fields.code") }).fill("E2EUNDO");
    await page.getByRole("spinbutton", { name: staff("promos.fields.discount") }).fill("15");
    await page.getByRole("button", { name: staff("promos.createCode") }).click();
    await expect(page.getByText(/Stripe didn’t create that code/)).toBeVisible();
    const failed = page.locator("li").filter({ hasText: "E2EUNDO" }).filter({ visible: true });
    await expect(failed.getByText(staff("promos.status.failed"))).toBeVisible();

    await failed.getByRole("button", { name: staff("promos.delete") }).click();
    await expect(
      page.locator("li").filter({ hasText: "E2EUNDO" }).filter({ visible: true }),
    ).toHaveCount(0);
    const toast = page.getByRole("status");
    await expect(toast.getByText("Code deleted")).toBeVisible();

    // Undo re-runs Stripe creation, which fails here for the same reason the create did.
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(/Couldn’t restore that code/)).toBeVisible();
    await expect(
      page
        .locator("li")
        .filter({ hasText: "E2EUNDO" })
        .filter({ visible: true })
        .getByText(staff("promos.status.failed")),
    ).toBeVisible();
  });

  test("a code the shop switched off stops being live", async ({ page }) => {
    await page.goto("/shop/blue-mantis/promos");
    const standing = page.locator("li").filter({ hasText: "REEF10" });
    await standing.getByRole("button", { name: staff("promos.switchOff") }).click();
    await expect(page.getByText(/Code switched off/)).toBeVisible();
    await expect(
      page
        .locator("li")
        .filter({ hasText: "REEF10" })
        .filter({ visible: true })
        .getByText(staff("promos.status.disabled")),
    ).toBeVisible();
  });

  /** The reset leaves promo codes alone, so REEF10's state is whatever an earlier test left; drive it. */
  async function setSeededCodeLive(page: Page, live: boolean) {
    await page.goto("/shop/blue-mantis/promos");
    const row = page.locator("li").filter({ hasText: "REEF10" }).filter({ visible: true });
    // `count()` does not auto-wait: straight after `goto`, behind `loading.tsx`, it answers 0 and skips the click.
    await expect(row).toBeVisible();
    const target = row.getByRole("button", {
      name: live ? staff("promos.switchOn") : staff("promos.switchOff"),
    });
    if ((await target.count()) > 0) {
      await target.click();
      await expect(page.getByText(live ? /Code switched on/ : /Code switched off/)).toBeVisible();
    }
    const settled = page.locator("li").filter({ hasText: "REEF10" }).filter({ visible: true });
    if (live) {
      await expect(
        page
          .getByRole("list", { name: staff("promos.group.live") })
          .locator("li")
          .filter({ hasText: "REEF10" }),
      ).toHaveCount(1);
      await expect(settled.getByText(staff("promos.status.disabled"))).toHaveCount(0);
    } else {
      await expect(settled.getByText(staff("promos.status.disabled"))).toBeVisible();
    }
  }

  /**
   * Pay-at-booking needs a priced trip, a Stripe account and a public origin. No seeded upcoming
   * departure has a price, so the trip is created. The caller seeds `stripeAccount` (or not).
   * Returns on the diver's public page with the staff cookies cleared.
   */
  async function pricedTripAsVisitor(page: Page, title: string) {
    await page.goto("/shop/blue-mantis/schedule/board?add=full");
    await page.getByLabel(staff("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staff("schedule.builder.date")).fill(daysFromNow(6));
    await page.getByLabel(staff("schedule.builder.departs")).fill("08:00");
    await page.getByLabel(staff("schedule.builder.returns")).fill("11:30");
    await page.getByLabel(staff("schedule.builder.seats")).fill("6");
    await page.getByLabel(/Price per diver/).fill("120");
    await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
    await expect(page.getByRole("status")).toBeVisible();

    const tripLink = await findTripOnBoard(page, "blue-mantis", title);
    const tripId = (await tripLink.getAttribute("href"))?.split("/").at(-1);
    expect(tripId).toBeTruthy();

    // A signed-in staff member is redirected off the public page, so drop the session.
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    // The booking form is controlled, so wait for hydration before typing.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
  }

  // story: PAY-02
  test("a diver on a payable trip gets the promo box, and the shop's live code is accepted", async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    await seedFacts(request, ["stripeAccount"]);
    await setSeededCodeLive(page, true);
    await pricedTripAsVisitor(page, `Promo Live Check ${e2eNow().getTime()}`);

    // The term is screen-reader-only when the summary states the amount: follow its
    // description-list association rather than matching both copies of the label.
    const dueNow = page
      .locator("dl > div")
      .filter({ has: page.locator("dt").filter({ hasText: /^Due now$/ }) })
      .getByRole("definition");
    await expect(dueNow.getByText("$120", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Book and pay/ })).toBeVisible();
    await expect(page.getByText(stripeHintCopy)).toBeVisible();

    const promoField = page.getByLabel(diver("booking.promoLabel"));
    await expect(promoField).toBeVisible();
    await expect(page.getByText(diver("booking.promoHint"))).toBeVisible();

    // REEF10 is resolved before the party is booked, so acceptance is the absence of a refusal.
    await page.getByLabel("Name", { exact: true }).fill("Promo Diver");
    await page
      .getByLabel("Email", { exact: true })
      .fill(`promo-live-${e2eNow().getTime()}@example.com`);
    await promoField.fill("reef10");
    await page.getByRole("button", { name: /^Book and pay/ }).click();

    // Without a real STRIPE_SECRET_KEY checkout fails closed to book-now-pay-later
    // (20260721-checkout-at-booking); the seat is what is asserted.
    await expect(page.getByRole("heading", { name: /You’ve got a seat, Promo/ })).toBeVisible();
    await expect(page.getByText(diver("booking.fieldErrors.promoInvalid"))).toHaveCount(0);
  });

  // A spent real code (OPENWATER25) and an unknown one must be the same string: no oracle for a shop's codes.
  // story: PAY-02
  test("a spent code and a code that never existed are refused identically", async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    await seedFacts(request, ["stripeAccount"]);
    await setSeededCodeLive(page, true);
    await pricedTripAsVisitor(page, `Promo Refusal Check ${e2eNow().getTime()}`);
    const promoField = page.getByLabel(diver("booking.promoLabel"));
    await expect(promoField).toBeVisible();
    await page.getByLabel("Name", { exact: true }).fill("Refused Diver");
    await page
      .getByLabel("Email", { exact: true })
      .fill(`promo-refused-${e2eNow().getTime()}@example.com`);

    const bookButton = page.getByRole("button", { name: /^Book and pay/ });
    const refusal = page.getByText(diver("booking.fieldErrors.promoInvalid"));

    await promoField.fill("OPENWATER25");
    await bookButton.click();
    await expect(refusal).toBeVisible();
    await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toHaveCount(0);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Refused Diver");
    const spentMessage = await refusal.textContent();

    await promoField.fill("NOSUCHCODE99");
    await bookButton.click();
    await expect(refusal).toBeVisible();
    expect(await refusal.textContent()).toBe(spentMessage);
    await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toHaveCount(0);
  });

  // With REEF10 switched off the shop has no live code, so no box (20261005-optional-shop-features).
  // story: PAY-02
  test("a payable trip shows no promo box while the shop has no live code", async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    await seedFacts(request, ["stripeAccount"]);
    await setSeededCodeLive(page, false);
    await pricedTripAsVisitor(page, `Promo None Live ${e2eNow().getTime()}`);
    await expect(page.getByRole("button", { name: /^Book and pay/ })).toBeVisible();
    await expect(page.getByLabel(diver("booking.promoLabel"))).toHaveCount(0);
  });

  test("a shop that can't take a card books without a payment step or a promo box", async ({
    page,
  }) => {
    test.setTimeout(45_000);
    // No `stripeAccount` fact: the demo shop is unconnected, so pay-at-booking stays off.
    await pricedTripAsVisitor(page, `Promo Unconnected Check ${e2eNow().getTime()}`);
    await expect(
      page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }),
    ).toBeVisible();
    await expect(page.getByLabel(diver("booking.promoLabel"))).toHaveCount(0);
    await expect(page.getByText(diver("booking.promoHint"))).toHaveCount(0);
    await expect(page.getByText(stripeHintCopy)).toHaveCount(0);
  });
});
