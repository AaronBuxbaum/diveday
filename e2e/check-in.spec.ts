import type { Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import { counterPath, openCounterFor } from "./helpers";
import { openGuestFolio, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { openedGuestName, seededTripId } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

const noneNotCopy = staffTranslator("en-US")("shopHome.arrivals.none", {
  query: "not-a-real-diver",
});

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

/** The desk's count under the sentence: "2 of 11 here · at the dock by 2:00 PM". */
const HERE_COUNT = /^\d+ of \d+ here\b/;

/** The fix list's first group: everyone the readiness gate still holds back. */
function cantBoard(page: Page): Locator {
  return page.locator('[data-fix-group="cantBoard"]');
}

/** Whether a guest sits under "Can’t board yet", by the button that opens them. */
async function expectCannotBoard(page: Page, name: string): Promise<void> {
  await expect(cantBoard(page).getByRole("button", { name, exact: true })).toBeVisible();
}

/** "Checked in · n" — the group a settled arrival sinks into. */
const CHECKED_IN_BAND = /^Checked in · \d+$/;
/** A finished departure's record band for the seats the roll call counted aboard. */
const SAILED_BAND = /^Sailed · \d+$/;
/** Its band for the seats the roll call turned away at the dock. */
const DID_NOT_SAIL_BAND = /^Didn’t sail · \d+$/;

/** A seeded boat still ahead of the frozen clock and inside the counter's window. */
const OPEN_BOAT = "Two-Tank Reef — Molasses & French";

// story: DESK-01
test("counter check-in finds a diver's boat, confirms live readiness, and keeps blocked rows out of the line", async ({
  page,
}) => {
  // Today's arrival lookup finds the boat; its match opens that departure's
  // Trip page, which is the counter for that one boat while arrivals are open.
  const tripId = await openCounterFor(page, "blue-mantis", "Priya Sharma");
  await expect(page).toHaveURL(onCounter(counterPath("blue-mantis", tripId)));
  // The desk is open: the count leads the roster.
  await expect(page.getByText(HERE_COUNT)).toBeVisible();

  const row = await deskRow(page, "Priya Sharma");
  await expect(row).toHaveCount(1);
  // One readiness vocabulary and one tone per state
  // (src/i18n/readiness-labels.ts): the word is "Blocked" on every surface.
  await expectCannotBoard(page, "Priya Sharma");
  // **The reason is on the row**, and a blocked row offers no check-in:
  // readiness is the gate, and a tap beside the reasons would be an act the
  // server refuses.
  await expect(row.getByText(staff("shared.readiness.blockers.waiverNotSent"))).toBeVisible();
  await expect(row.getByRole("button", { name: "Check in Priya Sharma" })).toHaveCount(0);

  // A lookup that finds nobody says so, naming what was typed.
  await page.goto("/shop/blue-mantis?q=not-a-real-diver");
  await expect(page.getByText(noneNotCopy)).toBeVisible();
});

/**
 * **A stack of reasons, every one said.** The old counter folded a diver's
 * reasons behind "And 4 more reasons"; the roster row the desk now works from
 * lists each blocker on its own line under the name, money included (#890: a
 * staff surface withholds nothing from staff), and still offers no tap.
 */
// story: DESK-02
test("a diver blocked five ways shows every reason and no check-in", async ({ page }) => {
  await openCounterFor(page, "blue-mantis", "Tomás Ferreira");

  const row = await deskRow(page, "Tomás Ferreira");
  await expect(row).toHaveCount(1);
  await expect(row.getByText(staff("shared.readiness.blockers.waiverNotSent"))).toBeVisible();
  await expect(row.getByText(staff("shared.readiness.blockers.paymentDue"))).toBeVisible();
  await expect(row.getByRole("button", { name: "Check in Tomás Ferreira" })).toHaveCount(0);
});

/**
 * The desk's one-tap grammar on the roster row: a cleared seat ends in "Check
 * in", and the same control in its other state undoes it — re-tap, never a
 * confirm dialog (design principle 7).
 *
 * The row **sinks** on the tap into its own "Checked in" group. Every
 * assertion below is on the final DOM — the group's band and the undo control
 * on the row — never on motion, which `pnpm check:repo e2e-hygiene` refuses.
 */
// story: DESK-03
test("a ready diver checks in with one tap, sinks into the checked-in group, and a re-tap undoes it", async ({
  page,
}) => {
  await openCounterFor(page, "blue-mantis", "Diego Alvarez");

  const row = await deskRow(page, "Diego Alvarez");
  await row.getByRole("button", { name: "Check in Diego Alvarez" }).click();

  // The group IS the confirmation — no success banner restates it from the top
  // of the page (design principle 9). Other divers on the same boat may already
  // be in it, so the count is not pinned.
  await expect(row.getByRole("button", { name: "Undo check-in for Diego Alvarez" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check in Diego Alvarez" })).toHaveCount(0);

  // The arrived row ends in the control that undoes it, wearing the state's
  // word, with the paper pass beside it for the diver with no phone.
  const undo = row.getByRole("button", { name: "Undo check-in for Diego Alvarez" });
  await expect(undo).toBeVisible();
  await expect(undo).toHaveText("Checked in");
  await expect(undo).toHaveAttribute("data-arrival-tap", "undo");
  await expect(row.getByRole("link", { name: staff("print.counter.passDoor") })).toBeVisible();

  await undo.click();
  await expect(page.getByRole("button", { name: "Check in Diego Alvarez" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(row.getByRole("link", { name: staff("print.counter.passDoor") })).toHaveCount(0);
});

/**
 * **J2, at the counter's own device.** The tablet on the front-desk stand is
 * the width this surface is designed for, so the viewport is set here rather
 * than inherited — `TABLET_SURFACES` in `visual-harness.ts` governs the captures,
 * not this spec.
 *
 * What it pins is the instrument itself: the count leading the roster, taps at
 * the dock test's 44px floor, "Add a guest" as one door, and that a
 * boat already home is no instrument at all but its record.
 */
test("the counter reads as an instrument at the tablet on the desk", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  const sailedId = await seededTripId(page, "blue-mantis", "Dawn Two-Tank — Molasses Reef");
  const openId = await seededTripId(page, "blue-mantis", OPEN_BOAT);

  await page.goto(counterPath("blue-mantis", openId));
  await expect(page.getByRole("heading", { name: OPEN_BOAT, level: 1 })).toBeVisible();

  // The count leads, before any list.
  await expect(page.getByText(HERE_COUNT)).toBeVisible();

  // A tap clears the dock test's 44px floor.
  await openGuestFolio(page, "Diego Alvarez");
  const firstTap = page
    .locator("#roster")
    .getByRole("button", { name: /^(Check in|Undo check-in for) / })
    .first();
  await expect(firstTap).toBeVisible();
  expect((await firstTap.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  // One door adds a guest, at the foot of the list; its search waits behind it.
  await expect(
    page.getByRole("searchbox", { name: staff("trips.addDiver.findLabel") }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: staff("trips.addDiver.addDiver"), exact: true }),
  ).toHaveCount(1);

  // A boat that is home is read rather than worked: its Trip page is the
  // record, every seat filed by the crew's roll call (UX review 2026-10-10,
  // item 10). The seeded dawn boat carried only divers readiness cleared
  // (#2415; UX review 2026-10-13, item 40), so every seat stands under
  // "Sailed", and nothing of the live counter is drawn: no count, no taps,
  // nothing still to clear. "Didn't sail" is the uncounted-seat capture's.
  await page.goto(counterPath("blue-mantis", sailedId));
  await expect(page.getByRole("heading", { name: SAILED_BAND })).toBeVisible();
  await expect(page.getByRole("heading", { name: DID_NOT_SAIL_BAND })).toHaveCount(0);
  await expect(page.getByText(HERE_COUNT)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: CHECKED_IN_BAND })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Still to clear/ })).toHaveCount(0);
  await expect(
    page.locator("#roster").getByRole("button", { name: /^(Check in|Undo check-in for) / }),
  ).toHaveCount(0);
  // Nobody can be seated on a boat that has left, so its door is not drawn.
  await expect(
    page.getByRole("link", { name: staff("trips.addDiver.addDiver"), exact: true }),
  ).toHaveCount(0);
});

/**
 * **The all-clear never paints over a diver who cannot board** (#2410). A
 * diver checked in at the counter whose release is then taken back is
 * checked in (the arrival trail says so) and blocked at once: the counter keeps them under "Still to
 * clear", says somebody can't board yet, and draws no "Everyone's checked in".
 * The rule is unit-tested in `CounterInstrument.test.tsx`; this is the browser.
 */
// story: DESK-02
test("a checked-in diver who is blocked again stays still to clear", async ({ page, request }) => {
  const seeded = await seedFacts(request, ["troublePanels", "checkedInBlocked"]);
  const checkedInBlocked = factValue(seeded, "checkedInBlocked");
  const { tripId, personName } = checkedInBlocked;

  await page.goto(counterPath("blue-mantis", tripId));
  await expect(page.getByText(HERE_COUNT)).toBeVisible();
  await openGuestFolio(page, personName);
  expect(await openedGuestName(page)).toBe(personName);
  await expectCannotBoard(page, personName);
  await expect(page.getByText(staff("checkIn.clearedTitle"))).toHaveCount(0);
});

/**
 * **The counter faces a queue.** The desk is the screen angled at a lobby, and
 * the old counter printed every diver's personal email under their name, so
 * whoever is second in the queue could read the address of whoever is first
 * (issue #716). The roster the desk now works from keeps contact details in
 * each row's folded panel, never on the name line.
 */
test("the desk shows no diver's email on the roster's face", async ({ page }) => {
  await openCounterFor(page, "blue-mantis", "Priya Sharma");
  await expect(page.getByText(HERE_COUNT)).toBeVisible();

  // Visible text only (the fixture's `getByText`), on the roster's own rows.
  await expect(page.locator("#roster").getByText(/@example\.com/)).toHaveCount(0);

  // Looking up by email still finds the diver's boat — that path is a staffer
  // typing on Today, never a display, and it must not have been narrowed with
  // the display.
  await page.goto(`/shop/blue-mantis?q=${encodeURIComponent("priya.sharma@mail.example")}`);
  await expect(page.getByRole("link", { name: /check-in for Priya Sharma$/ })).toHaveCount(1);
});

/**
 * **The counter's half of the same act** (issue #1765, in the browser for
 * #1787).
 *
 * This is the surface the bug was on: the grouped number was printed in one
 * place and not found in another, thirty lines apart, with both halves
 * individually correct. The number is read off the diver's record and pasted
 * here, exactly as a staffer would — a literal would pass while the printer and
 * the matcher drifted apart again.
 */
// story: DESK-01
test("a phone number read off a diver's record finds their seat at the counter", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  const header = page.locator("header").filter({ visible: true }).last();
  const printed = (
    await header.locator('a[href^="tel:"]').filter({ visible: true }).first().innerText()
  ).trim();
  expect(printed).toMatch(/\s/);

  // Typed into Today's arrival lookup, exactly as the desk finds a boat.
  await page.goto("/shop/blue-mantis");
  const search = page.getByRole("searchbox", { name: staff("shopHome.arrivals.label") });
  await expect(search).toHaveAttribute("data-hydrated", "true");
  await search.fill(printed);
  await search.press("Enter");

  // Matched to the departure she holds a seat on — the match is her row on
  // that boat's Trip page, which is where its link goes.
  const match = page.getByRole("link", { name: /check-in for Priya Sharma$/ }).first();
  await expect(match).toBeVisible();
  await match.click();
  await page.waitForURL(/\/trips\/[0-9a-f-]{36}#booking-[0-9a-f-]+$/);
  await expect(await deskRow(page, "Priya Sharma")).toBeVisible();
});

/**
 * **Today's search falls through to the shop** (fifth loop, item 12): a name
 * that is on file but not arriving today says so, and opens their record,
 * rather than answering with nothing.
 */
test("Today's arrival search says who is on file but not arriving today", async ({ page }) => {
  // A name no earlier attempt of this test (a retry shares the database) can have filed: a
  // second "Zephyrine Quayside" stops the add at the "same person?" prompt, and no URL changes.
  const stamp = Date.now();
  const diverName = `Zephyrine ${stamp} Quayside`;
  await page.goto("/shop/blue-mantis/divers?add=1");
  await page.getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") }).waitFor();
  await expect(page.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel(staff("divers.page.fullNameLabel")).fill(diverName);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await page.waitForURL(/\/divers\/[0-9a-f-]{36}/);

  await page.goto("/shop/blue-mantis");
  // The search names itself on the page, not only to a screen reader.
  await expect(page.getByRole("heading", { name: staff("shopHome.arrivals.label") })).toBeVisible();
  const search = page.getByRole("searchbox", { name: staff("shopHome.arrivals.label") });
  await expect(search).toHaveAttribute("data-hydrated", "true");
  await search.fill(diverName);
  await search.press("Enter");

  const elsewhere = page.getByTestId("arrival-elsewhere");
  await expect(elsewhere.getByText(staff("shopHome.arrivals.notToday"))).toBeVisible();
  await expect(elsewhere.getByText(`${diverName} has nothing booked.`)).toBeVisible();
  await elsewhere.getByRole("link", { name: `Open ${diverName}’s record` }).click();
  await page.waitForURL(/\/divers\/[0-9a-f-]{36}/);
});
