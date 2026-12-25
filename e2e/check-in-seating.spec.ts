import type { Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { counterPath, daysFromNow, e2eNow, openCounterFor } from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import {
  addDiverFormPath,
  createTrip,
  openAddAGuest,
  openNewGuestForm,
  openTripFromBoard,
  seededTripId,
} from "./trip-page-helpers";
import { openPaperWaiverForm } from "./waiver-helpers";

const staff = staffTranslator("en-US");

const medicalAttestationCopy = staffTranslator("en-US")("checkIn.notice.waiverMedicalAttestation");

const showCopy = staffTranslator("en-US")("print.sheet.pass.show");
const diverFullCopy = staffTranslator("en-US")("trips.notices.diverFull");

test.describe.configure({ timeout: 45_000 });

signedInAsOwner();

/**
 * The counter's own URL — a departure's Trip page — allowing the
 * `#booking-<id>` an arrival-lookup match lands on: the hash scrolls to that
 * diver's row and changes nothing else.
 */
function onCounter(path: string): RegExp {
  return new RegExp(`${path}(#booking-[0-9a-f-]+)?$`);
}

/**
 * One diver's seat on the Trip page. Scoped to the roster's booking rows and
 * matched on the name's own link, so a name repeated in a reason line, the
 * packing list or a salvage sentence never makes it two rows.
 */
async function deskRow(page: Page, name: string): Promise<Locator> {
  return rosterRow(page, name);
}

/** The fix list's first group: everyone the readiness gate still holds back. */
function cantBoard(page: Page): Locator {
  return page.locator('[data-fix-group="cantBoard"]');
}

/** Whether a guest sits under "Can’t board yet", by the button that opens them. */
async function expectCannotBoard(page: Page, name: string): Promise<void> {
  await expect(cantBoard(page).getByRole("button", { name, exact: true })).toBeVisible();
}

/** A seeded boat still ahead of the frozen clock and inside the counter's window. */
const OPEN_BOAT = "Two-Tank Reef — Molasses & French";

// story: DESK-04
test("a diver added by name alone books straight onto a boat with no email required", async ({
  page,
}) => {
  const tripId = await seededTripId(page, "blue-mantis", OPEN_BOAT);
  const counter = counterPath("blue-mantis", tripId);
  await page.goto(counter);
  // A search for someone who isn't on file falls through to the new-guest
  // form, from the add form's own search (UX audit item 24).
  const find = await openAddAGuest(page);
  await find.fill("Zzyzx No Such Diver");
  await find.press("Enter");
  await expect(page.getByText(/No returning diver matches/)).toBeVisible();
  await openNewGuestForm(page);
  await page.getByLabel(staff("divers.page.fullNameLabel")).fill("Walk-in Test Diver");
  // Email and phone are left blank on purpose — the whole point of this flow.
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  // No email was collected, so no waiver could be mailed — and the notice says
  // so rather than implying one is on its way. This is the *ordinary* counter
  // outcome, not an edge case: the diver is seated and the link is still owed.
  // The bare Divers-tab URL, asserted rather than a `?notice=` this page
  // erases: `toHaveURL` retries, so this waits for `FlashParams` to strip the
  // code and proves it actually did — a looser pattern would pass either way.
  await expect(page).toHaveURL(onCounter(counter));
  const walkIn = await deskRow(page, "Walk-in Test Diver");
  await expect(walkIn).toHaveCount(1);
  await openRosterDetails(walkIn);
  const facts = staffTranslator("en-US");
  // The opened guest's facts are a label and what is on file; Email's says none.
  await expect(
    walkIn.locator("[data-guest-fact]", { hasText: facts("trips.fixList.facts.email") }),
  ).toContainText(facts("trips.fixList.facts.noEmail"));
  await expect(
    walkIn.getByRole("link", { name: staff("trips.partyWaiverQueue.counter"), exact: true }),
  ).toBeVisible();
  await expect(walkIn.getByText(/Waiver not signed/)).toBeVisible();
});

/**
 * **A walk-in family in one pass** (fifth loop, item 9): the same form takes
 * the rest of the party, each with an "Under 18" tick, and seats them all
 * together on the boat.
 */
// story: DESK-04
test("a family is seated together from one form", async ({ page }) => {
  const tripId = await seededTripId(page, "blue-mantis", OPEN_BOAT);
  const counter = counterPath("blue-mantis", tripId);
  await page.goto(counter);
  await openNewGuestForm(page);

  await page.getByLabel(staff("divers.page.fullNameLabel")).first().fill("Quillon Brightwater");
  await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
  const second = page.getByRole("group", { name: "Person 2" });
  await second.getByLabel(staff("divers.page.fullNameLabel")).fill("Mia Brightwater");
  await second.getByLabel(/Under 18/).check();
  await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
  await page
    .getByRole("group", { name: "Person 3" })
    .getByLabel(staff("divers.page.fullNameLabel"))
    .fill("Odo Brightwater");
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  await expect(page).toHaveURL(
    new RegExp(`/shop/blue-mantis/trips/${tripId}/party/[0-9a-f-]{36}/waivers\\?reached=`),
  );
  for (const name of ["Quillon Brightwater", "Mia Brightwater", "Odo Brightwater"]) {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await page.getByRole("link", { name: staff("trips.partyWaiverQueue.back") }).click();
  await expect(page).toHaveURL(onCounter(counter));
  for (const name of ["Quillon Brightwater", "Mia Brightwater", "Odo Brightwater"]) {
    await expect(await deskRow(page, name)).toHaveCount(1);
  }
  const lead = await deskRow(page, "Quillon Brightwater");
  await openRosterDetails(lead);
  await lead.getByRole("link", { name: staff("trips.partyWaiverQueue.review") }).click();
  await expect(
    page.getByRole("heading", { name: staff("trips.partyWaiverQueue.title") }),
  ).toBeVisible();
});

/**
 * **The counter's own guess, cleared at the counter** (H-20260724-one-person-per-email, issues #1556 and
 * #1696).
 *
 * The walk-in name prompt is where a held seat comes from: a staffer types a
 * name, the prompt offers the diver already on file, and a tap attaches the
 * booking to that person's record on something short of proof. The held row
 * is the roster's own, so its identity confirm is the roster's — and with the
 * desk open, confirming it releases the check-in tap on the same row.
 *
 * The whole loop in one pass, because the loop is the feature: the guess, the
 * held row, the attestation on that row, and the boarding it releases.
 */
// story: DESK-04
test("a walk-in seated off the name prompt is confirmed and checked in without leaving the roster", async ({
  page,
}) => {
  const tripId = await seededTripId(page, "blue-mantis", OPEN_BOAT);
  const counter = counterPath("blue-mantis", tripId);
  await page.goto(addDiverFormPath("blue-mantis", tripId));
  // A submit sent while the page hydrates can land without the name prompt
  // (seen in CI on #3740 and #4114), so the form is filled only once React owns
  // it. The form's own draft anchor says so; the header's identity menu streams
  // under another boundary and says nothing about this form (#3828, #3759).
  await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
    "data-hydrated",
    "true",
  );

  // One letter off a diver already on file. `personNamesMatch` compares token
  // sets exactly, so this is the disagreement that raises the flag — the prompt
  // fires on an exact spelling too, and that one is not a guess.
  await page.getByLabel("Full name").fill("Zoe Bennet");
  await expect(page.getByLabel("Full name")).toHaveValue("Zoe Bennet");
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  // "Is this the same Zoe Bennet?" — the prompt, with the record it found.
  await expect(page.getByRole("heading", { name: /Is this the same Zoe Bennet\?/ })).toBeVisible();
  await page.getByRole("button", { name: "Zoe Bennett", exact: true }).click();

  // The held folio itself must name the unresolved match; its transient add
  // notice can clear before the streamed guest record arrives.
  // Back on this boat's Trip page, with the notice's code already stripped —
  // so the render the row is acted on below is the settled one, not one a
  // navigation is about to replace (and with it the confirm's client state).
  // Still at the counter: the prompt was answered in the counter's mode.
  await expect(page).toHaveURL(onCounter(counter));

  const words = staffTranslator("en-US");
  const row = await deskRow(page, "Zoe Bennett");
  await expect(row.getByRole("region", { name: "Confirm identity", exact: true })).toBeVisible();
  await expect(
    row.getByText(
      words("shared.identityCheck.reasonPickedName", {
        bookedAs: "Zoe Bennet",
        name: "Zoe Bennett",
      }),
      { exact: true },
    ),
  ).toBeVisible();
  await expectCannotBoard(page, "Zoe Bennett");
  await openRosterDetails(row);
  await expect(
    row.getByText(words("trips.roster.identityWithheldDetails"), {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper"), exact: true }),
  ).toHaveCount(0);
  // Held: the two answers stand on the row, "Same person" and "Different person".
  await expect(row.getByRole("button", { name: "Same person as Zoe Bennett" })).toBeVisible();
  // The gate the whole change is about: a held row offers no check-in.
  await expect(row.getByRole("button", { name: "Check in Zoe Bennett" })).toHaveCount(0);

  // **Two taps, not one.** The attestation releases another person's
  // certifications and release onto this seat and has no undo, so the trigger
  // arms and a second, deliberate tap posts it.
  await row.getByRole("button", { name: "Same person as Zoe Bennett" }).click();
  await expect(
    row.getByText("Confirm this booking is Zoe Bennett?", { exact: false }),
  ).toBeVisible();
  // The evidence the confirm is weighed against (H-20260916-unconfirmed-identity-withhold-cost, issue #1789): the
  // matched diver's last dive day here, not counting this departure. The seed
  // checks Zoe Bennett in on this morning's dawn boat, 05:30 shop time on the
  // frozen clock's day, so the line names that day.
  await expect(row.getByText(/^Last dive day here: Tue, Jul\s21$/)).toBeVisible();
  await row.getByRole("button", { name: staff("trips.roster.identityConfirmButton") }).click();

  // It lands in place — still this boat's Trip page — and the row it landed
  // on now offers the boarding the flag was refusing.
  await expect(row.getByRole("button", { name: "Check in Zoe Bennett" })).toBeVisible();
  await expect(page).toHaveURL(onCounter(counter));
  await expect(row.getByRole("button", { name: /^Same person as / })).toHaveCount(0);

  // And `checkInBooking` re-reads readiness for itself, so this tap is the
  // proof the flag is gone from the row rather than only from the render.
  await row.getByRole("button", { name: "Check in Zoe Bennett" }).click();
  await expect(page.getByRole("button", { name: "Undo check-in for Zoe Bennett" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check in Zoe Bennett" })).toHaveCount(0);
});

test("the departure door explains an invalid submission on the boat it came from", async ({
  page,
}) => {
  const tripId = await seededTripId(page, "blue-mantis", OPEN_BOAT);
  await page.goto(`${counterPath("blue-mantis", tripId)}?notice=diver-seat-invalid`);
  await expect(page.getByRole("alert").filter({ hasText: "Enter a name" })).toContainText(
    staff("trips.notices.diverSeatInvalid"),
  );
});

// The counter's paper pass prints one diver's name for a stranger's pocket
// (shop-on-paper.spec.ts prints a real one). A booking id the shop does not
// hold, or one that is not an id at all, prints nothing: the not-found
// backstop, and not one line of a pass. Read by what renders, not by status:
// the segment's `loading.tsx` has the 200 on the wire before `notFound()`.
test("a pass for a booking the shop does not hold prints nothing", async ({ page }) => {
  const tripId = await seededTripId(page, "blue-mantis", OPEN_BOAT);
  for (const id of ["00000000-0000-4000-8000-0000000000ff", "not-a-booking"]) {
    await page.goto(`/shop/blue-mantis/trips/${tripId}?pass=${id}`);
    await expect(
      page.getByRole("heading", { name: staff("shared.notFound.heading") }),
    ).toBeVisible();
    await expect(page.locator(".paper-sheet")).toHaveCount(0);
    await expect(page.getByText(showCopy)).toHaveCount(0);
  }
});

// story: DESK-05
test("a full boat refuses another add with the wait-list nudge", async ({ page }) => {
  // A same-day, one-seat trip so it's inside the counter's arrivals window
  // and trivially fillable in one step.
  const title = `Walk-in Full Trip ${e2eNow().getTime()}`;
  await createTrip(page, {
    title,
    date: daysFromNow(0),
    departsAt: "20:00",
    returnsAt: "22:00",
    capacity: 1,
  });

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, title);
  const tripId = page.url().match(/\/trips\/([^/?#]+)/)?.[1];
  if (!tripId) throw new Error("could not read the trip id from the URL");

  await openNewGuestForm(page);
  // This form hydrates separately from the staff header.
  await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel("Full name").fill("Fills The Boat");
  await page.getByLabel("Email").fill(`fills-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  await expect(await deskRow(page, "Fills The Boat")).toBeVisible();

  // The boat is now full — another add onto it is refused, not silently
  // dropped, and points the crew at the wait list instead.
  await page.goto(addDiverFormPath("blue-mantis", tripId));
  // The form streams separately from the staff header. A pre-hydration submit
  // left Tara on the unsubmitted form in the nightly flake hunt (#3641).
  await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel("Full name").fill("Turned Away Tara");
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  // A refusal lands on the boat's Trip page, where the add-diver form says
  // why and the wait list is one tap away.
  await expect(page).toHaveURL(
    new RegExp(`/shop/blue-mantis/trips/${tripId}(?:\\?notice=diver-full)?$`),
  );
  // Regression: this refusal rendered with no role at all, so screen readers
  // heard nothing. Danger notices announce as alerts (noticeRole); filtered
  // because Next's route announcer is also role="alert".
  await expect(page.getByRole("alert").filter({ hasText: "That trip is full" })).toBeVisible();
  await expect(page.getByText(diverFullCopy)).toBeVisible();
});

/**
 * **A paper release at the desk.** A diver standing at the counter with a
 * signed release in hand is cleared by the roster row's own "Mark signed on
 * paper" control — the same one the Trip page always had — and with the desk
 * open the same row then offers the check-in, without leaving the list.
 */
// story: DESK-06
test("a paper waiver recorded on the roster row makes the diver checkable in place", async ({
  page,
}) => {
  const tripId = await openCounterFor(page, "blue-mantis", "Priya Sharma");
  const counter = counterPath("blue-mantis", tripId);

  const row = await deskRow(page, "Priya Sharma");
  await expectCannotBoard(page, "Priya Sharma");

  await openRosterDetails(row);
  await openPaperWaiverForm(row);
  // The medical attestation is the control, not a buried confirm. The
  // browser's own `required` already blocks an unchecked submit; strip it to
  // prove the *server* refuses too, rather than trusting client convenience
  // with a signed release that nobody attested the medical side of.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('input[name="medicalAttested"]')) {
      el.removeAttribute("required");
    }
  });
  await row.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }).click();
  // Under the button that was pressed, on the row it is about (issue #1674).
  await expect(row.getByText(medicalAttestationCopy, { exact: false })).toBeVisible();

  // **Neither outcome navigates.** The form is still open, still on this row:
  // the staffer's next act is the single box the refusal named.
  await expect(page).toHaveURL(onCounter(counter));
  await row
    .getByLabel("I have this diver’s signed release on file", { exact: false })
    .filter({ visible: true })
    .check();
  await row.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }).click();

  // The same immutable record a self-service signature produces, so the
  // blocker is genuinely gone rather than merely hidden: the row's next act is
  // one tap.
  await expect(row.getByRole("button", { name: "Check in Priya Sharma" })).toBeVisible();
  await expect(page).toHaveURL(onCounter(counter));
});
