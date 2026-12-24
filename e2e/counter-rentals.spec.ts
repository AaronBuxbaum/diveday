import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, settleAddPanel, settleStaffHydration, signedInAsOwner, test } from "./fixtures";

const staff = staffTranslator("en-US");

/**
 * Counter rentals (ADR 20260815-minimal-gear-register, amended 2026-10-08):
 * lending tagged units to somebody who is not on a boat, from the register's
 * "Rent out" through the printable ticket, the handover, and the return.
 * Every write lands on blue-mantis's gear tables, which `/api/test/reset`
 * deletes and re-seeds, so nothing reserved here leaks into the next spec.
 */

const CUSTOMER = "Priya Sharma";

/**
 * To the units step, renting to {@link CUSTOMER}.
 *
 * Every test but one opens the search's own URL (`?q=`), one navigation where
 * the register's door, the form and its submit cost three server renders
 * before the test reaches what it is about, and the longest of these tests ran
 * past the 15-second default on a loaded shard (issue #2538). The door and the
 * search box keep one test of their own (`fromRegister`).
 */
async function startRentalForCustomer(page: Page, { fromRegister = false } = {}) {
  if (fromRegister) {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "Rent out", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Rent out" })).toBeVisible();
    await page.getByLabel(staff("seatDiver.findLabel")).fill("Priya");
    await page.getByRole("button", { name: staff("trips.addDiver.findLabel") }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === "Priya");
    // The native GET loads a new document; wait for React before choosing a result.
    await settleStaffHydration(page);
  } else {
    await page.goto("/shop/blue-mantis/gear?add=rental&q=Priya");
  }
  await settleAddPanel(page);
  await page.getByRole("link", { name: `Rent to ${CUSTOMER}` }).click();
  // The window defaults to today; the free units for it are listed at once.
  await expect(
    page.getByRole("group", { name: staff("counterRentals.new.kindsAria") }),
  ).toBeVisible();
  // The person chosen rides the URL from here on.
  return new URL(page.url()).searchParams.get("personId") ?? "";
}

/**
 * Puts one unit on the "going out" list: its kind's chip, then its tile, whose
 * name starts with the tag (a size and service words may follow it).
 */
async function pickUnit(page: Page, kind: string, label: string) {
  await page
    .getByRole("group", { name: staff("counterRentals.new.kindsAria") })
    .getByRole("button", { name: new RegExp(`^${kind}\\b`) })
    .click();
  const tile = page.getByRole("button", { name: new RegExp(`^${label}(\\b|$)`) });
  await tile.click();
  // The tile answers where the finger is, and the bill below lists the pick.
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .getByRole("list", { name: staff("counterRentals.new.pickedHeading") })
      .getByText(label, { exact: true }),
  ).toBeVisible();
}

/** Answers "How they pay", which every rental with picks asks. */
async function payBy(page: Page, choice: "Cash" | "Card machine" | "No charge") {
  await page.getByRole("radio", { name: new RegExp(`^${choice}`) }).check();
}

test.describe("staff", () => {
  signedInAsOwner();

  test("prices the picks, records a cash payment, and shows it on the ticket", async ({ page }) => {
    await startRentalForCustomer(page);
    await pickUnit(page, "Mask", "Mask #2");
    await pickUnit(page, "Fins", "Fins #2");
    // The shop's own prices, a running total, and the bar at the foot that
    // says how many and how much the whole time (Aaron, 2026-10-09). The demo
    // prices mask and fins as one pair, carried on the fins.
    await expect(page.getByText("2 items", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("list", { name: staff("counterRentals.new.pickedHeading") }),
    ).toContainText("$8.00");
    await payBy(page, "Cash");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();

    await expect(
      page
        .getByRole("status")
        .filter({ hasText: staff("counterRentals.ticket.notice.rentedPaid") }),
    ).toBeVisible();
    const payment = page.getByRole("region", {
      name: staff("counterRentals.ticket.payment.heading"),
    });
    await expect(payment).toContainText("Paid");
    await expect(payment).toContainText("Cash");
    await expect(payment).toContainText("$8.00");
  });

  test("rents units out at the counter, hands them over, and takes them back", async ({ page }) => {
    await startRentalForCustomer(page);
    // The waiver is said while Priya is still at the counter choosing gear,
    // with the link to send (issue #2346); nothing below waits on it (H-20261008-counter-rental-waiver-informs).
    await expect(page.getByText("Waiver: Not signed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send waiver" })).toBeVisible();
    await pickUnit(page, "Mask", "Mask #2");
    await pickUnit(page, "Fins", "Fins #2");
    await payBy(page, "No charge");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();

    // The ticket: who, what, and the one date that matters.
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.rented") }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: CUSTOMER })).toBeVisible();
    // The slip's own list: the screen above it says where each unit stands.
    const units = page.locator("#rental-ticket").getByRole("list").filter({ hasText: "Mask #2" });
    await expect(units).toContainText("Fins #2");
    await expect(page.getByText(/^Back by /)).toBeVisible();
    await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
    // The paper ends where the person signs for the gear (Aaron, 2026-10-08).
    await expect(
      page.locator("#rental-ticket").getByText("Received by", { exact: true }),
    ).toBeVisible();

    // Priya has signed nothing here: the ticket says so and offers the link,
    // and the rental went out anyway (issue #2261, H-20261008-counter-rental-waiver-informs: informs, never
    // gates). Hand over below is the proof it did not wait.
    await expect(page.getByText("Waiver: Not signed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send waiver" })).toBeVisible();

    await page.getByRole("button", { name: staff("gear.prep.handOver") }).click();
    await expect(page.getByRole("status").filter({ hasText: "Handed over" })).toBeVisible();
    await page.getByRole("button", { name: staff("gear.prep.returnAllGood") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.returned") }),
    ).toBeVisible();
    // Nothing is left to hand over or bring back.
    await expect(page.getByRole("button", { name: staff("gear.prep.returnAllGood") })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: staff("gear.prep.handOver") })).toHaveCount(0);
  });

  // Issue #2345: a walk-in's return offers the same unticked "Pull for
  // service" boxes a departure's does, and says "Pulled" because one moved.
  test("pulls a ticked unit to the bench on a service concern", async ({ page }) => {
    await startRentalForCustomer(page);
    await pickUnit(page, "Mask", "Mask #2");
    await pickUnit(page, "Fins", "Fins #2");
    await payBy(page, "No charge");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.rented") }),
    ).toBeVisible();
    await page.getByRole("button", { name: staff("gear.prep.handOver") }).click();
    await expect(page.getByRole("status").filter({ hasText: "Handed over" })).toBeVisible();

    await page.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }).click();
    // An open concern hides the fast answers: "All good" would drop the note.
    await expect(page.getByRole("button", { name: staff("gear.prep.returnAllGood") })).toHaveCount(
      0,
    );
    const bench = page.getByRole("group", { name: staff("gear.prep.returnPullToBench") });
    // Every box starts unticked: pulling is never automatic (#2205).
    await expect(bench.getByRole("checkbox")).toHaveCount(2);
    for (const box of await bench.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
    await page.getByLabel(staff("gear.prep.returnNoteLabel")).fill("Mask skirt torn");
    await bench.getByRole("checkbox", { name: "Mask #2" }).check();
    // The open concern's own submit, below the boxes, beside Cancel.
    await page.getByRole("button", { name: staff("gear.prep.returnServiceConcern") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Back. 1 pulled for service." }),
    ).toBeVisible();
  });

  test("the register sees a handed-over counter rental out, with its holder", async ({ page }) => {
    await startRentalForCustomer(page);
    await pickUnit(page, "Mask", "Mask #3");
    await payBy(page, "No charge");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.rented") }),
    ).toBeVisible();
    await page.getByRole("button", { name: staff("gear.prep.handOver") }).click();
    await expect(page.getByRole("status").filter({ hasText: "Handed over" })).toBeVisible();

    await page.goto("/shop/blue-mantis/gear");
    await expect(page.getByRole("heading", { level: 2, name: /^Out/ })).toBeVisible();
    await expect(page.getByText(CUSTOMER).first()).toBeVisible();

    // The Rentals list says the same about the holder's waiver (H-20261008-counter-rental-waiver-informs).
    await page.goto("/shop/blue-mantis/gear?view=rentals");
    const rentals = page.getByRole("region", { name: "Rentals" });
    // Scoped to the holder: other unsigned renters may share the list.
    await expect(
      rentals.getByRole("list", { name: CUSTOMER }).getByText("Waiver: Not signed").first(),
    ).toBeVisible();
  });

  test("reads the free units again as the dates change, with no button", async ({ page }) => {
    await startRentalForCustomer(page);
    await expect(page.getByText("1 day", { exact: true })).toBeVisible();
    const backBy = page.getByLabel(staff("counterRentals.new.untilLabel"));
    const from = await page.getByLabel(staff("counterRentals.new.fromLabel")).inputValue();
    const [year, month, day] = from.split("-").map(Number);
    const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 2));
    await backBy.fill(next.toISOString().slice(0, 10));
    await expect(page).toHaveURL(/until=/);
    await expect(page.getByText("3 days", { exact: true })).toBeVisible();
    // Remove takes a pick back off the list.
    await pickUnit(page, "Mask", "Mask #2");
    await page.getByRole("button", { name: "Remove Mask #2" }).click();
    await expect(
      page.getByRole("list", { name: staff("counterRentals.new.pickedHeading") }),
    ).toHaveCount(0);
    await expect(page.getByText(staff("counterRentals.new.billEmpty"))).toBeVisible();
  });

  test("offers no Rent out until something is picked, keeping who and when", async ({ page }) => {
    // The register's own door and the search box, walked once here.
    await startRentalForCustomer(page, { fromRegister: true });
    await expect(page.getByText("0 items", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Rent out", exact: true })).toBeDisabled();
    await expect(page.getByText(CUSTOMER).first()).toBeVisible();
    await pickUnit(page, "Mask", "Mask #2");
    await expect(
      page.getByRole("button", { name: staff("counterRentals.new.review"), exact: true }),
    ).toBeEnabled();
    await page
      .getByRole("button", { name: staff("counterRentals.new.review"), exact: true })
      .click();
    await expect(page.getByRole("radio", { name: /^Cash/ })).toBeFocused();
  });

  test("releases a rental nobody came back for", async ({ page }) => {
    await startRentalForCustomer(page);
    await pickUnit(page, "Mask", "Mask #3");
    await payBy(page, "No charge");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.rented") }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Release" }).click();
    // Every unit let go leaves no ticket; the register says so.
    await expect(
      page.getByRole("heading", { level: 1, name: staff("counterRentals.new.gearHeading") }),
    ).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "released" })).toBeVisible();
  });

  test("the diver record shows a counter rental and opens its ticket", async ({ page }) => {
    const personId = await startRentalForCustomer(page);
    await pickUnit(page, "Fins", "Fins #3");
    await payBy(page, "No charge");
    await page.getByRole("button", { name: "Rent out", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("counterRentals.ticket.notice.rented") }),
    ).toBeVisible();
    const ticket = page.url().split("?")[0];

    await page.goto(`/shop/blue-mantis/divers/${personId}`);
    await expect(page.getByRole("heading", { level: 1, name: CUSTOMER })).toBeVisible();
    const line = page.getByRole("link", { name: /Fins #3 · back by/ });
    await expect(line).toBeVisible();
    await line.click();
    await expect(page).toHaveURL(ticket ?? /gear\/rentals/);
  });
});
