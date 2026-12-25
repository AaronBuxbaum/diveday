import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { manifestRow, openManifestPerson, personPanel } from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { guestProfileHref, openRosterDetails, rosterRow } from "./roster-helpers";
import {
  openedGuestName,
  openFirstRosterRowWith,
  openTripFromBoard,
  openTripTab,
} from "./trip-page-helpers";
import { expectSignedOnThread, waiverRequestLinkAfterSend } from "./waiver-helpers";

const diverCopy = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

const medicalReviewCopy = staffTranslator("en-US")("shared.readiness.blockers.medicalReview");
const medicalClearanceEvidenceRequiredCopy = staffTranslator("en-US")(
  "divers.notices.medicalClearanceEvidenceRequired",
);
const medicalNotClearedCopy = staffTranslator("en-US")(
  "shared.readiness.blockers.medicalNotCleared",
);

/** The seeded charter every waiver flow in this file starts from. */
const TRIP = "Two-Tank Reef — Molasses & French";

signedInAsOwner();

/**
 * **The one door out of a medical hold** (issue #1252).
 *
 * The demo's Morgan Vale is parked in `medical_review`, which is a hard
 * readiness block. Until this landed, every dock surface pointed a staffer at a
 * page where the hold could be read and not resolved, and the only thing that
 * lifted it was a paper attestation asserting the opposite of what had
 * happened. This walks the whole path: the roster's own way out, the form's
 * refusals, and the block actually lifting.
 */
// story: WAIV-11
test("a physician's clearance ends a medical hold, and the roster leads to it", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Afternoon Two-Tank — French Reef");
  await openTripTab(page, "Trip");
  // Kept for the way back: the board crawl is this test's most expensive step,
  // and walking it twice put the test on its 15-second budget (issue #2366).
  const roster = page.url();

  const diver = await rosterRow(page, "Morgan Vale");
  await openRosterDetails(diver);
  await expect(diver.getByText(medicalReviewCopy)).toBeVisible();

  // The link this panel did not have. It is the assertion, not navigation
  // convenience: the dock is where the letter is handed over.
  await diver
    .getByRole("link", { name: staffCopy("trips.roster.recordPhysicianClearance") })
    .click();
  await expect(page.getByRole("heading", { name: "Morgan Vale", level: 1 })).toBeVisible();

  await page
    .getByRole("button", { name: staffCopy("shared.medicalClearance.recordClearance") })
    .click();
  const confirm = page.getByRole("button", { name: staffCopy("shared.medicalClearance.confirm") });
  await expect(confirm).toBeVisible();
  // The outcome has no default (issue #1283), so every submit below has to say
  // which answer it is recording — including the ones that get refused.
  const clearedRadio = page.getByRole("radio", {
    name: staffCopy("shared.medicalClearance.outcomeCleared"),
  });
  await expect(clearedRadio).not.toBeChecked();

  // **The shop's own today, not the wall clock's.** The date box carries
  // `max={today}` and the fleet's clock is frozen at Tue 21 July 2026, so a
  // later date is refused by the browser's own constraint validation and the
  // form never submits at all — which reads exactly like a missing refusal.
  const EVALUATED_ON = "2026-07-21";

  // Neither the physician's name nor their evaluation: the record would say
  // only that a staff member pressed a button, and the domain refuses it.
  await clearedRadio.check();
  await page.getByLabel(staffCopy("shared.medicalClearance.evaluatedOnLabel")).fill(EVALUATED_ON);
  await confirm.click();
  await expect(page.getByText(medicalClearanceEvidenceRequiredCopy)).toBeVisible();

  // A letter written before the answers it would clear cannot stand for them.
  await page
    .getByRole("radio", { name: staffCopy("shared.medicalClearance.outcomeCleared") })
    .check();
  await page.getByLabel(staffCopy("shared.medicalClearance.evaluatedOnLabel")).fill("2020-01-01");
  await page.getByLabel("Physician (optional)", { exact: true }).fill("Dr. Imani Reyes");
  await page.getByRole("button", { name: staffCopy("shared.medicalClearance.confirm") }).click();
  await expect(
    page.getByText(staffTranslator("en-US")("divers.notices.medicalClearanceDateTooEarly")),
  ).toBeVisible();

  await page
    .getByRole("radio", { name: staffCopy("shared.medicalClearance.outcomeCleared") })
    .check();
  await page.getByLabel(staffCopy("shared.medicalClearance.evaluatedOnLabel")).fill(EVALUATED_ON);
  await page.getByLabel("Physician (optional)", { exact: true }).fill("Dr. Imani Reyes");
  await page.getByRole("button", { name: staffCopy("shared.medicalClearance.confirm") }).click();
  // The clearance was the last thing waiting on this diver, so the record's own
  // masthead moment fires rather than the waiver group's notice (`successUrl`
  // routes a now-clear record to `diver-clear`). Either way the fact to assert
  // is the standing itself: held becomes signed.
  await expect(page.getByRole("status")).toContainText("Nothing is waiting on Morgan Vale");
  const waiverGroup = page.getByRole("region", { name: "Waiver" });
  await expect(waiverGroup).toContainText(/Signed · Good until/);
  await expect(waiverGroup.getByText("Medical review", { exact: true })).toHaveCount(0);

  // And the block is gone where it actually mattered — on the boat's roster.
  await page.goto(roster);
  const cleared = await rosterRow(page, "Morgan Vale");
  await openRosterDetails(cleared);
  await expect(cleared.getByText("Medical review", { exact: true })).toHaveCount(0);
});

/**
 * **The answer that was no** (issue #1283).
 *
 * The RSTC form has two outcomes and DiveDay modelled one, so a diver whose
 * physician refused to clear them sat in `medical_review` reading exactly like
 * one nobody had heard from: the shop kept chasing, Today kept the row as
 * outstanding work, and the crew never learned the answer had arrived. This
 * walks the whole of the other half — the outcome having no default, the
 * refusal recording, the block explicitly *not* lifting, and the record
 * refusing a later clearance on top of it.
 */
// story: WAIV-11
test("a refused physician evaluation stops the chase without lifting the hold", async ({
  page,
}) => {
  /*
   * **Measured, not guessed.** Two navigations, a dialog, and three server
   * actions — a refusal, then the evidenced answer, then the hold's own read.
   * On an idle machine against a warm build this runs in **6.3s, 9.0s and
   * 8.6s** across three repeats, against the 15s default: at worst six
   * seconds of headroom, which a runner sharing itself between two workers
   * and a Next server spends without anything going wrong.
   *
   * It went red on CI (shard 2/4, 2026-09-19) as a *test-budget* timeout, with
   * the assertion below still waiting rather than having failed. That is the
   * aggregate cost `e2e/add-diver.spec.ts` already names for its own longest
   * flow — "every individual step resolving successfully, just past the
   * default 15s budget in total — not a hang this override would mask" — and
   * this is the same judgement, on the same evidence, with the numbers above
   * as its warrant.
   */
  test.slow();
  await page.goto("/shop/blue-mantis/divers?q=Morgan");
  await page.getByRole("link", { name: "Morgan Vale" }).click();
  await expect(page.getByRole("heading", { name: "Morgan Vale", level: 1 })).toBeVisible();

  await page
    .getByRole("button", { name: staffCopy("shared.medicalClearance.recordClearance") })
    .click();
  const confirm = page.getByRole("button", { name: staffCopy("shared.medicalClearance.confirm") });
  await expect(confirm).toBeVisible();

  // A refusal is evidenced exactly as a clearance is — it is the record of why
  // somebody stayed ashore, so it may not be the cheaper one to write.
  await page
    .getByRole("radio", { name: staffCopy("shared.medicalClearance.outcomeNotCleared") })
    .check();
  await page.getByLabel(staffCopy("shared.medicalClearance.evaluatedOnLabel")).fill("2026-07-21");
  await confirm.click();
  await expect(page.getByText(medicalClearanceEvidenceRequiredCopy)).toBeVisible();

  await page
    .getByRole("radio", { name: staffCopy("shared.medicalClearance.outcomeNotCleared") })
    .check();
  await page.getByLabel(staffCopy("shared.medicalClearance.evaluatedOnLabel")).fill("2026-07-21");
  await page.getByLabel("Physician (optional)", { exact: true }).fill("Dr. Imani Reyes");
  await confirm.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The physician did not clear this diver" }),
  ).toContainText("The physician did not clear this diver");

  // The standing changed and the block did not: the group says the answer
  // arrived, and offers no second form to record another one.
  const waiverGroup = page.getByRole("region", {
    name: staffCopy("trips.roster.waiverColumnHeading"),
  });
  await expect(
    waiverGroup
      .getByText(staffCopy("shared.medicalClearance.outcomeNotCleared"), { exact: true })
      .first(),
  ).toBeVisible();
  await expect(waiverGroup.getByText("Medical review", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: staffCopy("shared.medicalClearance.recordClearance") }),
  ).toHaveCount(0);

  // And at the rail, where it decides who gets in the water: still blocked,
  // and now saying why rather than saying "waiting".
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Afternoon Two-Tank — French Reef");
  await openTripTab(page, "Trip");
  const row = await rosterRow(page, "Morgan Vale");
  await openRosterDetails(row);
  await expect(row.getByText(medicalNotClearedCopy)).toBeVisible();
  // The record has nowhere for a second answer to go, so its door is gone; the
  // way back is a fresh release (Aaron, 2026-10-06), offered to the owner.
  await expect(
    row.getByRole("link", { name: staffCopy("trips.roster.recordPhysicianClearance") }),
  ).toHaveCount(0);
  await expect(
    row.getByRole("button", { name: staffCopy("trips.roster.sendNewWaiver") }),
  ).toBeVisible();
});

/**
 * **The shop's own questions, end to end** (glossary *Shop question*): an
 * owner adds one to the release and publishes it as a correction, a diver
 * answers it after the medical questionnaire and signs, and the signed record
 * shows what they wrote. The answer is sealed with the release, so it is read
 * back from the record, never from the form.
 *
 * On the demo shop, like the editor test above, because the send needs a
 * booked diver; the per-test reset restores the release.
 */
// story: WAIV-10
test("a shop question is published, answered by the diver and shown on the signed record", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2), and this test also publishes and
  // signs, so it takes the slow budget.
  test.slow();
  const staff = staffTranslator("en-US");
  const diver = diverTranslator("en-US");
  const PROMPT = "Which hotel are you staying at?";
  const ANSWER = "Casa Marina";

  await page.goto("/shop/blue-mantis/settings/waivers#release");
  await expect(
    page.getByRole("heading", { name: staff("waiversStaff.questions.heading") }),
  ).toBeVisible();
  // What DiveDay already asks is said before anyone adds a question.
  await expect(page.getByText(staff("waiversStaff.questions.alreadyAsked"))).toBeVisible();
  const before = await page
    .getByLabel(staff("waiversStaff.questions.promptLabel"), { exact: true })
    .count();
  await page.getByRole("button", { name: staff("waiversStaff.questions.add") }).click();
  const prompts = page.getByLabel(staff("waiversStaff.questions.promptLabel"), { exact: true });
  await expect(prompts).toHaveCount(before + 1);
  const added = page.locator("[data-shop-question]").last();
  // A health word warns and never refuses.
  await prompts.last().fill("Any medical conditions?");
  await expect(added.getByText(staff("waiversStaff.questions.healthWarning"))).toBeVisible();
  await prompts.last().fill(PROMPT);
  await expect(added.getByText(staff("waiversStaff.questions.healthWarning"))).toHaveCount(0);
  await added
    .getByRole("combobox", { name: staff("waiversStaff.questions.kindLabel") })
    .selectOption({ label: staff("waiversStaff.questions.kind.text") });
  await added.getByLabel(staff("waiversStaff.questions.requiredLabel")).check();

  // Only the questions changed, so the choice says what each option does to
  // the divers who already signed (dive-domain review 2, S1).
  await expect(
    page.getByText(staff("waiversStaff.publish.correctionQuestionsDetail")),
  ).toBeVisible();
  // A correction keeps every standing signature, and the list is still a new version.
  await page
    .getByRole("radio", { name: staff("waiversStaff.publish.correctionQuestions") })
    .check();
  await page
    .getByRole("button", { name: staffCopy("waiversStaff.publish.action"), exact: true })
    .click();
  await expect(page.getByRole("status")).toContainText(staff("waiversStaff.banner.savedNew"));
  await expect(page.getByText(/Version 4 ·/)).toBeVisible();

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const row = await openFirstRosterRowWith(page, "Send waiver");
  const diverName = await openedGuestName(page);
  const diverHref = await guestProfileHref(row);
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();
  const waiverHref = await waiverRequestLinkAfterSend(page, row);

  await page.goto(waiverHref);
  const section = page.locator("#shop-questions");
  await expect(
    section.getByRole("heading", {
      name: diver("waiver.shopQuestionsHeading", { shop: "Blue Mantis Divers" }),
    }),
  ).toBeVisible();
  // Its own step on the rail, between Medical and Sign.
  await expect(
    page.getByTestId("waiver-step-rail").getByText(diver("waiver.rail.questions"), { exact: true }),
  ).toBeVisible();
  // Nothing is pre-selected in the shop's section.
  await expect(section.getByRole("radio", { checked: true })).toHaveCount(0);

  // Every medical answer "No": the questionnaire's radios, never the shop's.
  const medicalNo = page.locator("#medical-questionnaire").getByRole("radio", { name: "No" });
  await medicalNo.first().waitFor();
  const count = await medicalNo.count();
  for (let i = 0; i < count; i++) await medicalNo.nth(i).check();
  await section.getByLabel(PROMPT).fill(ANSWER);
  await page.getByLabel(diverCopy("waiver.typeFullName")).fill(diverName);
  await page.getByLabel(diverCopy("waiver.agreementCheckbox")).check();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);

  // The diver's own record opens onto the release they just signed: its
  // Waiver row is a door to the signed record.
  await page.goto(diverHref ?? "/");
  await page
    .getByRole("region", { name: staff("divers.stats.waiver"), exact: true })
    .locator('a[href*="/waivers/"]')
    .first()
    .click();
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await page
    .getByRole("heading", { level: 1, name: staffCopy("waiversStaff.record.title") })
    .waitFor();
  const card = page.locator("section").filter({
    has: page.getByRole("heading", { name: staff("waiversStaff.record.shopAnswersHeading") }),
  });
  await expect(card.getByText(PROMPT)).toBeVisible();
  await expect(card.getByText(ANSWER, { exact: true })).toBeVisible();
});

/**
 * Issue #2960: a diver writes a medical alert for the crew and signs. It
 * gates nothing, the boat's manifest shows the chip on their row, and the
 * owner reads it on the signed record through a recorded tap.
 */
// story: WAIV-06
test("a diver's medical alert for the crew is signed, flagged on the manifest and read on the record", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves, then a signing
  // and two staff pages.
  test.slow();
  const staff = staffTranslator("en-US");
  const diver = diverTranslator("en-US");
  const ALERT = "Type 1 diabetic. Glucose gel in my BCD pocket.";

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const row = await openFirstRosterRowWith(page, "Send waiver");
  const diverName = await openedGuestName(page);
  const diverHref = await guestProfileHref(row);
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();
  const waiverHref = await waiverRequestLinkAfterSend(page, row);

  await page.goto(waiverHref);
  await expect(
    page.getByRole("heading", { name: diver("waiver.medicalAlertHeading") }),
  ).toBeVisible();
  // Not a step of its own: optional, one box.
  await expect(
    page.getByTestId("waiver-step-rail").getByText(diver("waiver.medicalAlertHeading")),
  ).toHaveCount(0);
  const medicalNo = page
    .locator("#medical-questionnaire")
    .getByRole("radio", { name: staffCopy("waiversStaff.record.answerNo") });
  await medicalNo.first().waitFor();
  const count = await medicalNo.count();
  for (let i = 0; i < count; i++) await medicalNo.nth(i).check();
  await page.getByLabel(diver("waiver.medicalAlertLabel")).fill(ALERT);
  await page.getByLabel(diverCopy("waiver.typeFullName")).fill(diverName);
  await page.getByLabel(diverCopy("waiver.agreementCheckbox")).check();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // Signed, never held for review: the alert refers nobody.
  await expectSignedOnThread(page);

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Manifest");
  const manifestEntry = await manifestRow(page, diverName);
  await expect(
    manifestEntry.getByText(staff("manifest.medicalAlertChip"), { exact: true }),
  ).toBeVisible();
  await openManifestPerson(manifestEntry);
  const sheet = personPanel(page);
  await expect(sheet.getByText(ALERT)).toHaveCount(0);

  // The diver's own record opens onto the release they just signed.
  await page.goto(diverHref ?? "/");
  await page
    .getByRole("region", { name: staff("divers.stats.waiver"), exact: true })
    .locator('a[href*="/waivers/"]')
    .first()
    .click();
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await page
    .getByRole("heading", { level: 1, name: staffCopy("waiversStaff.record.title") })
    .waitFor();
  const card = page.locator("section").filter({
    has: page.getByRole("heading", { name: staff("waiversStaff.record.medicalAlertHeading") }),
  });
  await expect(card.getByText(ALERT)).toHaveCount(0);
  await card.getByRole("button", { name: staff("waiversStaff.record.medicalAlertShow") }).click();
  await expect(card.getByText(ALERT)).toBeVisible();
});
