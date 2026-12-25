import { LOST_MASK } from "../src/db/seed/booth";
import { staffTranslator } from "../src/i18n/staff-messages";
import { manifestRow, openDeckDetails } from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { counterPath } from "./helpers";
import { guestAction, openRosterDetails } from "./roster-helpers";
import { openTripFromBoard, openTripTab, seededTripId } from "./trip-page-helpers";
import { HELD_SEND_TIMEOUT_MS } from "./waiver-helpers";

const PARKING_NOTE = "Marina lot is closed, park at the Elks lodge: parking.example/map";

const addedOwesReleaseSamCopy = staffTranslator("en-US")("desk.dockRider.addedOwesRelease", {
  name: "Sam Rider",
});

const staff = staffTranslator("en-US");

/**
 * The departure desk (batch 4): somebody added at the dock (D6), a note to
 * everyone on a departure (J4), and what the crew finds aboard after it (J2).
 * Each against the demo's own reef boat, which the frozen clock puts five
 * hours out (2:30 PM against 9:30 AM).
 */

const REEF = "Two-Tank Reef — Molasses & French";
const SAILED = "Dawn Two-Tank — Molasses Reef";

signedInAsOwner();

// story: ROLL-06
test("a captain adds a rider at the dock, who counts at once and only once", async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, REEF);
  await openTripTab(page, "Manifest");

  await openDeckDetails(page);
  await page.locator("#dock-rider summary").click();
  const form = page.getByTestId("dock-rider-form");
  await form.getByLabel(staff("desk.dockRider.name")).fill("Sam Rider");
  await form.getByLabel(staff("desk.dockRider.emergencyName"), { exact: true }).fill("Jo Rider");
  await form.getByLabel(staff("desk.dockRider.emergencyPhone")).fill("+1 305 555 0199");
  await form.getByRole("button", { name: staff("desk.dockRider.submit") }).click();
  // A seat is not boarding: the demo shop asks for its release, so the notice
  // says the rider still owes it and hands the release over.
  await expect(page.getByText(addedOwesReleaseSamCopy, { exact: false })).toBeVisible();
  // A seat's release has no link of its own to hand over: it lives on the
  // rider's thread (ADR 20261105-waiver-folds-into-the-thread).
  await expect(form.getByRole("link", { name: staff("desk.dockRider.openRelease") })).toHaveCount(
    0,
  );
  await expect(await manifestRow(page, "Sam Rider")).toBeVisible();

  // The same name again is a second tap, not a second rider.
  await openDeckDetails(page);
  const again = page.getByTestId("dock-rider-form");
  await again.getByLabel(staff("desk.dockRider.name")).fill("sam rider");
  await again.getByLabel(staff("desk.dockRider.emergencyName"), { exact: true }).fill("Jo Rider");
  await again.getByLabel(staff("desk.dockRider.emergencyPhone")).fill("+1 305 555 0199");
  await again.getByRole("button", { name: staff("desk.dockRider.submit") }).click();
  await expect(page.getByText(staff("desk.dockRider.refusals.alreadyAboard"))).toBeVisible();
});

test("a note to everyone holds, carries a link, and is recorded once sent", async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, REEF);
  await page.goto(`${new URL(page.url()).pathname}?view=edit#departure-note`);

  const box = page.getByTestId("departure-note-body");
  await expect(box).toBeVisible();
  const send = page.getByRole("button", { name: staff("desk.departureNote.submit") });
  // A note may carry a link (#4062).
  await box.fill(PARKING_NOTE);
  await expect(send).toBeEnabled();
  await page.locator("form[data-hydrated='true']").filter({ has: box }).waitFor();
  await send.click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.getByText(/^Sent\. \d+ of \d+ delivered\.$/)).toBeVisible({
    timeout: HELD_SEND_TIMEOUT_MS,
  });
  await expect(page.getByTestId("departure-notes")).toContainText(PARKING_NOTE);
});

test("the crew records something left aboard and the shop hands it back", async ({ page }) => {
  test.setTimeout(45_000);
  // The demo's dawn boat has already sailed, so its Boat tab carries "Left aboard".
  const tripId = await seededTripId(page, "blue-mantis", SAILED);
  await page.goto(`/shop/blue-mantis/trips/${tripId}/manifest`);
  await openDeckDetails(page);
  const form = page.getByTestId("lost-item-form");
  await form.getByLabel(staff("desk.lostFound.description")).fill("Blue mask, seat 4");
  const seat = form.getByLabel(staff("desk.lostFound.seat"));
  const owner = (await seat.locator("option").nth(1).textContent())?.trim() ?? "";
  expect(owner).not.toBe("");
  await seat.selectOption({ label: owner });
  await form.getByRole("button", { name: staff("desk.lostFound.submit") }).click();
  // The Boat tab's print-only sheet lists the same item; the screen's row is the visible one.
  const item = page
    .getByTestId("lost-item")
    .filter({ visible: true })
    .filter({ hasText: "Blue mask, seat 4" });
  await expect(item).toContainText(owner);
  await expect(item.getByRole("button", { name: `Tell ${owner}` })).toBeVisible();

  // **Today gives Lost and found its door** (fifth loop, item 7): one row
  // while anything waits, counted, opening the list.
  await page.goto("/shop/blue-mantis");
  const waiting = page.getByRole("link", { name: staff("today.lostItems.action") });
  await expect(waiting).toHaveAttribute("href", "/shop/blue-mantis/lost-found");
  await expect(page.getByText(/^\d+ things? waiting to go home$/)).toBeVisible();
  await waiting.click();
  await page.waitForURL("**/shop/blue-mantis/lost-found");
  const row = page.getByTestId("lost-item").filter({ hasText: "Blue mask, seat 4" });
  await expect(row).toContainText(SAILED);
  await row.getByRole("button", { name: staff("desk.lostFound.returned"), exact: true }).click();
  // Handed back, it leaves the list; the demo's own left-behind mask (H-20261022-demo-seeds-six-hidden)
  // still waits for its diver, booked tomorrow.
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("lost-item").filter({ hasText: LOST_MASK })).toBeVisible();
});

/**
 * H-20261015-aboard-diver-removal-at: a diver the crew marked aboard a boat that has left cannot be taken
 * off the roster. The dawn boat is home with its sailed seats boarded, so a
 * sailed row's Remove says why and offers no confirm; the seat stays.
 */
// story: ROLL-05
test("Remove on a diver marked aboard a boat that has left says why and changes nothing", async ({
  page,
}) => {
  const tripId = await seededTripId(page, "blue-mantis", SAILED);
  await page.goto(counterPath("blue-mantis", tripId));
  await page.getByRole("heading", { name: /^Sailed · \d+$/ }).waitFor();
  const row = page.locator('#roster li[id^="booking-"]').first();
  await openRosterDetails(row);
  await guestAction(row, staff("trips.roster.removeBooking"));
  // The sentence after the diver's name, from the bundle.
  const why = staff("trips.roster.removeAboard", { name: "" }).trim();
  await expect(row.getByRole("status").filter({ hasText: why })).toBeVisible();
  await expect(
    row.getByRole("button", { name: staff("trips.roster.removeBookingConfirmButton") }),
  ).toHaveCount(0);
});
