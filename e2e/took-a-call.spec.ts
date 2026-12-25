import type { Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { text } from "../src/test/narrow";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { createTrip, openAddAGuest, openTripFromBoard } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

const replyCopy = staffTranslator("en-US")("calls.notice.reply");

/**
 * **"Took a call"** (N-22): the desk phone's answer for a caller with no seat
 * to book, kept at the foot of the shop home's Add a booking panel
 * (`?call=1`) as a disclosure (`#call`) titled "Log a call".
 *
 * What this pins is the *routing*, because that is the whole feature. Each of
 * the two answers is written by a door that already exists and already has its
 * own spec — a date request by `date-requests.spec.ts`, a wait-list entry by
 * the trip page's own writer — so what could break here is a call arriving at
 * the wrong one of them, or a caller's answers being dropped on the way.
 */
const ADD_BOOKING = "/shop/blue-mantis?call=1";

/**
 * Open Add a booking with the call form showing. The `#call` hash opens the
 * disclosure on arrival; the form is scoped to it so the page's own booking
 * controls above can never answer a label meant for the call.
 */
async function openCallForm(page: Page): Promise<Locator> {
  await page.goto(`${ADD_BOOKING}#call`);
  const call = page.locator("details#call");
  await expect(call.getByRole("heading", { name: staff("calls.title") })).toBeVisible();
  await expect(call).toHaveJSProperty("open", true);
  return call;
}

/**
 * A departure with no seat left, made for this test: the call form offers
 * only full boats for the wait list, and which seeded boats are full is the
 * seed's business. One seat, filled by one diver from the trip's own roster.
 */
async function fullDeparture(page: Page): Promise<string> {
  const title = `Call Full Trip ${e2eNow().getTime()}`;
  await createTrip(page, {
    title,
    date: daysFromNow(1),
    departsAt: "09:00",
    returnsAt: "11:00",
    capacity: 1,
  });
  await openTripFromBoard(page, title);
  // The trip's add form is one search field, and a new guest is its empty
  // result's "Add a guest".
  const find = await openAddAGuest(page);
  await find.fill("Fills The Boat");
  await find.press("Enter");
  await page
    .getByRole("link", { name: staff("trips.addDiver.addDiver"), exact: true })
    .first()
    .click();
  await page.waitForURL(/\/divers\?add=1/);
  await page.getByLabel("Full name").fill("Fills The Boat");
  await page.getByLabel("Email").fill(`call-fills-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  const added = staffTranslator("en-US")("trips.notices.diverAdded");
  await expect(page.getByRole("alert").filter({ hasText: added })).toContainText(added);
  return title;
}

async function chooseDeparture(call: Locator, title: string) {
  const select = call.getByLabel(staff("calls.departureLabel"));
  const option = select.locator("option").filter({ hasText: title });
  const value = await option.getAttribute("value");
  expect(value, `the call form offers no full departure named ${title}`).toBeTruthy();
  await select.selectOption(text(value));
}

test.describe("took a call", () => {
  signedInAsOwner();

  test("a caller asking for a day off the board lands with the date requests", async ({ page }) => {
    const call = await openCallForm(page);
    await call.getByLabel("Full name").fill("Marisol Cabrera E2E");
    await call.getByLabel("Phone").fill("+1 305 555 0184");
    await call.getByLabel(staff("calls.outcome.dateRequest")).check();
    await call.getByLabel(staff("calls.interestLabel")).fill("A night dive over the holidays");
    await call.getByLabel(staff("calls.diversLabel")).fill("3");
    await call.getByRole("button", { name: staff("calls.submit") }).click();

    // Lands where the interest now lives, saying so once.
    await page.waitForURL(/\/shop\/blue-mantis\/requests\?notice=call-logged/);
    await expect(page.getByText(staff("calls.notice.logged"))).toBeVisible();
    await expect(
      page.getByText(
        staffTranslator("en-US")("requests.aboutDive", {
          interest: "A night dive over the holidays",
        }),
      ),
    ).toBeVisible();
    await expect(page.getByText("Marisol Cabrera E2E")).toBeVisible();
  });

  /**
   * The wait list is only for a boat with no seat left, so the form offers
   * only those — and the join is the trip page's own writer, which is what
   * keeps one answer to "is this boat full" in the app.
   */
  test("a caller wanting a full boat is wait-listed by the trip page's own writer", async ({
    page,
  }) => {
    // Sized for the aggregate multi-step setup: creates a capacity-1 trip on
    // the schedule board, books it to capacity with a walk-in diver, navigates
    // to Add a booking (#call), and submits the wait-list entry. Measured at
    // 15.9s under parallel runner load against the 15s default (run #39457126701).
    test.setTimeout(30_000);
    const title = await fullDeparture(page);
    const call = await openCallForm(page);
    await call.getByLabel("Full name").fill("Tobias Fenn E2E");
    await call.getByLabel("Email").fill("tobias.fenn.e2e@example.com");
    await call.getByLabel(staff("calls.outcome.waitlist")).check();
    await chooseDeparture(call, title);
    await call.getByRole("button", { name: staff("calls.submit") }).click();

    await page.waitForURL(/\/trips\/[0-9a-f-]{36}\?phase=filling&notice=diver-waitlisted/);
    await expect(page.getByText(staff("trips.notices.diverWaitlisted"))).toBeVisible();
    await expect(page.locator("#who-wants-in").getByText("Tobias Fenn E2E").first()).toBeVisible();
  });

  test("a caller nobody can ring back is refused beside the button, with the answer kept", async ({
    page,
  }) => {
    const call = await openCallForm(page);
    await call.getByLabel("Full name").fill("Nobody Reachable E2E");
    await call.getByLabel(staff("calls.outcome.dateRequest")).check();
    await call.getByLabel(staff("calls.interestLabel")).fill("Anything in June");
    await call.getByRole("button", { name: staff("calls.submit") }).click();

    await page.waitForURL(/\/shop\/blue-mantis\?call=1&.*notice=call-reply/);
    // The refusal reopens the disclosure on its own: a shut one would hide the
    // answer the staffer is waiting for.
    const refused = page.locator("details#call");
    await expect(refused).toHaveJSProperty("open", true);
    await expect(refused.getByText(replyCopy)).toBeVisible();
    // The branch the staffer chose survives the refusal: they are not asked to
    // re-read the options with somebody on the line.
    await expect(refused.getByLabel(staff("calls.interestLabel"))).toBeVisible();
  });

  /**
   * A wait-list entry with no address has nobody to invite when a seat frees,
   * and this is the one refusal that differs by outcome — the same caller would
   * have been a perfectly good date request.
   */
  test("a wait-list call with only a phone number is refused for the address", async ({ page }) => {
    // Same aggregate multi-step setup as the wait-list writer above: creates
    // and fills a capacity-1 departure, opens the call form, and exercises the
    // email requirement refusal. Measured at 13.4s of 15s on CI (run #39457126701).
    test.setTimeout(30_000);
    const title = await fullDeparture(page);
    const call = await openCallForm(page);
    await call.getByLabel("Full name").fill("Phone Only E2E");
    await call.getByLabel("Phone").fill("+1 305 555 0199");
    await call.getByLabel(staff("calls.outcome.waitlist")).check();
    await chooseDeparture(call, title);
    await call.getByRole("button", { name: staff("calls.submit") }).click();

    await page.waitForURL(/\/shop\/blue-mantis\?call=1&.*notice=call-email/);
    await expect(
      page.locator("details#call").getByText(/A wait-list entry needs an email address/),
    ).toBeVisible();
  });
});
