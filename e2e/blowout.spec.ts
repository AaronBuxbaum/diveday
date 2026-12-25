import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { bookASeatAndOpenThread, daysFromNow, e2eNow, openThreadStep } from "./helpers";
import {
  openTripFromBoard,
  openTripMenuLink,
  openTripMore,
  seededTripId,
} from "./trip-page-helpers";

const cancelledNothingToPackCopy = staffTranslator("en-US")("tripPrep.cancelledNothingToPack");
const emptyCopy = staffTranslator("en-US")("blowout.record.empty");

/**
 * The weather blow-out cascade (docs ADR 20260804-blowout-cascade): staff tap
 * once on a departure, confirm, and every booked diver's message goes out with
 * rebooking options while the cascade record tracks who is still unresolved.
 *
 * The e2e fleet runs with no email provider configured, so every send lands
 * as "Not sent" on the cascade surface — which is itself the honest state the
 * feature must render: a shop with no email set up still gets the cancelled
 * trip, the per-diver record, and the phone-list fallback.
 */

signedInAsOwner();

const SHOP = "blue-mantis";
const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");
const REEF_TRIP = "Two-Tank Reef — Molasses & French";

test.describe("weather blow-out cascade", () => {
  test("one tap, one confirm: cancel the reef charter and land on the cascade record", async ({
    page,
  }) => {
    // Five pages and a confirm: the board, the departure, the confirm, the
    // cascade, and the trip, its Gear page and its cancellation record after it.
    test.setTimeout(30_000);
    // `openTripFromBoard` clicks a row on the board; it does not navigate to
    // it. `signedInAsOwner` only seeds storage state, so without this the test
    // ran against a blank page and timed out looking for the listitem.
    await page.goto(`/shop/${SHOP}/schedule/board`);
    await openTripFromBoard(page, REEF_TRIP);

    // One tap from the trip page's "More for this departure" list leads to a
    // real confirm page — never a zero-confirm cancel of live bookings (the
    // feature's guardrail).
    await openTripMore(page);
    await page.getByRole("link", { name: staff("trips.clock.ready.callOff") }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.confirm.title") }),
    ).toBeVisible();
    // The tab says what the page is, by its cause once there is one (#2460).
    await expect(page).toHaveTitle("Call a blow-out? — DiveDay");
    // The confirm names the roster it is about to message.
    await expect(page.getByRole("heading", { name: /divers? will be messaged/ })).toBeVisible();

    await page.getByRole("button", { name: staff("blowout.confirm.button") }).click();
    await expect(page.getByRole("status")).toContainText("Blow-out called");
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }),
    ).toBeVisible();
    await expect(page).toHaveTitle("Cancellation record — DiveDay");

    // The cascade record: per-diver rows with message, money, offers, and
    // resolution state. With no provider configured every message reads
    // "Not sent" and every diver is unresolved — the retry affordance shows.
    await expect(
      page
        .getByRole("region", { name: /^Needs follow-up/ })
        .getByRole("columnheader", { name: staff("blowout.record.table.diver") }),
    ).toBeVisible();
    const rows = page.locator("tbody tr");
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(page.getByText(staff("blowout.record.messageFailed")).first()).toBeVisible();
    await expect(page.getByText("Follow-up needed", { exact: true }).first()).toBeVisible();

    // Offers were computed per diver even though the sends failed: at least
    // one row names an alternative departure, and none of them is the
    // cancelled reef charter itself.
    const offersColumn = page.locator("tbody td:nth-child(4)");
    const offersText = (await offersColumn.allTextContents()).join(" · ");
    expect(offersText.length).toBeGreaterThan(0);
    expect(offersText).not.toContain(REEF_TRIP);

    // A staff follow-up is explicit and independent of the delivery failure.
    const recoveryRow = page
      .locator("details")
      .filter({ has: page.getByText(/^Record follow-up for /) })
      .first();
    await recoveryRow.locator("summary").click();
    await recoveryRow.locator('select[name="outcome"]').selectOption("contacted");
    await recoveryRow
      .getByRole("button", { name: staff("blowout.recovery.save"), exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(staff("blowout.recovery.saved"));
    await page
      .locator("details")
      .filter({ has: page.getByText(/^Record follow-up for /) })
      .first()
      .locator("summary")
      .click();
    await expect(page.getByRole("list", { name: staff("blowout.recovery.history") })).toContainText(
      staff("blowout.recovery.contacted"),
    );
    await expect(page.getByText(staff("blowout.record.messageFailed")).first()).toBeVisible();

    // Resume is idempotent from the surface too: retrying re-walks only the
    // unsent rows and lands back on the same record.
    await page.getByRole("button", { name: staff("blowout.record.resend") }).click();
    await expect(page.getByRole("status")).toContainText(staff("blowout.notices.resumed"));
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }),
    ).toBeVisible();

    // The trip record now reads cancelled and keeps the way back to the
    // cascade; the cancellation is said first, with Reinstate beside it.
    await page.getByRole("main").getByRole("link", { name: "Trip", exact: true }).click();
    await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
    await expect(page.getByText(/^Called off for weather on /)).toBeVisible();
    await expect(page.getByRole("button", { name: staff("trips.detail.reinstate") })).toBeVisible();
    /**
     * **But the roll call is still one tap away** (dive-domain review
     * 20260920; ADR 20261117-trip-page-clock: Roll call has a door on every
     * cancelled trip). A roll call is a record of people. The cancellation
     * that bites is the one that lands after check-in has started, with six
     * divers already tapped aboard and a crew that now needs to put them back
     * ashore and close the count.
     */
    await expect(
      page.getByRole("link", { name: staff("trips.clock.rollCall"), exact: true }),
    ).toBeVisible();

    /**
     * **And nothing is packed for a boat that is not going.** Every count on
     * the packing list still computes — a blow-out leaves the bookings active
     * — and every one of them is an instruction about a check-in that is not
     * happening. Said rather than simply absent, because a list that vanishes
     * without a word reads as "nothing to pull".
     */
    await openTripMenuLink(page, staff("trips.clock.gear"));
    await expect(page).toHaveURL(/\/prep$/);
    await expect(page.getByText(cancelledNothingToPackCopy)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staff("trips.clock.ready.tanks"), exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: staff("tripPrep.rentalKitHeading"), exact: true }),
    ).toHaveCount(0);

    await page
      .getByRole("navigation", { name: staff("trips.clock.label") })
      .getByRole("link", { name: new RegExp(staff("trips.clock.phases.wrapped")) })
      .click();
    await page.getByRole("link", { name: staff("blowout.day.openRecord") }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }),
    ).toBeVisible();
  });

  test("a departure put back on offers to tell its divers, once", async ({ page }) => {
    test.setTimeout(45_000);
    const tripId = await seededTripId(page, SHOP, REEF_TRIP);
    await page.goto(`/shop/${SHOP}/trips/${tripId}?blowout=1`);
    await page.getByRole("button", { name: staff("blowout.confirm.button") }).click();
    await page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }).waitFor();
    await page.goto(`/shop/${SHOP}/trips/${tripId}`);
    await page.getByRole("button", { name: staff("trips.detail.reinstate") }).click();
    const tellDivers = page.getByRole("button", { name: /^Tell \d+ divers? it’s back on$/ });
    await tellDivers.click();
    await expect(page.getByText(staff("trips.backOn.telling"))).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: /couldn’t be reached. Call them/ }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(tellDivers).toHaveCount(0);
  });

  test("a departure with zero bookings blows out as a clean no-op cascade", async ({ page }) => {
    // Put an empty departure on the board, then blow it out.
    const title = `Blowout Empty ${e2eNow().getTime()}`;
    await page.goto(`/shop/${SHOP}/schedule/board`);
    await page
      .getByRole("link", { name: staff("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staff("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staff("schedule.builder.date")).fill(daysFromNow(4));
    await page.getByLabel(staff("schedule.builder.departs")).fill("08:00");
    await page.getByLabel(staff("schedule.builder.returns")).fill("12:00");
    await page.getByLabel(staff("schedule.builder.seats")).fill("6");
    await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
    // Named, so a staffer adding several departures in a row can read which one
    // landed (ADR 20260806-one-trip-create-form).
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

    // Straight to the confirm page: the first test in this file walks the
    // board → departure → More path to it, and this test's subject is the
    // empty cascade, not the way in.
    await openTripFromBoard(page, title);
    const tripId = page.url().match(/\/trips\/([^/?#]+)/)?.[1];
    expect(tripId).toBeTruthy();
    await page.goto(`/shop/${SHOP}/trips/${tripId}?blowout=1`);
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.confirm.title") }),
    ).toBeVisible();
    await expect(page.getByText("Nobody is booked on this departure.")).toBeVisible();

    await page.getByRole("button", { name: staff("blowout.confirm.button") }).click();
    await expect(page.getByRole("status")).toContainText("Blow-out called");
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }),
    ).toBeVisible();
    await expect(page.getByText(emptyCopy)).toBeVisible();
  });

  test("the stranded diver's own link says the trip was canceled, not 'welcome back'", async ({
    page,
  }) => {
    // **The other side of the cascade**, and the half nothing looked at until a
    // review did (2026-08-28). A blow-out cancels the *trip* and deliberately
    // leaves every booking active — refunds stay a per-booking staff decision —
    // so the diver's own `/ready` link, the durable one in their confirmation
    // and in every reminder, read a booking that was still perfectly fine. It
    // handed them a packing list before the boat was due back and, an hour
    // after it was due back, "Welcome back" with a dive record naming the boat
    // and the crew, a request to rate the day and an invitation to tip them.
    //
    // The seeded reef charter, for the same reasons the first test in this file
    // uses it: it is known publicly bookable (e2e/schedule-trip.spec.ts takes a
    // seat on it) and known blow-out-able. Each test resets the schedule before
    // it runs, so cancelling it here is nobody else's problem.
    const tripId = await seededTripId(page, SHOP, REEF_TRIP);

    // A diver takes a seat and keeps the link they land on — this is the URL
    // that lives in their inbox for the rest of the season.
    await page.goto(`/s/${SHOP}/trips/${tripId}`);
    await bookASeatAndOpenThread(page, "Stranded Reader");
    const threadUrl = page.url();
    await expect(page.getByRole("heading", { name: diver("trip.packTitle") })).toBeVisible();

    // And they do one piece of preparation, through the real product path —
    // the sizes are what makes the "still on file" block below have anything
    // true to say (issue #1197).
    await openThreadStep(page, "gear");
    await page.getByLabel("BCD size").selectOption("L");
    await page.getByLabel("Wetsuit size").selectOption("XL");
    await page.getByRole("button", { name: diver("rental.saveFit") }).click();
    await expect(page.getByText("the crew will have your sizes")).toBeVisible();

    // The captain calls it off. Straight to the confirm page: the first test
    // in this file walks the board → departure → More path to it, and this
    // test's subject is the diver's link afterwards, not the way in.
    await page.goto(`/shop/${SHOP}/trips/${tripId}?blowout=1`);
    // Wait on what the confirm page itself renders before clicking through it
    // — the click is a navigation, not an in-place toggle.
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.confirm.title") }),
    ).toBeVisible();
    await page.getByRole("button", { name: staff("blowout.confirm.button") }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: staff("blowout.record.title") }),
    ).toBeVisible();

    // The same link, unchanged, opened again.
    await page.goto(threadUrl);
    await expect(
      page.getByRole("heading", { level: 1, name: diver("booking.cancelledHeading") }),
    ).toBeVisible();
    // Nothing left to prepare for, a way back to the shop's schedule, and the
    // shop's own name — a diver reading this needs somebody to ask (issue #801).
    await expect(page.getByRole("heading", { name: diver("trip.packTitle") })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /See what.s next/ })).toBeVisible();
    await expect(page.getByText(/Blue Mantis Divers/).first()).toBeVisible();

    // **What the day did not take with it** (issue #1197, delight report D37).
    // The sizes they saved a moment ago are filed against the person and the
    // shop, not the seat, so they survive the cancellation — and this is the
    // beat the ticket exists for: the work was not wasted.
    await expect(page.getByText(diver("ready.carriedHeading"))).toBeVisible();
    await expect(page.getByText("Your sizes")).toBeVisible();
    // **And nothing is invented about the preparation that never happened.**
    // This diver signed no release and showed no card ninety seconds ago, so
    // neither line is there. A block that listed everything it could think of
    // would be worth nothing, because it would be true of everybody.
    await expect(page.getByText(diver("ready.carriedWaiver"))).toHaveCount(0);
    await expect(page.getByText("Your certification")).toHaveCount(0);

    // **And one boat to ask for** (UX sheet 2026-10-22, item 5): the soonest
    // departure of the same kind at the same price or lower with a seat free,
    // as an ask the desk confirms. Once asked, the card says so in its place.
    await page.getByRole("button", { name: /^Ask to move to / }).click();
    await expect(
      page.getByText(diver("ready.moveAsk.asked", { shop: "Blue Mantis Divers" })),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Ask to move to / })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /See what.s next/ })).toBeVisible();
  });
});
