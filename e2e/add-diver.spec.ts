import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { disclosureSettled } from "./dom-helpers";
import { expect, makeActivitySafe, settleStaffHydration, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { openRosterNotes, rosterRow } from "./roster-helpers";
import {
  addGuestForm,
  createTrip,
  findTripOnBoard,
  openAddAGuest,
  openNewGuestForm,
  openRosterRow,
  openTripActivity,
  openTripFromBoard,
  openTripTab,
} from "./trip-page-helpers";
import { HELD_SEND_TIMEOUT_MS } from "./waiver-helpers";

const staff = staffTranslator("en-US");

const diverAddedWaiverUndeliveredCopy = staffTranslator("en-US")(
  "trips.notices.diverAddedWaiverUndelivered",
);
const bookedWaiverUndeliveredCopy = staffTranslator("en-US")(
  "divers.notices.bookedWaiverUndelivered",
);
const pickedHanaCopy = staffTranslator("en-US")("shared.identityCheck.reasonPickedName", {
  bookedAs: "Hana Park",
  name: "June Park",
});
const identitySplitWaiverReadyCopy = staffTranslator("en-US")(
  "trips.notices.identitySplitWaiverReady",
);

signedInAsOwner();

/** The private-notes `<details>` is uncontrolled: a redirect may leave it open or closed. */
async function openPrivateNotes(page: Page) {
  const row = await rosterRow(page, "Walk-in Wanda");
  await openRosterNotes(row);
  const details = row.locator("details").filter({
    has: page.locator(":scope > summary", { hasText: /Private notes/ }),
  });
  // The frame where `open` flips is not the frame where it is laid out.
  await disclosureSettled(details);
  return details;
}

/** A capacity-1 trip of the spec's own with one walk-in seated: the boat is full afterwards. */
async function openNewTripWithWalkIn(page: Page, titlePrefix: string): Promise<string> {
  const title = `${titlePrefix} ${e2eNow().getTime()}`;

  await createTrip(page, {
    title,
    date: daysFromNow(3),
    departsAt: "09:00",
    returnsAt: "11:00",
    capacity: 1,
  });

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, title);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();

  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);

  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill("Walk-in Wanda");
  await page.getByLabel("Email").fill(`wanda-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

  await expect(page.getByRole("alert").first()).toContainText(diverAddedWaiverUndeliveredCopy);
  await expect(
    page.getByRole("button", { name: "Walk-in Wanda", exact: true, expanded: true }),
  ).toBeVisible();
  await expect(page.locator('[data-trip-phases] a[data-phase="filling"]')).toContainText("1 of 1");

  return title;
}

test("staff adds a walk-in diver, and keeps a private note about them", async ({ page }) => {
  // Every step resolves; the sum of the status-toast waits passes the default budget.
  test.setTimeout(30_000);
  await openNewTripWithWalkIn(page, "Walk-in Test Trip");

  const privateNotes = await openPrivateNotes(page);
  await privateNotes.scrollIntoViewIfNeeded();
  const notesScroll = await page.evaluate(() => window.scrollY);
  const tripUrl = page.url();
  await page.getByLabel(staff("trips.roster.addNoteLabel")).fill("Needs a small wetsuit staged.");
  await page.getByRole("button", { name: staff("trips.roster.addPrivateNote") }).click();
  await expect(page).toHaveURL(tripUrl);
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - notesScroll))
    .toBeLessThan(100);
  await openPrivateNotes(page);
  await expect(page.getByText("Needs a small wetsuit staged.")).toBeVisible();

  await page.getByRole("button", { name: staff("trips.roster.delete") }).click();
  await expect(
    page.getByRole("status").filter({ hasText: staff("trips.roster.noteDeletedToast") }),
  ).toBeVisible();
  await expect(
    page.locator("summary[data-guest-fact]", { hasText: staff("trips.fact.notes") }),
  ).toContainText("None");
  await expect(page.getByText("Needs a small wetsuit staged.")).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("status")).toContainText(staff("trips.notices.noteAdded"));
  await openPrivateNotes(page);
  await expect(page.getByText("Needs a small wetsuit staged.")).toBeVisible();

  await page.getByRole("button", { name: staff("trips.roster.delete") }).click();
  await expect(
    page.locator("summary[data-guest-fact]", { hasText: staff("trips.fact.notes") }),
  ).toContainText(staff("trips.fact.none"));

  await openTripActivity(page);
  await expect(page.getByText(/added a private note about Walk-in Wanda/).first()).toBeVisible();
  await expect(page.getByText(/deleted a private note about Walk-in Wanda/).first()).toBeVisible();
});

// story: DESK-05
test("staff wait-lists a diver once the trip is full, and invites them to a seat", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2), after a new trip filled by a walk-in
  // and a wait-listed diver. Measured 2026-10-24 by trace: 8.1s of fixtures
  // (sign-in storage and the per-test reset), 15s from the new trip to the
  // wait list, then the 8s hold: 31s, past 30 every local run. Split, each
  // half would build the same full trip.
  test.setTimeout(45_000);
  await openNewTripWithWalkIn(page, "Wait-list Test Trip");

  const addNew = (await addGuestForm(page)).locator('a[href*="waitlist=true"]', {
    hasText: staff("trips.addDiver.addDiver"),
  });
  await expect(addNew).toBeVisible();
  await addNew.click();
  await page.waitForURL(/\/divers\?add=1/);
  await page.getByLabel("Full name").fill("Waitlist Wally");
  await page.getByLabel("Email").fill(`wally-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToWaitlist") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

  await expect(page.getByRole("status")).toContainText(staff("trips.notices.diverWaitlisted"));
  await expect(page.locator("#who-wants-in")).toBeVisible();
  await expect(page.getByText("Waitlist Wally")).toBeVisible();

  // The send may fall back to a mailto: the test cannot follow, so only the recorded state is asserted.
  const offer = page.getByRole("button", { name: "Offer Waitlist Wally a seat" });
  // A tap before React owns the form submits it natively and holds nothing.
  await expect(offer.locator("xpath=ancestor::form")).toHaveAttribute("data-hydrated", "true");
  await offer.click();
  // The offer holds eight seconds with Undo first.
  await expect(page.getByText(/offered /).filter({ visible: true })).toBeVisible({
    timeout: HELD_SEND_TIMEOUT_MS,
  });
});

test("staff adds a returning diver by picking them, no re-entry", async ({ page }) => {
  // Every step resolves; the sum of the waits passes the default budget.
  test.setTimeout(30_000);
  const title = `Returning Diver Trip ${e2eNow().getTime()}`;

  await createTrip(page, {
    title,
    date: daysFromNow(4),
    departsAt: "09:00",
    returnsAt: "11:00",
    capacity: 6,
  });

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, title);
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);

  const addDiver = await addGuestForm(page);

  // Enter submits the picker's GET form, before and after hydration.
  await addDiver
    .getByLabel(staff("trips.addDiver.findLabel"))
    .filter({ visible: true })
    .fill("Priya");
  await addDiver
    .getByLabel(staff("trips.addDiver.findLabel"))
    .filter({ visible: true })
    .press("Enter");

  const candidate = addDiver.getByRole("button", { name: "Add Priya Sharma to the trip" });
  await expect(candidate).toBeVisible();
  await candidate.click();

  await expect(page.getByRole("alert").first()).toContainText(diverAddedWaiverUndeliveredCopy);
  const roster = page.locator("#roster");
  await expect(roster.getByText("Priya Sharma").filter({ visible: true })).toBeVisible();

  const again = await openAddAGuest(page);
  await again.fill("Priya");
  await again.press("Enter");
  await expect(page.getByText(/No returning diver matches/)).toBeVisible();
});

// story: DESK-04
test("a diver seated off the name prompt is blocked until staff confirm it is them", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const title = `Name Match Trip ${e2eNow().getTime()}`;
  await createTrip(page, {
    title,
    date: daysFromNow(6),
    departsAt: "09:00",
    returnsAt: "11:00",
    capacity: 6,
  });

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, title);
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);

  await openNewGuestForm(page);

  // One letter off "Marisol Vega", who has a dive day in the seeded history.
  await page.getByLabel(staff("divers.page.fullNameLabel")).fill("Marisol Vegas");
  await page.getByLabel("Email").fill(`marisol-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  await expect(
    page.getByRole("heading", { name: /Is this the same Marisol Vegas\?/ }),
  ).toBeVisible();
  await expect(page.getByText(/Last dive day here: /)).toBeVisible();

  await page.getByRole("button", { name: "Marisol Vega", exact: true }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

  await expect(page.getByText(/the seat is held until you confirm/)).toBeVisible();

  const roster = page.locator("#roster");
  await expect(
    roster.getByRole("button", { name: "Marisol Vega", exact: true, expanded: true }),
  ).toBeVisible();
  await expect(roster.getByRole("button", { name: "Same person as Marisol Vega" })).toBeVisible();

  await page.getByRole("button", { name: "Same person as Marisol Vega" }).click();
  await page.getByRole("button", { name: staff("trips.roster.identityConfirmButton") }).click();
  await expect(page.getByRole("status")).toContainText("Identity confirmed.");
  await expect(page.getByRole("button", { name: /^Same person as / })).toHaveCount(0);
});

/** An off-origin `?returnTo=` is ignored, in the redirect after the write and in the back link. */
test("a crafted returnTo is ignored, before and after the create", async ({ page }) => {
  const crafted = "/shop/blue-mantis/divers?add=1&returnTo=https%3A%2F%2Fevil.invalid%2Fsteal";
  await page.goto(crafted);
  await expect(
    page.getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") }),
  ).toBeVisible();

  // A name no seeded diver matches, so the create skips the same-person prompt.
  await page
    .getByLabel(staff("divers.page.fullNameLabel"))
    .fill(`Quorrax Zylbender ${e2eNow().getTime()}`);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();

  await page.waitForURL(/\/shop\/blue-mantis\/divers\/[^/?#]+\?edit=1/);

  await page.goto(crafted);
  for (const name of ["All divers", "Cancel"]) {
    await expect(page.getByRole("link", { name, exact: true }).first()).toHaveAttribute(
      "href",
      /^\/shop\/blue-mantis\//,
    );
  }
});

/** Creates a departure with room on it and returns its id. */
async function scheduleTrip(page: Page, title: string, inDays: number, capacity = 4) {
  await createTrip(page, {
    title,
    date: daysFromNow(inDays),
    departsAt: "09:00",
    returnsAt: "11:00",
    capacity,
  });
  // Creating a departure settles on the board, so the id comes from the card's href.
  const href = await (await findTripOnBoard(page, "blue-mantis", title)).getAttribute("href");
  const tripId = href?.match(/\/trips\/([^/?]+)/)?.[1];
  if (!tripId) throw new Error(`could not read the trip id for "${title}"`);
  return tripId;
}

test("booking a diver from their record issues their waiver, like every other door", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const title = `Diver Record Trip ${e2eNow().getTime()}`;
  const tripId = await scheduleTrip(page, title, 5);

  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: "Priya Sharma" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  await page.locator("summary", { hasText: staff("trips.addDiver.heading") }).click();
  // Option values are trip ids, so the label's locale format does not matter.
  await page.getByLabel(staff("trips.roster.moveSeatTo"), { exact: true }).selectOption(tripId);
  await page.getByRole("button", { name: "Book", exact: true }).click();
  await expect(page.getByRole("alert").first()).toContainText(bookedWaiverUndeliveredCopy);

  await page.goto(`/shop/blue-mantis/trips/${tripId}`);
  const priya = await openRosterRow(page, "Priya Sharma");
  await expect(
    page.getByRole("button", { name: "Priya Sharma", exact: true, expanded: true }),
  ).toBeVisible();
  await expect(priya.getByText(staff("trips.roster.waiverSent")).first()).toBeVisible();
  await openTripActivity(page);
  await expect(page.getByText(/added Priya Sharma to the trip/)).toBeVisible();
});

test("the global Add-booking door seats a diver on a departure chosen from scratch", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const title = `Global Door Trip ${e2eNow().getTime()}`;
  const tripId = await scheduleTrip(page, title, 8);

  await page.goto("/shop/blue-mantis/schedule/board");
  await page.getByRole("link", { name: staff("trips.addDiver.heading") }).click();
  await expect(page).toHaveURL(/\/shop\/blue-mantis\?call=1$/);
  await expect(
    page.getByRole("heading", { level: 2, name: staff("trips.addDiver.heading") }),
  ).toBeVisible();

  // The date is the group heading, not repeated on every row.
  const firstDay = page
    .getByRole("region", { name: staff("bookings.new.tripHeading") })
    .getByRole("heading", { level: 3 })
    .first();
  await expect(firstDay).toBeVisible();
  const dayLabel = ((await firstDay.textContent()) ?? "").trim();
  expect(dayLabel).not.toBe("");
  await expect(
    page.getByRole("list", { name: dayLabel }).getByRole("listitem").first(),
  ).not.toContainText(dayLabel);

  // The nav button, not ⌘K, which works only once the page has hydrated.
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("combobox", { name: /Search divers/ }).fill("booking");
  await page.getByRole("option", { name: staff("trips.addDiver.heading") }).click();
  await expect(page).toHaveURL(/\/shop\/blue-mantis\?call=1$/);
  await page.getByLabel(staff("bookings.new.day.label"), { exact: true }).fill(daysFromNow(8));
  await page.getByRole("button", { name: staff("bookings.new.day.show"), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`from=${daysFromNow(8)}`));
  await expect(page.getByRole("link", { name: title })).toBeVisible();
  await page.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}\\?add=1$`));
  await expect(
    page.getByRole("searchbox", { name: staff("trips.addDiver.findLabel") }),
  ).toBeFocused();

  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill("Phoned In Pat");
  await page.getByLabel("Email").fill("pat@example.com");
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();

  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}`));
  await expect(page.getByRole("alert").first()).toContainText(staff("trips.notices.diverAdded"));
  await expect(
    page.getByRole("button", { name: "Phoned In Pat", exact: true, expanded: true }),
  ).toBeVisible();
});

// story: DESK-05
test("a full boat's add band offers the wait list, never a seat", async ({ page }) => {
  test.setTimeout(45_000);
  const title = `Global Door Full ${e2eNow().getTime()}`;
  const tripId = await scheduleTrip(page, title, 9, 1);

  // Two staff, one seat left: this screen leaves a stale pick standing.
  const stale = makeActivitySafe(await page.context().newPage());
  await stale.goto(`/shop/blue-mantis/trips/${tripId}?add=1&diverq=Priya`);
  await settleStaffHydration(stale);
  const stalePick = stale.getByRole("button", { name: "Add Priya Sharma to the trip" });
  await expect(stalePick).toBeVisible();

  await page.goto(`/shop/blue-mantis/trips/${tripId}?add=1`);
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill("First Aboard Fay");
  await page.getByLabel("Email").fill("fay@example.com");
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await expect(page.getByRole("alert").first()).toContainText(staff("trips.notices.diverAdded"));

  // The server is the refusal of record.
  await stalePick.click();
  await expect(stale.getByRole("alert").filter({ hasText: "That trip is full" })).toBeVisible();
  // Seats only: Filling also lists who wants in, where Priya can stand.
  await expect(await rosterRow(stale, "First Aboard Fay")).toHaveCount(1);
  await expect(await rosterRow(stale, "Priya Sharma")).toHaveCount(0);
  await stale.close();

  await page.goto(`/shop/blue-mantis/trips/${tripId}?add=1`);
  await expect(
    (await addGuestForm(page)).getByRole("link", {
      name: staff("trips.addDiver.addDiver"),
      exact: true,
    }),
  ).toHaveAttribute("href", /waitlist=true/);
  await expect(page.getByText(title).first()).toBeVisible();
});

/** The seed books Hana Park, matched to June Park; "Different person" gives the seat its own record. */
test("a held seat that is someone else gets its own diver record", async ({ page }) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Night Dive — City of Washington");
  await openTripTab(page, "Trip");
  const row = (await rosterRow(page, "June Park")).filter({ visible: true }).first();
  await expect(row).toContainText(pickedHanaCopy);

  await row.getByText(staff("shared.identityCheck.different")).click();
  await expect(row.getByLabel(staff("shared.identityCheck.newNameLabel"))).toHaveValue("Hana Park");
  // H-20261007-held-seat-split-into: a blank date would read as an adult, so the split is refused.
  await row.getByRole("button", { name: staff("shared.identityCheck.split") }).click();
  await expect(page.getByRole("status")).toContainText("Add their date of birth.");
  await expect(row).toContainText(pickedHanaCopy);
  await row.getByText(staff("shared.identityCheck.different")).click();
  await expect(row.getByLabel(staff("shared.identityCheck.adultAttested"))).not.toBeChecked();
  await expect(row.getByLabel(/^Email/)).toHaveValue("");
  await row.getByLabel(/^Date of birth/).fill("2011-04-09");
  await row.getByLabel(/^Email/).fill(`hana-${e2eNow().getTime()}@example.com`);
  await row.getByRole("button", { name: staff("shared.identityCheck.split") }).click();

  await expect(page.getByRole("status")).toContainText("They have their own diver record now");
  await expect(page.getByRole("status")).toContainText(identitySplitWaiverReadyCopy);
  const hana = (await rosterRow(page, "Hana Park")).filter({ visible: true }).first();
  await expect(hana).toBeVisible();
  await expect(hana.getByRole("button", { name: /^Same person as / })).toHaveCount(0);
});
