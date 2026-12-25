import type { Locator, Page, Route } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import {
  bookASeatAndOpenThread,
  counterPath,
  daysFromNow,
  e2eNow,
  openCounterFor,
  publicTripUrl,
} from "./helpers";
import { guestAction, openGuestMenu, openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { createTrip, openAddAGuest, seatFromRoster, seededTripId } from "./trip-page-helpers";
import { HELD_SEND_TIMEOUT_MS, openPaperWaiverForm } from "./waiver-helpers";

const diverCopy = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

const noShowConsequenceCopy = staffTranslator("en-US")("checkIn.noShow.consequence");

const moneyCopy = staffTranslator("en-US")("checkIn.noShow.money");
const nothingCopy = staffTranslator("en-US")("checkIn.noShow.nothing");

test.describe.configure({ timeout: 45_000 });

signedInAsOwner();

/**
 * One diver's seat on the Trip page. Scoped to the roster's booking rows and
 * matched on the name's own link, so a name repeated in a reason line, the
 * packing list or a salvage sentence never makes it two rows.
 */
async function deskRow(page: Page, name: string): Promise<Locator> {
  return rosterRow(page, name);
}

/**
 * **A dropped signal must not take the list with it.**
 *
 * Offline, one tap on "Check in" used to be replaced by the whole segment's
 * error boundary: the list and the scroll position, all gone — in front of a
 * diver standing at the desk (issue #819). DiveDay's headline capability is
 * that the head count works with no signal, and it does, on the *boat*; a
 * marina's wifi is exactly as bad at the desk.
 *
 * This is the one case in the suite that needs a deliberate `setOffline`, which
 * is why it never turned up by accident: on any working connection the failed
 * mutation and the failed render are the same event.
 */
// story: DESK-09
test("a dropped signal at the counter fails on the row, not on the page", async ({
  page,
  context,
}) => {
  // A diver who is *checkable*, so the tap this presses exists — and waited
  // for by the desk's own hydration flag, never a timer: a tap that lands
  // before React owns the form is a plain navigation, and offline that is the
  // browser's error page rather than the row's answer.
  await openCounterFor(page, "blue-mantis", "Lena Fischer");
  await expect(page.locator("[data-check-in-queue]")).toHaveAttribute("data-hydrated", "true");
  const row = await deskRow(page, "Lena Fischer");
  const tap = row.getByRole("button", { name: "Check in Lena Fischer" });
  await expect(tap).toBeVisible();

  await context.setOffline(true);
  await tap.click();

  // The row says the tap did not send — and never that the check-in did or did
  // not happen, which the client cannot know.
  await expect(page.getByRole("alert").filter({ hasText: "That didn’t send" })).toBeVisible();

  // And the page is still the page: the roster and the row.
  await expect(row).toBeVisible();
  await expect(tap).toBeVisible();
  await expect(page.getByText("This screen ran into a problem")).toHaveCount(0);

  // The connection is stated before the next tap, not only after it.
  await expect(
    page.getByRole("status").filter({ hasText: staffCopy("checkIn.offlineLabel") }),
  ).toBeVisible();

  await context.setOffline(false);
});

/**
 * **The respectful no-show salvage, end to end** (issue #1209).
 *
 * One spec for the whole arc, because each step is the consequence of the one
 * before (a staffer records a no-show, the freed seat is offered to the wait
 * list, the boat sells it again) and the setup is most of the cost.
 *
 * **The seat is never released by arithmetic.** The mark changes one booking's
 * status, `seatHeld` (`src/lib/boarding/no-show.ts`) stops counting it toward capacity,
 * and the next diver claims the seat through `createBooking`'s own capacity
 * transaction, the one every door that sells a seat lands on. The walk-in at
 * the end is that claim, not an assertion about a number on a page.
 *
 * **The offer rides the shipped invite**: the released row points at the
 * departure's wait list, where `OfferSeat` sends through the held-send path
 * (eight-second undo, composer fallback). Sending one also moves the desk's
 * offer on, since `noShowSalvage` counts only entries nobody has chased.
 */
// story: DESK-07
test("the counter releases a no-show's seat, offers it to the wait list, and the boat sells it again", async ({
  page,
  request,
}) => {
  // Two sales, a wait-list join in a second browser context and one
  // eight-second held send (ADR 20260906-before-you-ask, decision 2) chained.
  test.setTimeout(120_000);

  // **A boat still ahead while it is filled, and left by the time the desk
  // writes anybody off.** "Not here" opens at the departure, not the dock call
  // (`noShowGate`), while a wait list takes nobody once the boat has left
  // (`joinTripWaitlist`). The fleet's clock is frozen at 09:30 shop time and
  // shared by every spec, so the departure moves instead
  // (the `departTrip` fact, as the `evening` fact does).
  const title = `Dock Call ${e2eNow().getTime()}`;
  await createTrip(page, {
    title,
    date: daysFromNow(0),
    departsAt: "09:45",
    returnsAt: "12:00",
    // One seat, so seating one diver fills the boat and the wait list is the
    // only way onto it.
    capacity: 1,
  });
  const tripId = await seededTripId(page, "blue-mantis", title);
  const counter = counterPath("blue-mantis", tripId);

  // Odile Marchand is seeded carded and deliberately booked on nothing
  // (`src/db/seed/cert-gates.ts`), so she clears this trip's Open Water
  // baseline and is the only diver on this boat.
  await seatFromRoster(page, tripId, "Odile Marchand");

  // The diver who wants the seat Odile is about to give up. A signed-out
  // context, because the wait list is a diver-facing form and a staff session
  // on the same page is the manage view.
  const visitorContext = await page.context().browser()?.newContext();
  if (!visitorContext) throw new Error("no browser to open a signed-out context with");
  try {
    const visitor = makeActivitySafe(await visitorContext.newPage());
    await visitor.goto(
      new URL(publicTripUrl(`/shop/blue-mantis/trips/${tripId}`), page.url()).toString(),
    );
    // The boat is full, said by the page a diver reads — which is what makes
    // the wait list the form on offer rather than the booking one.
    await expect(
      visitor.getByRole("heading", { name: diverCopy("booking.fullHeading") }),
    ).toBeVisible();
    await expect(visitor.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await visitor.getByRole("textbox", { name: "Name" }).fill("Nora Quinn");
    await visitor
      .getByRole("textbox", { name: "Email" })
      .fill(`waitlist-${e2eNow().getTime()}@example.com`);
    await visitor.getByRole("button", { name: diverCopy("booking.waitlistHeading") }).click();
    await expect(
      visitor.getByRole("heading", { name: /You’re on the wait list, Nora/ }),
    ).toBeVisible();
  } finally {
    await visitorContext.close();
  }

  // **The boat leaves.** Ten minutes ago, which is past its departure and
  // inside the hour a late boat is allowed — so the seat is still the shop's to
  // sell, which is what the rest of this flow is about.
  await seedFacts(request, [{ name: "departTrip", tripId, minutesAgo: 10 }]);

  // Back at the desk. Odile has no release on file yet, so she arrives blocked
  // — and the door is on a row a staffer can act on, not on a blocked one. The
  // roster row's own paper-waiver control clears it in place, which is the
  // ordinary desk path for a diver standing there with a signed form.
  await page.goto(counter);
  const odile = await deskRow(page, "Odile Marchand");
  await expect(odile).toHaveCount(1);
  await openRosterDetails(odile);
  await openPaperWaiverForm(odile);
  await odile
    .getByLabel("I have this diver’s signed release on file", { exact: false })
    .filter({ visible: true })
    .check();
  await odile
    .getByRole("button", { name: staffCopy("shared.paperWaiver.recordPaperSignature") })
    .click();
  await expect(odile.getByRole("button", { name: "Check in Odile Marchand" })).toBeVisible();

  // **The door, and one tap inside it.** Closed it is two words under the
  // check-in tap; open it says what the tap does before it does it.
  await openRosterDetails(odile);
  await guestAction(odile, "Not here");
  await expect(odile.getByText(noShowConsequenceCopy, { exact: false })).toBeVisible();
  await odile.getByRole("button", { name: "Mark Odile Marchand as not here" }).click();

  // Wait for the submitted state to move this row before opening its new More.
  await expect(odile.locator("xpath=ancestor::section[@data-fix-group][1]")).toHaveAttribute(
    "data-fix-group",
    "notHere",
  );

  // The row stays on the page in its own group — never folded, because it is
  // the one row left with work attached to it — with a way back for the diver
  // who walks up as the lines come off.
  await expect(await deskRow(page, "Odile Marchand")).toBeVisible();
  const released = await deskRow(page, "Odile Marchand");
  await openRosterDetails(released);
  await expect(
    released.getByRole("button", { name: "Put Odile Marchand back on this boat’s list" }),
  ).toBeVisible();
  await expect(released.getByRole("button", { name: "Check in Odile Marchand" })).toHaveCount(0);

  // **The salvage: who the seat can go to, and where the money question
  // lives.** The money is a sentence and a link to the order — there is no
  // charge control and no refund control anywhere in this tree, which is the
  // ticket's own boundary and is asserted rather than trusted.
  await expect(released.getByText("1 diver is waiting for this seat")).toBeVisible();
  await expect(released.getByText(moneyCopy)).toBeVisible();
  await expect(released.getByRole("button", { name: /refund|charge/i })).toHaveCount(0);

  // The door goes to the shipped control rather than growing a second sender
  // beside it.
  await released.getByRole("link", { name: staffCopy("checkIn.noShow.waitingDoor") }).click();
  await page.waitForURL(
    new RegExp(`/shop/blue-mantis/trips/${tripId}\\?phase=filling#who-wants-in$`),
  );
  await expect(page.locator("#who-wants-in")).toBeVisible();

  // Nora's own row ends in its Offer: one act per person (visual review A14).
  await page.getByRole("button", { name: "Offer Nora Quinn a seat" }).click();
  // The send holds eight seconds with Undo where the button stood, then runs.
  // The fleet configures no email provider, so the server reports what it
  // could not do and the control falls back to its composer — but the outreach
  // is recorded either way, and *that* is the fact the desk reads next. The
  // row says it: it reads "offered" with the time beside the name.
  await expect(page.getByRole("status").filter({ hasText: /Sending/ })).toBeVisible();
  await expect(page.getByText("offered just now")).toBeVisible({
    timeout: HELD_SEND_TIMEOUT_MS,
  });

  // **The desk stops counting a diver somebody has already chased.** Nora is
  // still on the list; she is no longer an offer, because sending two staff
  // after the same diver is the whole failure `noShowSalvage`'s filter avoids.
  await page.goto(counter);
  const offeredSeat = await deskRow(page, "Odile Marchand");
  await openRosterDetails(offeredSeat);
  await expect(offeredSeat.getByText("1 diver is waiting for this seat")).toHaveCount(0);
  await expect(offeredSeat.getByText(nothingCopy)).toBeVisible();

  // **And the seat is genuinely sellable.** The add-diver search reads the boat as
  // having room again — `getTripWithBooked` counts on the same `seatHeld`
  // predicate the booking transaction enforces — and the sale itself runs
  // through `createBooking`, not through anything this ticket added.
  await seatFromRoster(page, tripId, "Diego Alvarez");

  await expect(await deskRow(page, "Diego Alvarez")).toHaveCount(1);
  // Odile's row is still here, and still hers: a released seat sold on is not
  // a deleted booking, and the crew reading this boat gets both facts.
  await expect(await deskRow(page, "Odile Marchand")).toBeVisible();
});

/**
 * **"Turned away" at the desk** (safety sheet 2026-10-15, item 6; H-20261015-who-may-turn-someone): a
 * diver the desk saw and would not board is recorded as that, with the reason
 * from their own row, and the seat is free before the boat leaves — where
 * "Not here" is still closed.
 */
// story: DESK-08
test("the desk turns a blocked diver away before the boat leaves, says why, and frees the seat", async ({
  page,
}) => {
  const staff = staffTranslator("en-US");
  const title = `Turned Away ${e2eNow().getTime()}`;
  // 09:45 against the frozen 09:30: still ahead, so "Not here" is closed.
  await createTrip(page, {
    title,
    date: daysFromNow(0),
    departsAt: "09:45",
    returnsAt: "12:00",
    capacity: 1,
  });
  const tripId = await seededTripId(page, "blue-mantis", title);
  const counter = counterPath("blue-mantis", tripId);

  // Odile Marchand is carded and booked on nothing (`src/db/seed/cert-gates.ts`),
  // so on this boat she is blocked on the release alone.
  await seatFromRoster(page, tripId, "Odile Marchand");

  await page.goto(counter);
  const odile = await deskRow(page, "Odile Marchand");
  await expect(odile).toHaveCount(1);

  // The door, its one reason already chosen, and one confirm.
  await openRosterDetails(odile);
  await expect((await openGuestMenu(odile)).getByText("Not here", { exact: true })).toHaveCount(0);
  await guestAction(odile, "Turn away");
  await expect(
    odile.getByRole("radio", { name: staffCopy("checkIn.turnAway.reason.waiver") }),
  ).toBeChecked();
  await expect(
    odile.getByRole("radio", { name: staffCopy("checkIn.turnAway.reason.medical") }),
  ).toHaveCount(0);

  // **The send fails on this row and leaves it ready to retry**: the browser
  // cannot tell whether a transport error happened before or after the server
  // handled the request, so it keeps the visible state and says only that the
  // send failed. The row's reason and open panel remain available.
  let interruptedAction = false;
  const failServerAction = async (route: Route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) {
      interruptedAction = true;
      await route.abort();
      return;
    }
    await route.continue();
  };
  await page.route("**/*", failServerAction);
  await odile.getByRole("button", { name: "Turn Odile Marchand away" }).click();
  await expect(odile.getByRole("alert")).toHaveText(staff("checkIn.sendFailedButton"));
  expect(interruptedAction).toBe(true);
  await expect(
    odile.getByRole("radio", { name: staffCopy("checkIn.turnAway.reason.waiver") }),
  ).toBeChecked();
  await expect(odile.locator('[data-guest-sheet="turn-away"]')).toBeVisible();
  await page.unroute("**/*", failServerAction);
  await odile.getByRole("button", { name: "Turn Odile Marchand away" }).click();

  // Its own group and its own words, never "Not here".
  await expect(await deskRow(page, "Odile Marchand")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Not here/ })).toHaveCount(0);
  const released = await deskRow(page, "Odile Marchand");
  await openRosterDetails(released);
  await expect(released.getByText("Seen at the desk, turned away: waiver")).toBeVisible();
  // The one money door that works is the move on their own row (layer 3
  // review, dde-2 #3): no new booking, no orders link that holds no refund.
  // It is a link to that row's Move panel (#2907), not a sentence pointing at it.
  await expect(released.getByText(/^Nothing was charged or refunded\./)).toBeVisible();
  await expect(
    released.getByRole("link", { name: staffCopy("checkIn.turnAway.moneyMoveDoor") }),
  ).toHaveAttribute("href", new RegExp(`/trips/${tripId}#move-booking-`));
  await expect(
    released.getByRole("link", { name: staffCopy("checkIn.noShow.moneyDoor") }),
  ).toHaveCount(0);
  await expect(released.getByRole("button", { name: /refund|charge/i })).toHaveCount(0);
  await expect(
    released.getByRole("button", { name: "Put Odile Marchand back on this boat’s list" }),
  ).toBeVisible();

  // The seat is free at once: the add form opens on its search again.
  await page.goto(counter);
  await openAddAGuest(page);
});

/**
 * **The diver's own page after the desk turned them away** (layer 3 review,
 * dde-1 F2 and dde-2 #1). Before the boat leaves, the link that walked them
 * through the checklist and the Pay step says one thing: the shop released
 * the seat, talk to the desk. No reason, no Pay, no checklist.
 */
// story: DESK-08
test("a diver turned away before the boat leaves is told the seat was released, and offered nothing to pay", async ({
  page,
  browser,
  workerBaseURL,
}) => {
  const title = `Released Seat ${e2eNow().getTime()}`;
  const name = `Rhea ${e2eNow().getTime()}`;
  // Tomorrow morning: inside the desk's 36-hour reach, and still bookable.
  await createTrip(page, {
    title,
    date: daysFromNow(1),
    departsAt: "09:00",
    returnsAt: "12:00",
    capacity: 4,
  });
  const tripId = await seededTripId(page, "blue-mantis", title);

  const diverContext = await browser.newContext({ baseURL: workerBaseURL });
  const diver = makeActivitySafe(await diverContext.newPage());
  await diver.goto(`/s/blue-mantis/trips/${tripId}`);
  await bookASeatAndOpenThread(diver, name);
  const readyPath = new URL(diver.url()).pathname;

  await page.goto(counterPath("blue-mantis", tripId));
  const row = await deskRow(page, name);
  await openRosterDetails(row);
  await guestAction(row, "Turn away");
  await row.getByRole("radio").first().check();
  await row.getByRole("button", { name: `Turn ${name} away` }).click();
  await expect(
    (await deskRow(page, name)).getByText(/Seen at the desk, turned away:/),
  ).toBeVisible();

  await diver.goto(readyPath);
  await expect(
    diver.getByRole("heading", { name: diverCopy("ready.seatReleasedHeading") }),
  ).toBeVisible();
  await expect(diver.getByText(diverCopy("ready.seatReleasedBody"))).toBeVisible();
  await expect(diver.getByRole("button", { name: /pay/i })).toHaveCount(0);
  await diverContext.close();
});
