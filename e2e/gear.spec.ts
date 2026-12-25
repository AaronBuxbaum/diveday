import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { e2eNow } from "./helpers";
import { seedFacts } from "./shop-facts";
import { seededTripId } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

const MOUTHPIECE_NOTE = "Diver mentioned the mouthpiece tastes off";

/**
 * Gear tables are reset-owned (re-seeded by `/api/test/reset`), so writes on
 * blue-mantis here leak into no other spec.
 */

/** Opens the "Add a unit" sheet once its `data-hydrated` marker says the click cannot race hydration. */
async function openAddGear(page: Page) {
  const door = page.getByRole("button", { name: staff("gear.addUnit.title"), exact: true });
  await expect(door).toHaveAttribute("data-hydrated", "true");
  await door.click();
  await expect(
    page
      .getByRole("dialog", { name: staff("gear.addUnit.title") })
      .getByLabel(staff("gear.form.label")),
  ).toBeVisible();
}

test.describe("staff", () => {
  signedInAsOwner();

  test("adds a unit to the register and finds it in the fleet", async ({ page }) => {
    const tag = `BCD E2E-${e2eNow().getTime()}`;
    await page.goto("/shop/blue-mantis/gear");
    await openAddGear(page);
    await page.getByLabel(staff("gear.form.label")).fill(tag);
    await page.getByLabel(staff("gear.form.size")).first().fill("M");
    await page.getByRole("button", { name: staff("gear.addUnit.submit") }).click();

    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.added") }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: tag })).toBeVisible();
  });

  test("the header's Add a unit is the one door, and opens the form as a sheet", async ({
    page,
  }) => {
    // The populated register offers no second door or second name for adding.
    await page.goto("/shop/blue-mantis/gear");
    const door = page.getByRole("button", { name: staff("gear.addUnit.title"), exact: true });
    await expect(door).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Add gear" })).toHaveCount(0);
    await expect(page.getByLabel(staff("gear.form.label"))).toHaveCount(0);
    await expect(door).toHaveAttribute("data-hydrated", "true");
    await door.click();
    const sheet = page.getByRole("dialog", { name: staff("gear.addUnit.title") });
    await expect(sheet.getByLabel(staff("gear.form.label"))).toBeVisible();
    await expect(sheet.locator(":focus")).toHaveCount(1);
    await expect(sheet.getByRole("button", { name: staff("gear.addUnit.submit") })).toBeVisible();
  });

  test("refuses a duplicate tag beside the field, not in a page banner", async ({ page }) => {
    const tag = `Reg E2E-${e2eNow().getTime()}`;
    await page.goto("/shop/blue-mantis/gear");
    await openAddGear(page);
    await page.getByLabel(staff("gear.form.label")).fill(tag);
    await page.getByRole("button", { name: staff("gear.addUnit.submit") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.added") }),
    ).toBeVisible();
    // Wait for the register list: until the redirect has landed, the add click
    // below can hit the pre-navigation DOM and be thrown away by the remount.
    await expect(page.getByRole("link", { name: tag })).toBeVisible();

    // `?notice=added` is a real navigation that remounts the page, so the door
    // must hydrate again.
    await openAddGear(page);
    await page.getByLabel(staff("gear.form.label")).fill(tag);
    await page.getByLabel(staff("gear.form.serialNumber")).fill("SN-E2E-4471");
    await page.getByLabel(staff("gear.form.brandModel")).fill("Apeks XTX50");
    await page.getByRole("button", { name: staff("gear.addUnit.submit") }).click();
    // Filtered by text because Next's route announcer is a second, empty role="alert".
    await expect(
      page.getByRole("alert").filter({ hasText: staff("gear.notice.duplicateLabel") }),
    ).toBeVisible();
    await expect(page.getByLabel(staff("gear.form.label"))).toHaveAttribute("aria-invalid", "true");
    // And keeps what was typed, so only the tag needs changing.
    await expect(page.getByLabel(staff("gear.form.serialNumber"))).toHaveValue("SN-E2E-4471");
    await expect(page.getByLabel(staff("gear.form.brandModel"))).toHaveValue("Apeks XTX50");
    await expect(page.getByLabel(staff("gear.form.label"))).toHaveValue(tag);
  });

  test("walks a seeded reservation through check-out and return from the unit's record", async ({
    page,
  }) => {
    // BCD #2 ships reserved against the wreck trip (src/db/seed/gear.ts).
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "BCD #2", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "BCD #2" })).toBeVisible();
    await expect(page.getByText("Wreck Trip — Spiegel Grove")).toBeVisible();

    await page.getByRole("button", { name: staff("gear.returns.checkOut") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.checkedOut") }),
    ).toBeVisible();

    await page.getByRole("button", { name: staff("gear.returns.markReturned") }).click();
    await expect(page.getByRole("status").filter({ hasText: "the unit is home" })).toBeVisible();
    await expect(page.getByText(staff("gear.unit.where.inShop"))).toBeVisible();
  });

  /** Out and overdue come from the `gearOut` fact: blue-mantis never has a unit out. */
  test("closes an overdue unit and the last one out, from the register's own rows", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["troublePanels", "gearOut"]);
    await page.goto("/shop/blue-mantis/gear");
    await expect(page.getByRole("heading", { level: 2, name: /^Overdue/ })).toBeVisible();

    // The register keeps a row per unit; each comes home on its own tap.
    await page.getByRole("button", { name: "Mark returned — BCD #2" }).click();
    await expect(page.getByRole("status").filter({ hasText: "the unit is home" })).toBeVisible();
    await page.getByRole("button", { name: "Mark returned — 3mm #1" }).click();
    await expect(page.getByRole("button", { name: "Mark returned — 3mm #1" })).toHaveCount(0);
    // A group with nothing in it is not a group — never "Overdue — 0".
    await expect(page.getByRole("heading", { level: 2, name: /^Overdue/ })).toHaveCount(0);

    // ADR 20260827-clearwater-surface-language, decision 11.
    await page.getByRole("button", { name: "Mark returned — Reg #1" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "every unit is back on the wall" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: /^Out/ })).toHaveCount(0);
  });

  /**
   * Service due is a fleet-wide view, not a group, so a large shop is not limited
   * to the units on one page. AL80-03 is due inside the register's month but
   * outside Today's six days.
   */
  test("answers what the bench owes across the whole fleet, not just the wall page", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/gear");
    const chip = page.getByRole("link", { name: "Service due (2)" });
    await expect(chip).toBeVisible();
    await chip.click();

    // Stopped now leads; the clock still running follows it.
    const rows = page.getByRole("listitem");
    await expect(
      rows.filter({ hasText: "Reg #4" }).getByText(staff("gear.status.needs_service")),
    ).toBeVisible();
    await expect(
      rows.filter({ hasText: "AL80-03" }).getByText(/^Visual inspection due /),
    ).toBeVisible();
    // Its own view: no group headings, and in-date units are out.
    await expect(page.getByRole("heading", { level: 2, name: /^On the wall/ })).toHaveCount(0);
    await expect(rows.filter({ hasText: "BCD #1" })).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("link", { name: "Service due (2)" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  /** The counter flows start on the departure's Gear tab (ADR 20261001-logbook). */
  test("assigns a free unit on the wreck trip's departure page and releases it again", async ({
    page,
  }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
    await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
    await expect(
      page.getByRole("heading", { name: staff("gear.prep.heading"), exact: true }),
    ).toBeVisible();

    // The pick is the act: no "Assign" button. A proposed row hides its picker
    // behind Change, which opens on a disabled placeholder.
    const assignments = page.locator('section[aria-labelledby="assignments-heading"]');
    const change = assignments
      .getByRole("button", { name: staff("gear.prep.proposal.change") })
      .first();
    await expect(change).toBeVisible();
    await expect(change.locator("xpath=../..")).toHaveAttribute("data-hydrated", "true");
    await change.click();
    const firstSelect = page.locator("select[id^='assign-']").first();
    await firstSelect.waitFor();
    const firstUnit = firstSelect.locator("option:not([disabled])").first();
    const suggested = (await firstUnit.textContent()) ?? "";
    const suggestedTag = suggested.split(/\s·\s/)[0]?.trim() ?? "";
    expect(suggestedTag.length).toBeGreaterThan(0);
    await firstSelect.selectOption({ label: suggested });

    // No page banner: nothing navigated.
    await expect(assignments.getByText(suggestedTag, { exact: true })).toBeVisible();
    // Named rather than `getByRole("alert")`: Next's route announcer is an empty alert.
    await expect(page.getByText("Somebody got that unit first")).toHaveCount(0);

    // `.last()` picks the innermost `<li>`, the chip, not the diver row that holds
    // seeded assignments too.
    const assignedChip = assignments.locator("li").filter({ hasText: suggestedTag }).last();
    await assignedChip.getByRole("button", { name: staff("gear.unit.where.release") }).click();
    await expect(page.getByRole("status").filter({ hasText: "Assignment released" })).toBeVisible();
  });

  /** The hand-over that precedes a return: assign, hand across, and the register agrees. */
  test("hands a diver's whole set over from the departure, and the register agrees", async ({
    page,
  }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
    await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
    const assignments = page.locator('section[aria-labelledby="assignments-heading"]');
    await expect(
      assignments.getByRole("heading", { name: staff("gear.prep.heading") }),
    ).toBeVisible();

    await expect(assignments.getByText(/^\d+ divers? still needs? gear$/)).toBeVisible();

    // A proposed row's text button reveals its picker, and the pick is the assignment.
    const change = assignments
      .getByRole("button", { name: staff("gear.prep.proposal.change") })
      .first();
    await expect(change.locator("xpath=../..")).toHaveAttribute("data-hydrated", "true");
    await change.click();
    const select = page.locator("select[id^='assign-']").first();
    await select.waitFor();
    const option = (await select.locator("option:not([disabled])").first().textContent()) ?? "";
    const tag = option.split(/\s·\s/)[0]?.trim() ?? "";
    expect(tag.length).toBeGreaterThan(0);
    await select.selectOption({ label: option });
    await expect(assignments.getByText(tag, { exact: true })).toBeVisible();

    const row = assignments.locator("li").filter({ hasText: tag }).last();
    await row
      .getByRole("button", { name: staff("gear.prep.handOver") })
      .first()
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.prep.notice.handedOver") }),
    ).toBeVisible();

    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: tag, exact: true }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: tag })).toBeVisible();
    await expect(page.getByRole("button", { name: staff("gear.returns.checkOut") })).toHaveCount(0);
  });

  /** The Gear tab proposes a unit for every piece the register can answer and confirms them at once. */
  test("assigns every proposed unit on the departure in one tap", async ({ page }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
    await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
    const assignments = page.locator('section[aria-labelledby="assignments-heading"]');
    const assignAll = assignments.getByRole("button", {
      name: /^Assign (all \d+ proposed units|the proposed unit)$/,
    });
    await expect(assignAll).toBeVisible();
    await expect(assignAll.locator("xpath=..")).toHaveAttribute("data-hydrated", "true");
    await assignAll.click();
    await expect(assignments.getByText(/^Proposed: /)).toHaveCount(0);
    await expect(assignAll).toHaveCount(0);
  });

  /**
   * The `gearOut` fact supplies a set that is out. Proves the pane shows only for that
   * diver, one tap closes the set, and a service concern refuses at the form.
   */
  test("returns a whole rental set from the departure, and refuses a wordless concern", async ({
    page,
    request,
  }) => {
    // The trip id first: the fact reshapes the board, and paging it afterwards races.
    const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
    await seedFacts(request, ["troublePanels", "gearOut"]);
    await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
    const assignments = page.locator('section[aria-labelledby="assignments-heading"]');

    // Exactly one diver has a set out, so exactly one pane exists.
    const allGood = assignments.getByRole("button", { name: staff("gear.prep.returnAllGood") });
    await expect(allGood).toHaveCount(1);

    // The concern arms a field instead of submitting.
    await assignments
      .getByRole("button", { name: staff("gear.prep.returnServiceConcern") })
      .first()
      .click();
    const note = assignments.getByLabel(staff("gear.prep.returnNoteLabel"));
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute("required", "");

    // "All good" there would drop what the staffer typed.
    await expect(allGood).toHaveCount(0);
    await assignments.getByRole("button", { name: "Cancel" }).click();
    await expect(note).toHaveCount(0);
    await allGood.click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.returnedSet") }),
    ).toBeVisible();
    await expect(
      assignments.getByRole("button", { name: staff("gear.prep.returnAllGood") }),
    ).toHaveCount(0);
  });

  test("logs a service on a unit and the clock appears in its history", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "Reg #1", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reg #1" })).toBeVisible();

    // Scoped: the register's "Notes" section makes getByLabel("Note") ambiguous.
    const service = page.getByRole("region", { name: staff("gear.unit.service.title") });
    await service
      .locator("summary")
      .filter({ hasText: staff("gear.unit.service.logDoor") })
      .click();
    // Substring on purpose: the name is "Note (optional)".
    await service
      .getByLabel(staff("gear.unit.service.note"))
      .fill("Second stage rebuilt on the bench");
    await page.getByRole("button", { name: staff("gear.unit.service.log") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.serviceLogged") }),
    ).toBeVisible();
    await page
      .locator("summary")
      .filter({ hasText: staff("workOrders.detail.historyHeading") })
      .click();
    await expect(
      page.getByText("Second stage rebuilt on the bench", { exact: true }),
    ).toBeVisible();
  });

  /** Reg #5 has an annual service on its clock and nothing reserved, so the round trip is free. */
  test("deletes a unit off the register and restores it, service clock and all", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "Reg #5", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reg #5" })).toBeVisible();
    const clock = (
      (await page.getByText("last ", { exact: false }).first().textContent()) ?? ""
    ).trim();
    expect(clock.length).toBeGreaterThan(0);

    await page.getByRole("button", { name: staff("gear.unit.status.delete") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.deleted") }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Reg #5", exact: true })).toHaveCount(0);

    await page.goto("/shop/blue-mantis/gear?view=deleted");
    const deleted = page.getByRole("region", { name: "Deleted" });
    await expect(deleted.getByText("Reg #5", { exact: true })).toBeVisible();
    await deleted.getByRole("button", { name: "Restore Reg #5" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.restored") }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Reg #5", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reg #5" })).toBeVisible();
    await expect(page.getByText(clock, { exact: false })).toBeVisible();
  });

  /**
   * A deleted unit's record still reads, read-only: every writer in
   * `src/db/gear/gear.ts` refuses a deleted row.
   */
  test("a deleted unit's record still reads its history, with nothing on it that writes", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "Reg #5", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reg #5" })).toBeVisible();
    const record = page.url();
    const clock = (
      (await page.getByText("last ", { exact: false }).first().textContent()) ?? ""
    ).trim();
    expect(clock.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: staff("gear.unit.status.delete") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.deleted") }),
    ).toBeVisible();

    await page.goto("/shop/blue-mantis/gear?view=deleted");
    await page
      .getByRole("region", { name: staff("gear.unit.deleted.badge") })
      .getByRole("link", { name: "Reg #5", exact: true })
      .click();
    await expect(page).toHaveURL(record);
    await expect(page.getByRole("heading", { level: 1, name: "Reg #5" })).toBeVisible();
    // Not `exact`: Badge renders a tone mark beside "Deleted".
    await expect(
      page.locator("main header").getByText(staff("gear.unit.deleted.badge")),
    ).toBeVisible();

    await expect(page.getByText(clock, { exact: false })).toBeVisible();
    await expect(
      page
        .locator("details[open] summary")
        .filter({ hasText: staff("workOrders.detail.historyHeading") }),
    ).toBeVisible();

    for (const control of [
      "Log it",
      "Save changes",
      "Delete unit",
      "Pull for service",
      "Return to service",
    ]) {
      await expect(page.getByRole("button", { name: control })).toHaveCount(0);
    }

    await page.getByRole("button", { name: staff("gear.unit.deleted.restore") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.restored") }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Reg #5", exact: true })).toBeVisible();
  });

  test("refuses to delete a unit a diver still has, and says who is holding it", async ({
    page,
  }) => {
    // BCD #2 ships reserved against the upcoming wreck trip (src/db/seed/gear.ts).
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "BCD #2", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "BCD #2" })).toBeVisible();

    await page.getByRole("button", { name: staff("gear.unit.status.delete") }).click();
    // Filtered by text because Next's route announcer is a second, empty role="alert".
    await expect(
      page.getByRole("alert").filter({ hasText: "release or return it first" }),
    ).toBeVisible();
    await page.goto("/shop/blue-mantis/gear?kind=bcd");
    await expect(page.getByRole("link", { name: "BCD #2", exact: true })).toBeVisible();
  });

  test("pulls a unit for service and the register says so out loud", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "BCD #6", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "BCD #6" })).toBeVisible();

    // Scoped to the dialog: the trigger behind it shares the same accessible name.
    await page.getByRole("button", { name: staff("gear.unit.status.pull") }).click();
    const dialog = page.getByRole("dialog", { name: staff("gear.unit.status.pull") });
    await dialog.getByLabel(staff("gear.unit.status.pullNote")).fill("Dump valve leaks");
    await dialog.getByRole("button", { name: staff("gear.unit.status.pull") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.updated") }),
    ).toBeVisible();
    await expect(page.getByText(staff("gear.status.needs_service")).first()).toBeVisible();

    // A ledger row, not a table row: a benched unit is still on the wall.
    await page.goto("/shop/blue-mantis/gear?kind=bcd");
    const pulledRow = page.getByRole("listitem").filter({ hasText: "BCD #6" });
    await expect(pulledRow.getByText(staff("gear.status.needs_service"))).toBeVisible();
  });

  test("adds a note to a unit's record without touching the service log", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: "Reg #1", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reg #1" })).toBeVisible();

    const notes = page.locator("details").filter({
      has: page.locator("summary").filter({ hasText: staff("gear.unit.notes.addLabel") }),
    });
    await notes
      .locator("summary")
      .filter({ hasText: staff("gear.unit.notes.addLabel") })
      .click();
    await notes.getByLabel(staff("gear.unit.notes.addLabel")).fill(MOUTHPIECE_NOTE);
    await notes.getByRole("button", { name: staff("gear.unit.notes.add") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("gear.notice.serviceLogged") }),
    ).toBeVisible();
    await expect(page.getByText(MOUTHPIECE_NOTE)).toBeVisible();
  });

  test("moved: gear history import lives under Settings, gated to owners and managers", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/gear");
    await expect(page.getByRole("heading", { name: "Import gear history" })).toHaveCount(0);

    await page.goto("/shop/blue-mantis/settings/import?what=gear");
    await expect(
      page
        .getByRole("navigation", { name: staff("settings.import.tabs.label") })
        .getByRole("link", { name: staff("settings.import.tabs.gear") }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("link", { name: staff("gear.import.downloadTemplate") }),
    ).toBeVisible();
  });
});

// Owns its shop through privateShop; it cannot inherit the shared owner's storage state.
test.describe("private shop staff", () => {
  test("prints a diver their own rental ticket from the departure", async ({
    page,
    privateShop,
  }) => {
    await page.goto(`/shop/${privateShop.slug}/settings/rentals`);
    await page.getByRole("textbox", { name: /^Rental terms/ }).fill("");
    await page.getByRole("button", { name: staff("settings.main.rentals.submit") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: staff("settings.main.notice.rentalsSaved") }),
    ).toBeVisible();

    const tripId = await seededTripId(page, privateShop.slug, "Wreck Trip — Spiegel Grove");
    await page.goto(`/shop/${privateShop.slug}/trips/${tripId}/prep`);
    const assignments = page.locator('section[aria-labelledby="assignments-heading"]');
    // The door only exists on a row with units: a slip listing nothing is a wrong slip.
    const withUnits = assignments
      .locator("li")
      .filter({ hasText: staff("gear.prep.ticketDoor") })
      .first();
    const diverName = ((await withUnits.locator("p").first().textContent()) ?? "").trim();
    const firstTag = (
      (await withUnits.locator("span.font-mono").first().textContent()) ?? ""
    ).trim();
    expect(firstTag.length).toBeGreaterThan(0);

    await withUnits.getByRole("link", { name: staff("gear.prep.ticketDoor") }).click();
    await expect(page.getByRole("heading", { name: diverName, level: 1 })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staff("gear.ticket.unitsHeading") }),
    ).toBeVisible();
    await expect(page.getByText(firstTag, { exact: true })).toBeVisible();
    // A receipt, never a waiver or a bill (ADR 20260815-minimal-gear-register).
    // Scoped to the slip: the staff shell carries its own forms.
    const slip = page.locator("#rental-ticket");
    await expect(slip.getByText(staff("gear.ticket.receivedBy"), { exact: true })).toBeVisible();
    await expect(slip.getByText(staff("gear.ticket.printedName"), { exact: true })).toBeVisible();
    await expect(slip.getByText(staff("gear.ticket.date"), { exact: true })).toBeVisible();
    await expect(slip.getByRole("heading", { name: "Rental terms" })).toHaveCount(0);
    await expect(slip.getByText("$")).toHaveCount(0);
    await expect(slip.getByText(/i agree|waive|liabilit|total|deposit/i)).toHaveCount(0);
    await expect(slip.locator("form")).toHaveCount(0);
  });
});
