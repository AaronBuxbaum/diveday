import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow } from "./helpers";
import { openTripFromBoard, openTripPhase, reportTripIncident } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

const FOLLOW_UP_NOTE = "Diver called at 18:00: discharged, feeling fine.";

signedInAsOwner();

/**
 * An incident report on a departure (ADR 20261012-incident-reports), end to
 * end: started from On the water, written as a draft, a diver named by
 * their seat, filed once, a dated note added after, and the report found
 * again on the Safety tab beside Reports. Safety-critical record, so the
 * whole path runs in a browser.
 */
// story: ROLL-10
test("a report is written, filed, amended and found on the Safety tab", async ({ page }) => {
  // Board → trip → report, five writes, then Reports: several full round trips.
  test.setTimeout(60_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripPhase(page, "water");

  await reportTripIncident(page);
  await expect(page.getByRole("heading", { level: 1, name: "Incident report" })).toBeVisible();

  // A blank draft cannot be filed, and says what it still needs.
  const filing = page.getByRole("region", { name: staff("incidents.file.title") });
  await expect(filing.getByText(staff("incidents.file.gap.oxygen"))).toBeVisible();
  await expect(filing.getByText(staff("incidents.file.gap.severity"))).toBeVisible();
  await expect(filing.getByRole("button", { name: staff("incidents.file.submit") })).toBeDisabled();

  // The account, in the shop's own zone.
  await page.getByLabel("Date (optional)", { exact: true }).fill(daysFromNow(0));
  await page.getByLabel("Time (optional)", { exact: true }).fill("09:10");
  await page.getByLabel(staff("incidents.form.locationText")).fill("Boat deck, at the ladder");
  await page
    .getByLabel("What happened")
    .fill("Diver surfaced from 18 m short of breath after a fast ascent. Brought aboard.");
  // What sort of thing it was, and how bad (ADR 20261014-incident-kind-severity).
  await page
    .getByLabel(staff("incidents.form.kind"))
    .selectOption({ label: staff("incidents.kind.injury") });
  await page
    .getByLabel(staff("incidents.form.severity"))
    .selectOption({ label: staff("incidents.severity.moderate") });
  const care = page.getByRole("region", { name: staff("incidents.form.care") });
  await care
    .getByRole("group", { name: staff("incidents.form.firstAid") })
    .getByLabel(staff("incidents.form.yes"))
    .check();
  await care
    .getByRole("group", { name: staff("incidents.form.oxygen") })
    .getByLabel(staff("incidents.form.yes"))
    .check();
  await care.getByLabel(staff("incidents.form.oxygenMinutes")).fill("20");
  await care
    .getByRole("group", { name: staff("incidents.form.emergencyServices") })
    .getByLabel(staff("incidents.form.no"))
    .check();
  // Oxygen was given, so where the diver went is part of the account.
  await page
    .getByLabel(staff("incidents.form.handoverKind"))
    .selectOption({ label: staff("incidents.handoverKind.none") });
  await page.getByRole("button", { name: staff("incidents.form.save") }).click();
  await expect(page.getByText(staff("incidents.notices.saved"))).toBeVisible();

  // Unfiled, it is one line on the owner's Today, and the line opens it.
  const reportPath = new URL(page.url()).pathname;
  await page.goto("/shop/blue-mantis");
  await expect(page.getByText(/1 incident report not filed, started today by /)).toBeVisible();
  await page.getByRole("link", { name: staff("today.actionLabel.openIncidentReport") }).click();
  await page.waitForURL((url) => url.pathname === reportPath);

  // A diver, named by their seat on this departure.
  const people = page.getByRole("region", { name: staff("incidents.people.title") });
  const who = people.getByLabel(staff("incidents.people.who"));
  const firstSeat = await who.locator("optgroup").first().locator("option").first().textContent();
  if (!firstSeat) throw new Error("expected a seat on the reef trip");
  await who.selectOption({ label: firstSeat });
  await people.getByRole("button", { name: staff("incidents.people.add") }).click();
  await expect(page.getByText(staff("incidents.notices.personAdded"))).toBeVisible();
  await expect(people.getByText(firstSeat, { exact: true })).toBeVisible();

  // Filed: it reads as a record from here, with its answers in words.
  await page.getByRole("button", { name: staff("incidents.file.submit") }).click();
  await expect(page.getByText(staff("incidents.notices.filed"))).toBeVisible();
  await expect(page.getByText("Yes, for 20 minutes")).toBeVisible();
  await expect(page.getByText(staff("incidents.handoverKind.none"))).toBeVisible();
  await expect(page.getByText(staff("incidents.kind.injury"), { exact: true })).toBeVisible();
  await expect(page.getByText(staff("incidents.severity.moderate"), { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: staff("incidents.form.save") })).toHaveCount(0);

  // Anything learned later is a dated note, never an edit.
  const addenda = page.getByRole("region", { name: staff("incidents.addenda.title") });
  await addenda.getByLabel(staff("incidents.addenda.label")).fill(FOLLOW_UP_NOTE);
  await addenda.getByRole("button", { name: staff("incidents.addenda.submit") }).click();
  await expect(page.getByText(staff("incidents.notices.addendumAdded"))).toBeVisible();
  await expect(addenda.getByText(FOLLOW_UP_NOTE)).toBeVisible();

  // The month's Safety tab lists it, beside the money.
  await page.goto("/shop/blue-mantis/reports");
  await page.getByRole("link", { name: "Safety" }).click();
  await page.waitForURL(/\/shop\/blue-mantis\/safety/);
  const listed = page
    .getByRole("region", { name: "Incident reports" })
    .getByRole("link", { name: /Two-Tank Reef/ });
  await expect(listed).toBeVisible();
  await expect(listed).toContainText(staff("incidents.kind.injury"));
  await expect(listed).toContainText(staff("incidents.severity.moderate"));
  await listed.click();
  await expect(page.getByText(FOLLOW_UP_NOTE)).toBeVisible();

  // A draft started by mistake is deleted by the owner (ADR
  // 20261015-incident-draft-discard-and-hold): it leaves the departure's list,
  // and the log still says it existed, and who deleted it.
  const tripPath = reportPath.replace(/\/incidents\/[0-9a-f-]+$/, "");
  await page.goto(`${tripPath}?phase=wrapped`);
  // Wrapped up lists the filed report in one row; a new one starts from More.
  const incidents = page.locator("#incidents");
  await reportTripIncident(page);
  await page.getByRole("button", { name: staff("incidents.discard.trigger") }).click();
  await page.getByRole("button", { name: staff("incidents.discard.confirm") }).click();
  await page.waitForURL((url) => url.pathname === tripPath);
  await expect(page).toHaveURL(/[?&]phase=wrapped/);
  await expect(incidents).toBeVisible();
  await expect(incidents.getByRole("link", { name: /^Draft/ })).toHaveCount(0);
  await page.goto(`${tripPath}/log`);
  await expect(page.getByText(/^Draft started by .+, deleted unfiled by .+ on /)).toBeVisible();
});
