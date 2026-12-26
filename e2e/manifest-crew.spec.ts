import type { Page } from "@playwright/test";
import {
  DEMO_MEDICAL_ALERT,
  DEMO_MEDICAL_ALERT_DIVER,
  DEMO_MEDICAL_ALERT_TRIP,
} from "../src/db/seed/medical-alert";
import { DEMO_TODAY_TRIP_TITLE } from "../src/db/seed/trips";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import {
  manifestRow,
  openBoatCheck,
  openDeckDetails,
  openDiveLog,
  openManifestPerson,
  openOnThisPhone,
  personPanel,
} from "./deck-helpers";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import {
  openedGuestName,
  openFirstRosterRowWith,
  openTripAbout,
  openTripFromBoard,
  openTripTab,
  tripIdFromUrl,
} from "./trip-page-helpers";
import { expectSignedOnThread, waiverRequestLinkAfterSend } from "./waiver-helpers";

const diverCopy = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

const staff = staffTranslator("en-US");

signedInAsOwner();

test("the manifest offers a per-device push opt-in without asking for permission first", async ({
  page,
  context,
}) => {
  // The third refresh trigger's only door (ADR 20260804-manifest-web-push).
  // What is asserted here is deliberately narrow: that the control renders, is
  // honest about what it promises, and does *not* request notification
  // permission on load. The subscribe round trip itself needs a real push
  // service, which the fleet has no route to — `DIVEDAY_DISABLE_EXTERNAL_HTTP`
  // blocks it — so it is covered by unit tests over `recordPushDevice` and
  // `pushManifestChanged` instead.

  // Deny rather than grant: a page that requests permission unprompted would
  // still "work" against a granted context and hide the regression. With
  // notifications denied, any permission request on load is a silent failure —
  // and the control must still render its opt-in rather than an error.
  await context.clearPermissions();

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  // Behind the "On this phone" line since slice 5a: every per-device
  // preference is one tap away rather than standing at the foot of the boat
  // screen (ADR 20260827-the-departure-is-two-working-surfaces, decision 2).
  await openOnThisPhone(page);
  const optIn = page.getByRole("heading", {
    name: staffCopy("trips.offlineManifestManager.pushHeading"),
  });
  await expect(optIn).toBeVisible();

  // The promise the copy makes is the one the feature can keep. "A ping can be
  // missed" is load-bearing: a captain who reads silence as
  // "nothing changed" is the failure mode this wording exists to prevent, and
  // an earlier draft ("so this phone carries the latest") invited exactly that.
  await expect(page.getByText(/A ping can be missed/)).toBeVisible();

  // Present, and off until someone taps it.
  await expect(
    page.getByRole("button", { name: staffCopy("trips.offlineManifestManager.pushEnable") }),
  ).toBeVisible();
  await expect(page.getByText(staffCopy("trips.offlineManifestManager.pushOn"))).toHaveCount(0);

  // Nothing asked for permission merely by rendering the page: the prompt is
  // behind the button, because a denial on load cannot be retried from here.
  expect(await page.evaluate(() => Notification.permission)).not.toBe("granted");
});

test.describe("checklist configuration in a private shop", () => {
  // The privateShop fixture signs in as its minted owner. An inherited
  // canonical owner session would redirect /sign-in before that can happen.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("an owner adds and removes a line on the shop's own pre-departure checklist", async ({
    page,
    privateShop,
  }) => {
    await page.goto(`/shop/${privateShop.slug}/safety-checklist`);
    // The seeded demo shop's own list (src/db/seed/pre-departure-checklist.ts).
    await expect(page.getByText("VHF radio checked")).toBeVisible();
    await expect(page.getByLabel(staffCopy("settings.safetyChecklist.addLabel"))).not.toBeVisible();
    await page.locator("#checklist-new summary").click();
    await page.getByLabel(staffCopy("settings.safetyChecklist.addLabel")).fill("Test kit checked");
    await page
      .getByRole("button", { name: staffCopy("settings.safetyChecklist.addSubmit") })
      .click();
    await expect(page.getByText(staffCopy("settings.safetyChecklist.notice.added"))).toBeVisible();
    const newRow = page.getByRole("listitem").filter({ hasText: "Test kit checked" });
    await expect(newRow).toBeVisible();
    const ordered = page.getByRole("main").locator("ol").getByRole("listitem");
    await expect(
      ordered.first().getByRole("button", { name: staffCopy("settings.safetyChecklist.moveUp") }),
    ).toBeDisabled();
    await expect(
      newRow.getByRole("button", { name: staffCopy("settings.safetyChecklist.moveDown") }),
    ).toBeDisabled();
    const count = await ordered.count();
    await newRow
      .getByRole("button", { name: staffCopy("settings.safetyChecklist.moveUp") })
      .click();
    await expect(ordered.nth(count - 2)).toContainText("Test kit checked");
    await expect(
      newRow.getByRole("button", { name: staffCopy("settings.safetyChecklist.moveDown") }),
    ).toBeEnabled();

    await newRow
      .getByRole("button", { name: staffCopy("settings.safetyChecklist.delete") })
      .click();
    await expect(
      page.getByText(staffCopy("settings.safetyChecklist.notice.deleted")),
    ).toBeVisible();
    await expect(page.getByText("Test kit checked")).not.toBeVisible();
  });
});

test("a crew member checks a pre-departure item on the live manifest, and two re-taps undo it", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  await openBoatCheck(page);
  const item = page.getByRole("button", { name: "VHF radio checked" });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.getByText(/Checked by .* · /)).toBeVisible();

  // The same control is the undo (ADR 20260824-pre-departure-safety-check),
  // but clearing a safety item takes a second tap (#2481): the first only asks.
  await item.click();
  await expect(item).toContainText(staffCopy("trips.preDepartureCheck.confirmClear"));
  await expect(item).toHaveAttribute("aria-pressed", "true");
  await item.click();
  await expect(page.getByText(/Checked by .* · /)).not.toBeVisible();
});

/**
 * Issue #1018. Every refusal in `saveExecutedDiveAction` was a bare `return`,
 * so a divemaster who typed the exit time before the entry time (a
 * transposition — 14:35 in, 14:05 out, one-handed at the rail) saved nothing,
 * was told nothing, and got a form back holding the last saved row. The most
 * likely reading of that is that it saved, and what is written here is what an
 * incident export later seals into a document a physician reads.
 */
/**
 * **The shift catch-up strip** (issues #1202 and #1187, delight report D42 with
 * D27 folded in; ADR 20260904-reef-all-the-way-down slice 16d).
 *
 * The seed leaves the owner a read mark on today's reef boat stamped at 06:10
 * and the desk's own acts after it, so this is the state a staffer walking back
 * to a departure actually opens. What it proves is the rule's two silences —
 * nothing on a boat this reader has never opened, nothing once they have said
 * *Got it* — because a strip that reappears is a strip a crew learns to ignore.
 *
 * The third state, "an act that lands *after* Got it comes back", is pinned in
 * `src/db/trips/trip-read-marks.test.ts`: producing one from the browser needs a second
 * actor, and this spec signs in as one person.
 */
test("the catch-up strip says what the desk did, and stops once the crew has read it", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  const strip = page.getByRole("region", { name: /Since you looked at/ });
  await expect(strip).toBeVisible();
  // Grouped by kind rather than replayed in order: two arrivals are one
  // sentence, and the meeting point is its own.
  await expect(strip).toContainText("have checked in.");
  await expect(strip).toContainText(staffCopy("manifest.catchUp.meetingPoint"));

  await strip.getByRole("button", { name: staffCopy("manifest.catchUp.dismiss") }).click();
  await expect(strip).toHaveCount(0);

  // And it stays gone across a fresh render: the mark moved, so there is
  // nothing left to be "since".
  await page.reload();
  await page
    .locator("#deck-flow h1")
    .getByRole("button", { name: staff("manifest.deck.home"), exact: true })
    .waitFor();
  await expect(page.getByRole("region", { name: /Since you looked at/ })).toHaveCount(0);
});

test("a departure this staffer has never opened shows no catch-up at all", async ({ page }) => {
  // A first visit is reading, not catching up. With no read mark there is
  // nothing for a strip to be "since", and replaying the morning to somebody
  // seeing the boat for the first time is the surveillance feed #1202 refuses.
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Wreck Trip — Spiegel Grove");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await page
    .locator("#deck-flow h1")
    .getByRole("button", { name: staff("manifest.deck.home"), exact: true })
    .waitFor();
  await expect(page.getByRole("region", { name: /Since you looked at/ })).toHaveCount(0);
});

test("the crew records why the plan changed, and the plan itself does not move", async ({
  page,
}) => {
  // Board, trip, Manifest tab, the dive log, a refused save, a good save and a
  // fresh load of the manifest: seven server round trips. CI shards have
  // measured it at 12.2s to 16.1s of the default 15s, never stuck, so this
  // is a long journey that needs its own budget (see the flows below).
  test.setTimeout(30_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  // At the dock the plan is read-only (issue #1184, D24). A change is said in
  // the dive log, at the checkpoint after the dive: the switch is the way
  // there, with no sentence under the plan pointing at it (UX audit
  // 2026-10-07, item 3).
  const planned = page.getByRole("heading", { name: staffCopy("manifest.planChange.heading") });
  await expect(planned).toBeVisible();
  await expect(page.getByText(/Changed the plan|Say why in the dive log/)).toHaveCount(0);
  // The dive log is written on the Trip page, On the water, beside the dive
  // (ADR 20261117-trip-page-clock): one form, one place.
  const tripId = tripIdFromUrl(page);
  const log = await openDiveLog(page, tripId);

  // A note with no reason above it is refused rather than dropped, and what
  // the divemaster typed survives the refusal (issue #1018's rule).
  await log.getByLabel(staffCopy("manifest.executedDive.actualSite")).fill("French Reef");
  await log.getByLabel(staffCopy("manifest.planChange.noteLabel")).fill("The mooring was taken.");
  await log.getByRole("button", { name: staffCopy("manifest.executedDive.save") }).click();
  await expect(log.getByText(/Choose why the plan changed/).first()).toBeVisible();
  await expect(log.getByLabel(staffCopy("manifest.planChange.noteLabel"))).toHaveValue(
    "The mooring was taken.",
  );

  await log.getByLabel(staffCopy("manifest.planChange.reasonLabel")).selectOption("current");
  await log.getByRole("button", { name: staffCopy("manifest.executedDive.save") }).click();
  await expect(log.getByText(staffCopy("manifest.executedDive.saved"))).toBeVisible();

  // The published plan is untouched: what happened lives in a different table.
  await page.goto(`/shop/blue-mantis/trips/${tripId}/manifest?checkpoint=departure`);
  await openDeckDetails(page);
  await expect(page.getByText("Dive 1 · Molasses Reef")).toBeVisible();
});

test("a transposed dive log entry is refused out loud and keeps what was typed", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  // The dive log is collapsed to a summary line (#1055), on the Trip page On
  // the water (ADR 20261117-trip-page-clock).
  const summary = page
    .locator("summary")
    .filter({ hasText: diverCopy("fallback.siteBriefing.diveNumber") });
  const log = await openDiveLog(page, tripIdFromUrl(page));
  await expect(summary).toContainText("not recorded yet");
  await log.getByLabel(staffCopy("manifest.executedDive.enteredAt")).fill("14:35");
  await log.getByLabel(staffCopy("manifest.executedDive.exitedAt")).fill("14:05");
  await log.getByLabel(/Maximum depth/).fill("27");
  await log.getByRole("button", { name: staffCopy("manifest.executedDive.save") }).click();

  await expect(log.getByText(/exit time must be after the entry time/).first()).toBeVisible();
  // The whole point: nothing the divemaster entered is lost to the refusal.
  await expect(log.getByLabel(staffCopy("manifest.executedDive.enteredAt"))).toHaveValue("14:35");
  await expect(log.getByLabel(staffCopy("manifest.executedDive.exitedAt"))).toHaveValue("14:05");
  await expect(log.getByLabel(/Maximum depth/)).toHaveValue("27");

  // Correcting the one wrong field is all it takes.
  await log.getByLabel(staffCopy("manifest.executedDive.exitedAt")).fill("15:05");
  await log.getByRole("button", { name: staffCopy("manifest.executedDive.save") }).click();
  await expect(log.getByText(staffCopy("manifest.executedDive.saved"))).toBeVisible();
  // And the summary now states the record rather than its absence, which is
  // what the collapsed row is for.
  await expect(summary).not.toContainText("not recorded yet");
  await expect(summary).toContainText("27");
});

/**
 * Issue #2960: every staffer sees the chip; the departure's crew opens the
 * words, and the read is on the diver's trail. The seeded alert is on
 * tomorrow's crewed departure (`src/db/seed/medical-alert.ts`).
 */
// story: ROLL-08
test("a departure's crew opens a diver's medical alert, and the read is on their trail", async ({
  page,
  browser,
  workerBaseURL,
  staffStorageState,
}) => {
  // Three staffers, each opening the manifest and a person sheet.
  test.slow();
  const staff = staffTranslator("en-US");
  const openAlertSheet = async (viewer: Page) => {
    await viewer.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(viewer, DEMO_MEDICAL_ALERT_TRIP);
    await openTripTab(viewer, "Manifest");
    const row = await manifestRow(viewer, DEMO_MEDICAL_ALERT_DIVER);
    await expect(row.getByText(staff("manifest.medicalAlertChip"), { exact: true })).toBeVisible();
    await openManifestPerson(row);
    const sheet = personPanel(viewer);
    await expect(
      sheet.getByRole("heading", { name: staff("manifest.medicalAlertHeading") }),
    ).toBeVisible();
    return sheet;
  };

  // An instructor who is not on this departure's crew: the fact, and who can read it.
  const instructorContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: await staffStorageState("instructor"),
  });
  try {
    const instructor = makeActivitySafe(await instructorContext.newPage());
    const sheet = await openAlertSheet(instructor);
    await expect(sheet.getByText(staff("manifest.medicalAlertReaders"))).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: staff("manifest.medicalAlertShow"), exact: true }),
    ).toHaveCount(0);
    // The day before, the emergency offer is already there and the server
    // says it opens on the day of the trip (domain review 2, S1).
    await sheet.getByRole("button", { name: staff("manifest.medicalAlertEmergencyOffer") }).click();
    await sheet
      .getByRole("button", { name: staff("manifest.medicalAlertEmergencyConfirm") })
      .click();
    await expect(sheet.getByText(staff("manifest.medicalAlertEmergencyNotYet"))).toBeVisible();
    await expect(sheet.getByText(DEMO_MEDICAL_ALERT)).toHaveCount(0);
  } finally {
    await instructorContext.close();
  }

  // A divemaster on the crew: the words, behind a tap that says it is noted.
  const crewContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: await staffStorageState("divemaster"),
  });
  try {
    const crew = makeActivitySafe(await crewContext.newPage());
    const sheet = await openAlertSheet(crew);
    await expect(sheet.getByText(DEMO_MEDICAL_ALERT)).toHaveCount(0);
    await expect(sheet.getByText(staff("manifest.medicalAlertShowHint"))).toBeVisible();
    await sheet.getByRole("button", { name: staff("manifest.medicalAlertShow") }).click();
    await expect(sheet.getByText(DEMO_MEDICAL_ALERT)).toBeVisible();
    await expect(sheet.getByText(staff("manifest.medicalAlertNotReviewed"))).toBeVisible();
  } finally {
    await crewContext.close();
  }

  // The owner finds the read on the diver's trail.
  await page.goto(`/shop/blue-mantis/divers?q=${encodeURIComponent(DEMO_MEDICAL_ALERT_DIVER)}`);
  await page.getByRole("link", { name: DEMO_MEDICAL_ALERT_DIVER, exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: DEMO_MEDICAL_ALERT_DIVER }),
  ).toBeVisible();
  const trail = await openDiverFileGroup(page, staff("divers.activity.heading"));
  await expect(trail.getByText(`read ${DEMO_MEDICAL_ALERT_DIVER}’s medical alert`)).toBeVisible();
});

/** The owner finds `line` on `diverName`'s trail. */
async function onDiverTrail(page: Page, diverName: string, line: string) {
  await page.goto(`/shop/blue-mantis/divers?q=${encodeURIComponent(diverName)}`);
  await page.getByRole("link", { name: diverName, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: diverName })).toBeVisible();
  const trail = await openDiverFileGroup(page, staff("divers.activity.heading"));
  await expect(trail.getByText(line).first()).toBeVisible();
}

// story: ROLL-08
test("the owner's phone saves the medical alert words by itself, reads them with no signal, and the save is on the diver's trail", async ({
  page,
  context,
}) => {
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, DEMO_MEDICAL_ALERT_TRIP);
  await openTripTab(page, "Manifest");
  await openOnThisPhone(page);
  await expect(page.getByText(staff("manifest.medicalAlertsOnThisPhone"))).toBeVisible();

  const tripId = page.url().match(/trips\/([^/?#]+)/)?.[1];
  await context.route("**/api/offline-manifests/**", (route) => route.abort());
  await page.goto(`/offline-manifest?trip=${tripId}`);
  const row = await manifestRow(page, DEMO_MEDICAL_ALERT_DIVER);
  await openManifestPerson(row);
  await expect(personPanel(page).getByText(DEMO_MEDICAL_ALERT)).toBeVisible();
  await context.unroute("**/api/offline-manifests/**");

  await onDiverTrail(
    page,
    DEMO_MEDICAL_ALERT_DIVER,
    `saved ${DEMO_MEDICAL_ALERT_DIVER}’s medical alert for offline`,
  );
});

/** For a crew whose phone is dead at sea: the words print under each row. */
// story: ROLL-08
test("an owner prints the packet with the medical alerts, and the print is on the diver's trail", async ({
  page,
}) => {
  // Two packet renders and a diver record.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, DEMO_MEDICAL_ALERT_TRIP);
  await openTripAbout(page);
  const tripPath = new URL(page.url()).pathname;

  const choice = page.getByRole("button", { name: staff("trips.about.printPacket") });
  await expect(choice).toHaveCount(1);
  const popupPromise = page.waitForEvent("popup");
  await choice.click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  await expect(popup).toHaveURL(new RegExp(`${tripPath}\\?print=1$`));
  await popup.emulateMedia({ media: "print" });
  await expect(popup.getByText(DEMO_MEDICAL_ALERT)).toBeVisible();
  await expect(
    popup.getByRole("heading", { level: 1, name: staff("manifest.medicalAlertsPrintedTitle") }),
  ).toBeVisible();
  await expect(popup.getByText(staff("manifest.medicalAlertsPrintedKeep"))).toBeVisible();
  await expect(popup.getByText(staff("manifest.medicalAlertNotReviewed"))).toBeVisible();
  // The words are for the sheet, never the tab left open after the dialog
  // closes (layer 4 security review, note 1).
  await popup.emulateMedia({ media: "screen" });
  await expect(popup.getByText(DEMO_MEDICAL_ALERT)).toBeHidden();
  await popup.close();

  await onDiverTrail(
    page,
    DEMO_MEDICAL_ALERT_DIVER,
    `printed ${DEMO_MEDICAL_ALERT_DIVER}’s medical alert`,
  );
});

/**
 * Issue #2990, part 2: on the day of the departure, an instructor the crew
 * rule refuses opens a diver's alert in an emergency, behind a confirm step,
 * and the owner finds the read on the diver's trail.
 */
// story: ROLL-08
test("an instructor off the crew opens a medical alert in an emergency today, and the read is on the diver's trail", async ({
  page,
  browser,
  workerBaseURL,
  staffStorageState,
}) => {
  // A held send, a signing, and two staffers' manifests.
  test.slow();
  const diver = diverTranslator("en-US");
  const ALERT = "Asthma. Inhaler in the dry box.";

  // A diver on today's departure writes an alert and signs.
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, DEMO_TODAY_TRIP_TITLE);
  await openTripTab(page, "Trip");
  const row = await openFirstRosterRowWith(page, "Send waiver");
  const diverName = await openedGuestName(page);
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();
  // The diver signs on the thread link the request carried (issue #2743); the
  // helper waits out the held send before it reads the link.
  const waiverHref = await waiverRequestLinkAfterSend(page, row);
  await page.goto(waiverHref);
  const medicalNo = page.locator("#medical-questionnaire").getByRole("radio", { name: "No" });
  await medicalNo.first().waitFor();
  const count = await medicalNo.count();
  for (let i = 0; i < count; i++) await medicalNo.nth(i).check();
  await page.getByLabel(diver("waiver.medicalAlertLabel")).fill(ALERT);
  await page.getByLabel(diverCopy("waiver.typeFullName")).fill(diverName);
  await page.getByLabel(diverCopy("waiver.agreementCheckbox")).check();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);

  const instructorContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: await staffStorageState("instructor"),
  });
  try {
    const instructor = makeActivitySafe(await instructorContext.newPage());
    await instructor.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(instructor, DEMO_TODAY_TRIP_TITLE);
    await openTripTab(instructor, "Manifest");
    const entry = await manifestRow(instructor, diverName);
    await expect(
      entry.getByText(staff("manifest.medicalAlertChip"), { exact: true }),
    ).toBeVisible();
    await openManifestPerson(entry);
    const sheet = personPanel(instructor);
    // Refused by the crew rule: who can read it, and the emergency door.
    await expect(sheet.getByText(staff("manifest.medicalAlertReaders"))).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: staff("manifest.medicalAlertShow"), exact: true }),
    ).toHaveCount(0);
    await sheet.getByRole("button", { name: staff("manifest.medicalAlertEmergencyOffer") }).click();
    await expect(sheet.getByText(staff("manifest.medicalAlertEmergencyConfirmBody"))).toBeVisible();
    await expect(sheet.getByText(ALERT)).toHaveCount(0);
    await sheet
      .getByRole("button", { name: staff("manifest.medicalAlertEmergencyConfirm") })
      .click();
    await expect(sheet.getByText(ALERT)).toBeVisible();
    await expect(sheet.getByText(staff("manifest.medicalAlertNotReviewed"))).toBeVisible();
  } finally {
    await instructorContext.close();
  }

  await onDiverTrail(page, diverName, `opened ${diverName}’s medical alert in an emergency`);
});
