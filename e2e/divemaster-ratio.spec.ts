import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { openSettingsRow } from "./helpers";
import { openTripAbout, seededTripId } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

/**
 * The shop's target diver:divemaster ratio, end to end: one number typed in
 * Settings, and the sentence a manager reads on a departure because of it
 * (ADR 20260820-shop-divemaster-ratio).
 *
 * What this guards is the join, and the fact that the join is **advice**. The
 * arithmetic has unit tests (`src/features/crew-and-boats/divemaster-ratio.test.ts`) and so does
 * the planner that reads it (`src/features/bookings/request-advisor.test.ts`), but neither
 * can see the two things that actually matter here: that a number a shop
 * types reaches the departure page at all, and that being under target
 * refuses nothing — the crew panel still edits, the roster still seats.
 *
 * That second half is the whole difference between this and the agency course
 * ratios beside it (`src/lib/training/course-ratios.ts`), which really do refuse a seat.
 *
 * It takes a shop of its own (`privateShop`, ADR
 * 20260815-per-test-private-shops): `divers_per_divemaster` is a `shops`
 * column, `resetDemoSchedule` restores three columns of that table and this is
 * not one of them, so writing it on the shared fixture would leave every later
 * spec in the worker reading a shop whose target this test chose.
 */
test("a shop's target ratio reaches the departure, and refuses nothing", async ({
  page,
  privateShop,
}) => {
  // A mint, a live sign-in, two settings saves and three page loads.
  test.setTimeout(60_000);
  const SHOP = privateShop.slug;

  await page.goto(`/shop/${SHOP}/settings`);
  await openSettingsRow(page, "Crew schedule");

  // 1:1 — tighter than any crew a seeded departure carries, so "under target"
  // is a fact about the number rather than about how the demo happens to be
  // staffed. Today's charter carries two supervisors in the water, its
  // divemaster and its assistant instructor (`seed/trips.ts`), so a 1:1
  // target is short whatever the roster's size. The number is not asserted:
  // it follows how many people the seed puts aboard, and that is not what
  // this test is about.
  await page.getByLabel(staff("boats.diversPerDivemasterLabel")).fill("1");
  await page.getByRole("button", { name: staff("settings.main.crewSchedule.save") }).click();
  // The hub row states what it holds, so the saved target is readable without
  // opening the row again — and it is the settled signal that the save landed.
  await expect(page.getByText("1:1 divers per divemaster")).toBeVisible();

  const tripId = await seededTripId(page, SHOP, "Two-Tank Reef — Molasses & French");
  await page.goto(`/shop/${SHOP}/trips/${tripId}`);
  await openTripAbout(page);

  // `#crew` by id: the crew region inside Edit trip's "Crew" row,
  // which opens itself while the departure is under target (there is work to
  // do) and has no heading of its own — the row above it is the heading.
  const crew = page.locator("section#crew");
  await expect(crew).toContainText(/Your 1:1 target wants \d+ divemasters/);

  // Advice, not a gate: the panel a shop fixes this in is still fully working
  // while the departure is under target, and nothing on the page has refused.
  await expect(crew.getByRole("combobox").first()).toBeEnabled();

  // The other half of the join: the crew this departure needs is *derived* from
  // the number, not a constant that happens to read 9. Same nine divers, same
  // two supervisors aboard, a looser target — three divemasters.
  await page.goto(`/shop/${SHOP}/settings`);
  await openSettingsRow(page, "Crew schedule");
  await page.getByLabel(staff("boats.diversPerDivemasterLabel")).fill("4");
  await page.getByRole("button", { name: staff("settings.main.crewSchedule.save") }).click();
  await expect(page.getByText("4:1 divers per divemaster")).toBeVisible();

  await page.goto(`/shop/${SHOP}/trips/${tripId}`);
  await openTripAbout(page);
  await expect(crew).toContainText("Your 4:1 target wants 3 divemasters");
});
