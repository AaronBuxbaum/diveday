import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import {
  bookASeatAndOpenThread,
  choosePartySize,
  e2eNow,
  openFirstBookableScheduleTrip,
  openNamedScheduleTrip,
  payCheckoutThroughWebhook,
  threadStatus,
} from "./helpers";
import { seedFacts } from "./shop-facts";

// Sentences come from the bundles by key, so a rewording does not break the walk.
const diver = diverTranslator("en-US");

// CR-003, restated against the destination booking actually has (ADR
// 20260820-one-page-after-booking): the page a booked diver lands on is
// authorized by a signed `readiness` capability in the path, never by a raw
// booking id — a tampered token must reveal nothing, and the `?booking=` branch
// it replaced must be gone rather than merely unused.
// story: READY-02
test("a tampered readiness token reveals nothing, and ?booking= no longer opens a door", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  await openNamedScheduleTrip(page, "Two-Tank Reef — Christ of the Abyss");
  // The booking form is controlled, so wait for hydration before typing.
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByRole("textbox", { name: "Name" }).fill("Casey Ford");
  await page
    .getByRole("textbox", { name: "Email" })
    .fill(`casey-${e2eNow().getTime()}@example.com`);
  const tripUrl = page.url();
  await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
  await expect(page).toHaveURL(/\/ready\//);
  await expect(page.getByRole("heading", { name: /You’ve got a seat, Casey/ })).toBeVisible();

  const realToken = new URL(page.url()).pathname.split("/").pop();
  expect(realToken).toBeTruthy();

  // A garbage token in the same position must not open the booking.
  await page.goto("/ready/not-a-real-token?booked=1");
  await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).not.toBeVisible();
  await expect(page.getByRole("heading", { name: /This link no longer works/ })).toBeVisible();

  // And the branch this replaced is gone: a real, live capability presented in
  // the old `?booking=` slot on the trip page opens nothing at all. It is the
  // wrong purpose for that param, the param is only read inside the embed now,
  // and no unframed booking mints a `confirm` token in the first place.
  await page.goto(`${tripUrl}?booking=${realToken}`);
  await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).not.toBeVisible();
  await expect(page.getByRole("heading", { name: diver("booking.heading") })).toBeVisible();
});

/**
 * **J6 — a diver finds the shop** (ADR
 * 20260827-clearwater-surface-language, decision 8; the canvas SPEC's journey
 * table). On a phone the shopfront stacks: the shop's own name and line, then
 * the next boat as a bookable object with the page's one primary, then the
 * week at one line per departure. One tap gets a diver into the booking form
 * they would otherwise have had to find by reading fifteen stacked cards.
 */
test.describe("the shopfront on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // story: BOOK-07
  test("leads with the shop, then the next boat, then the booking form", async ({ page }) => {
    await page.goto("/s/blue-mantis");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Schedule");
    await expect(page.getByText(DEMO_SHOP_BRAND.tagline)).toBeVisible();

    const list = page.getByRole("list", { name: diver("schedule.tripListLabel") });
    await expect(list.locator("summary").first()).toBeVisible();
    await openFirstBookableScheduleTrip(page);

    await expect(page).toHaveURL(/\/s\/blue-mantis\/trips\/[0-9a-f-]{36}$/);
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await choosePartySize(page, 2);
    const bookingSummary = page.getByRole("status", { name: diver("booking.money.summaryLabel") });
    await expect(bookingSummary).toContainText("2 people");
    await expect(bookingSummary).toContainText(/E[DS]T/);
    await expect(
      page.getByRole("button", { name: diver("booking.bookSeats", { count: 2 }), exact: true }),
    ).toBeVisible();
    await expect(page.getByText(diver("booking.payLater"), { exact: true })).toBeVisible();
    const itinerary = page.getByRole("heading", {
      name: diverTranslator("en-US")("trip.theDay"),
      exact: true,
    });
    await expect(itinerary).toBeVisible();
    expect(
      await itinerary.evaluate((heading) => {
        const booking = document.getElementById("book");
        return Boolean(
          booking && heading.compareDocumentPosition(booking) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
    ).toBe(true);
  });
});

/**
 * **A stale link is the most likely first impression a diver ever has of a
 * shop**, because links outlive the departures they point at — a flyer, a
 * saved message, an Instagram post from last season.
 *
 * Before issue #765 this fell through to the app-wide 404: no shop chrome, the
 * word DIVEDAY above the heading, and one button to DiveDay's *sales*
 * homepage. The assertions below are the three halves of that fix — the shop is
 * still on the screen, the way onward is that shop's own board, and DiveDay's
 * marketing door is not offered to a diver at all — and, ahead of them, the
 * status. The three body assertions were green from the day #765 landed while
 * the response said 200, so the link a crawler followed stayed indexed and the
 * flyer kept sending divers to a page search engines still advertised. A
 * refusal a person reads and a refusal a machine reads are two facts, and this
 * test only ever checked one of them.
 */
// story: BOOK-08
test("a dead departure link keeps the diver at the shop they were trying to reach", async ({
  page,
}) => {
  // A valid slug with a trip id that resolves to nothing — the shape of a
  // deleted departure and of a URL retyped off a flyer alike.
  const dead = "/s/blue-mantis/trips/00000000-0000-4000-8000-000000000000";
  const response = await page.goto(dead);
  expect(response?.status(), dead).toBe(404);

  await expect(page.getByRole("heading", { name: diver("notFound.shop.heading") })).toBeVisible();
  // The shop's own chrome, from the namespace layout: whose page this is, and
  // the nav a diver can carry on browsing from.
  await expect(
    page.getByRole("banner").getByText(diver("notifications.whatsappTemplate.exampleShopName")),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: diver("notFound.findBooking") })).toHaveCount(0);

  await page.getByRole("link", { name: diver("ready.cancelledSeeSchedule") }).click();
  await expect(page).toHaveURL(/\/s\/blue-mantis$/);
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
});

/**
 * **A path under a shop that names no page at all is that shop's dead link
 * too** (UX review 2026-10-10, item 11). Next answered it 404 already, but from
 * the root boundary, which knows no shop: DiveDay's eyebrow and a "Back to the
 * homepage" button into DiveDay's sales site, for a diver who was on a shop's
 * link. The edge now refuses it as the shop's own.
 */
// story: BOOK-08
test("a mistyped page under a shop keeps the diver at that shop", async ({ page }) => {
  const dead = "/s/blue-mantis/anything-wrong";
  const response = await page.goto(dead);
  expect(response?.status(), dead).toBe(404);

  await expect(page.getByRole("heading", { name: diver("notFound.shop.heading") })).toBeVisible();
  await expect(
    page.getByRole("banner").getByText(diver("notifications.whatsappTemplate.exampleShopName")),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: diver("notFound.findBooking") })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: diver("ready.cancelledSeeSchedule") }),
  ).toHaveAttribute("href", "/s/blue-mantis");
});

/**
 * **A card payment at booking settles the seat** (ADR
 * 20260721-checkout-at-booking). The booking form opens a Stripe Checkout and
 * the seat is paid only when Stripe says so: a `checkout.session.completed`
 * with `payment_status: "paid"` on the real webhook. This fleet has no Stripe
 * key, so the form falls back to pay-later and the `bookingCheckout` fact opens
 * the checkout the form would have; the signed event does the rest.
 *
 * A shop of its own (ADR 20260815-per-test-private-shops): connecting a
 * Stripe account is shop configuration.
 */
// story: PAY-01
test("a diver's card payment at booking settles their Pay step", async ({
  page,
  request,
  privateShop,
}) => {
  test.setTimeout(90_000);
  const SHOP = privateShop.slug;
  const email = "carla.card@example.com";

  await page.goto(`/s/${SHOP}`);
  await openFirstBookableScheduleTrip(page);
  await bookASeatAndOpenThread(page, "Carla Card", email);
  const thread = page.url();
  // Visible only: a preserved `<Activity>` copy of the thread carries the same
  // hook, and strict mode refuses the pair (see `openThreadStep` in helpers).
  const pay = page.locator("li[data-thread-step='pay']").filter({ visible: true });
  // This departure does not gate on payment, so an unpaid seat shows no Pay
  // step at all; money that settles earns one, done.
  const settled = page.locator("li[data-thread-step='pay'][data-step-state='done']");
  await expect(threadStatus(page)).toBeVisible();
  await expect(settled).toHaveCount(0);

  const checkout = factValue(
    await seedFacts(request, ["stripeAccount", { name: "bookingCheckout", email }], { slug: SHOP }),
    "bookingCheckout",
  );
  expect(checkout.amountCents).toBeGreaterThan(0);

  // Still unpaid: an open checkout is not a payment.
  await page.goto(thread);
  await expect(threadStatus(page)).toBeVisible();
  await expect(settled).toHaveCount(0);

  await payCheckoutThroughWebhook(request, checkout);

  await page.goto(thread);
  await expect(pay).toHaveAttribute("data-step-state", "done");
});

/**
 * **A declined card does not cost the diver their seat.** Stripe's hosted page
 * shows the decline itself; the diver who gives up lands on the booking's own
 * cancel return (`?pay=cancelled`). That page says so in words, the seat is
 * still theirs, no money is recorded, and the payment door is still open for a
 * second try. A shop of its own for the same reason as the test above.
 */
// story: PAY-04
test("a declined card keeps the diver's seat and lets them try again", async ({
  page,
  request,
  privateShop,
}) => {
  test.setTimeout(90_000);
  const SHOP = privateShop.slug;
  const email = "dana.declined@example.com";

  await page.goto(`/s/${SHOP}`);
  await openFirstBookableScheduleTrip(page);
  await bookASeatAndOpenThread(page, "Dana Declined", email);
  const thread = new URL(page.url()).pathname;

  const checkout = factValue(
    await seedFacts(request, ["stripeAccount", { name: "bookingCheckout", email }], { slug: SHOP }),
    "bookingCheckout",
  );
  expect(checkout.amountCents).toBeGreaterThan(0);

  // The card failed on Stripe's page and the diver came back without paying.
  await page.goto(`${thread}?pay=cancelled`);
  await expect(page.getByText(diver("ready.paymentCancelled"))).toBeVisible();
  await expect(threadStatus(page)).toBeVisible();
  await expect(page.locator("li[data-thread-step='pay'][data-step-state='done']")).toHaveCount(0);

  // Still theirs on a fresh visit, and the same link is still the way back to pay.
  await page.goto(thread);
  await expect(threadStatus(page)).toBeVisible();
  await expect(page.getByText(diver("ready.paymentCancelled"))).toHaveCount(0);
  await expect(page.locator("li[data-thread-step='pay'][data-step-state='done']")).toHaveCount(0);
});
