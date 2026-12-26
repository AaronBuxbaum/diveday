import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  daysFromNow,
  e2eNow,
  openDiverFileGroup,
  openThreadStep,
  signInAsOwner,
  signOut,
} from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import {
  createTrip,
  findTripOnBoard,
  openFirstRosterRowWith,
  openNewGuestForm,
  openTripAbout,
  openTripTab,
  tripPathByTitle,
} from "./trip-page-helpers";

const diverCopy = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const noCertificationClearedCopy = staffTranslator("en-US")(
  "divers.notices.noCertificationCleared",
);

const certifiedCopy = staffTranslator("en-US")("trips.notices.certified");
const cardNumberImplausibleCopy = staffTranslator("en-US")("divers.notices.cardNumberImplausible");
const selfDeclaredLabelCopy = staffTranslator("en-US")("divers.certifications.selfDeclaredLabel");

signedInAsOwner();

/**
 * The record has **one** capture form now — every card kind is one group with
 * one add flow, and the card itself is the question (ADR
 * 20260827-people-not-lists). Scoped by the form's own submit button.
 */
function captureForm(page: Page) {
  return page
    .locator("form", {
      has: page.getByRole("button", {
        name: staff("divers.certifications.captureForReview"),
        exact: true,
      }),
    })
    .filter({ visible: true });
}

// story: CERT-01
test("staff captures and verifies level and specialty certifications before either can be trusted", async ({
  page,
}) => {
  // Nine navigations and five sequential form round-trips — the longest flow in
  // this file, and the only one that was still running on the 15s per-test
  // default while its three siblings declare 30s and 90s for less work. Not a
  // widened timeout papering over a race: the budget was never declared, and a
  // ceiling only ever bounds a *failure* (playwright.config.ts).
  test.setTimeout(60_000);
  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: /Priya Sharma/ }).click();

  // Every file group is a closed door at every width (slice A); the cards
  // group opens itself only for work aimed at it.
  await openDiverFileGroup(page, "Certification records");
  // Level certification: capture lands as pending, only an explicit verify trusts it.
  await page
    .getByTestId("diver-file-group-certifications")
    .getByText(staff("divers.certifications.addCard"), { exact: true })
    .click(); // open the collapsed capture form
  const form = captureForm(page);
  // No photo picker on either capture form: a card is trusted because a
  // staffer looked its number up with the issuing agency ("Mark certified"),
  // which a snapshot of the plastic never established.
  await expect(form.locator('input[name="cardImage"]')).toHaveCount(0);
  await form.locator('select[name="agency"]').selectOption("padi");
  // One select, two option groups: the ladder and the specialties, with the
  // value carrying its own kind.
  await form.locator('select[name="certification"]').selectOption("level:advanced_open_water");
  await form
    .getByLabel(staff("divers.certifications.cardNumber"))
    .fill(`PADI-AOW-${e2eNow().getTime()}`);
  await form
    .getByRole("button", { name: staff("divers.certifications.captureForReview"), exact: true })
    .click();

  const pendingRow = page
    .locator("li")
    .filter({ hasText: staff("divers.shared.cardStatus.pending") })
    .filter({ visible: true })
    .last();
  await pendingRow
    .getByRole("button", { name: staff("divers.certifications.markCertified") })
    .click();
  // The one-tap review settles in place and says so in a toast that offers an
  // Undo — the page-top "Certification marked verified. It counts toward
  // readiness." banner is gone, along with the reload that carried it.
  // Filtered rather than a bare `getByRole("status")`: this toast lives for a
  // few seconds and the delete below raises a second one, so naming the toast
  // is what keeps either assertion from depending on the other's timing.
  const certifiedToast = page
    .getByRole("status")
    .filter({ hasText: staff("divers.notices.cardCertifiedToast") });
  await expect(certifiedToast).toBeVisible();
  await expect(certifiedToast.getByRole("button", { name: "Undo" })).toBeVisible();

  // Specialty certification: gated exactly the same way, through the same one
  // form on the same record.
  await page
    .getByTestId("diver-file-group-certifications")
    .getByText(staff("divers.certifications.addCard"), { exact: true })
    .click();
  const cardNo = `PADI-WRECK-${e2eNow().getTime()}`;
  const specialty = captureForm(page);
  await specialty.locator('select[name="agency"]').selectOption("padi");
  await specialty.locator('select[name="certification"]').selectOption("specialty:wreck");
  await specialty.getByLabel(staff("divers.certifications.cardNumber")).fill(cardNo);
  await specialty
    .getByRole("button", { name: staff("divers.certifications.captureForReview"), exact: true })
    .click();

  // Scope to this card's row by its unique number; the specialty card shows
  // "<agency> · <specialty>", not the literal word "specialty".
  const specialtyRow = page
    .locator("li")
    .filter({ hasText: cardNo })
    .filter({ visible: true })
    .last();
  await specialtyRow
    .getByRole("button", { name: staff("divers.certifications.markCertified") })
    .click();
  await expect(specialtyRow).toContainText("certified");

  // The specialty certification can be deleted outright (replaces the old "needs
  // correction" flow). No confirm dialog: the delete lands and a toast offers a
  // one-tap undo (delight backlog — land-then-undo over "are you sure?").
  await page
    .locator("li")
    .filter({ hasText: cardNo })
    .filter({ visible: true })
    .last()
    .getByRole("button", {
      name: staff("divers.certifications.delete"),
    })
    .click();
  // The button says Delete and so does the toast — this used to be the one
  // sentence in the flow that said "removed" instead (issue #779).
  await expect(
    page.getByRole("status").filter({ hasText: staff("divers.notices.cardDeleted") }),
  ).toBeVisible();
  await expect(
    page.locator("li").filter({ hasText: cardNo }).filter({ visible: true }),
  ).toHaveCount(0);
});

/**
 * Issue #717. Before this, a shop that taught and certified its own student
 * had to hand-type that diver's card into DiveDay exactly as if a stranger
 * had issued it — and until a staffer did, the shop's own booking gate
 * refused the student's next-level booking. This walks the whole loop: an
 * instructor certifies a diver from their own course session's roster, with
 * no card number, and the diver books the next rung immediately.
 */
test("an instructor certifies a diver from the course roster, and they can book the next level with no retyping", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const sessionTitle = `Open Water Diver — cert test ${e2eNow().getTime()}`;
  await createTrip(page, {
    course: "Open Water Diver",
    title: sessionTitle,
    date: daysFromNow(24),
    departsAt: "08:00",
    returnsAt: "17:00",
  });

  const trip = await findTripOnBoard(page, "blue-mantis", new RegExp(`^${sessionTitle}$`), {
    daysOut: 24,
  });
  await trip.click();
  await openTripAbout(page);
  await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" });
  await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();

  // Crew is on Edit trip; the guest list the diver joins is the trip itself.
  await openTripTab(page, "Trip");

  const diverName = `Cert Test Diver ${e2eNow().getTime()}`;
  const diverEmail = `cert-test-${e2eNow().getTime()}@example.com`;
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill(diverName);
  await page.getByLabel("Email").fill(diverEmail);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  const row = await rosterRow(page, diverName);
  await openRosterDetails(row);
  await row.getByText(staff("trips.roster.certifyDiver"), { exact: true }).click();
  await row.getByLabel("Level").selectOption({ label: "Open Water" });
  await row.getByRole("button", { name: "Confirm certification" }).click();
  await expect(page.getByText(certifiedCopy)).toBeVisible();

  // The other half of the loop: no staffer retyped anything, and the same
  // diver (same email — createBookingRecord resolves the person by it)
  // already clears the course_prerequisite gate on their next booking.
  await page.context().clearCookies();
  await page.goto("/s/blue-mantis/courses");
  await page
    .getByRole("listitem")
    .filter({ hasText: "Advanced Open Water Diver" })
    .first()
    .getByRole("link")
    .first()
    .click();
  await expect(page.getByRole("heading", { name: diverCopy("course.datesHeading") })).toBeVisible();
  await page
    .getByRole("link", { name: diverCopy("course.enrollOnThisDate") })
    .first()
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByRole("textbox", { name: "Name" }).fill(diverName);
  await page.getByRole("textbox", { name: "Email" }).fill(diverEmail);
  await acceptAgeAttestation(page);
  await page.getByRole("button", { name: "Enroll", exact: true }).click();
  await expect(page.getByRole("heading", { name: /You.ve got a seat/ })).toBeVisible();
});

/**
 * **What the student does next** (issues #1196 and #1205, delight reports D36
 * and D45).
 *
 * The box sits beside the certify tap on a course session, because
 * both are things only a course session's instructor has to say. A fun dive
 * offers neither, which is the LMS boundary made visible on the surface — the
 * writer refuses one there too (`recordCourseNextStep`).
 *
 * Read against the seeded course session rather than a session built here:
 * the fixture already has an instructor and a student on it, and what this
 * walks is the box, not the scheduling that precedes it.
 */
test("an instructor writes a student's next step on the course session's own roster", async ({
  page,
}) => {
  // The seeded session starts 29 days out; open its week directly so setup
  // does not spend the form's test budget crawling four preceding weeks.
  const tripPath = await tripPathByTitle(page, "blue-mantis", /Advanced Open Water Diver/, {
    daysOut: 29,
  });
  await page.goto(tripPath);
  // Crew is on Edit trip; the guest list the diver joins is the trip itself.
  await openTripTab(page, "Trip");

  // The disclosure is per student; the first one on this session's roster is
  // the one this walks, behind that student's row.
  await openFirstRosterRowWith(page, "Save next step");
  const summary = page.getByText(staff("trips.roster.nextStepSummary"), { exact: true }).first();
  await summary.waitFor();
  await summary.click();
  const note = page.getByLabel(staff("trips.roster.nextStepLabel")).first();
  await note.fill("Book your deep dive with Marcus before the card arrives.");
  await page
    .getByRole("button", { name: staff("trips.roster.nextStepSave") })
    .first()
    .click();
  await expect(page.getByText(staff("trips.notices.nextStepSaved"))).toBeVisible();

  // It comes back in the box rather than as a blank field somebody has to
  // retype — an instructor editing what they said is the ordinary case.
  await page.getByText(staff("trips.roster.nextStepSummary"), { exact: true }).first().click();
  await expect(page.getByLabel(staff("trips.roster.nextStepLabel")).first()).toHaveValue(
    "Book your deep dive with Marcus before the card arrives.",
  );
});

/** The other half of the boundary: an ordinary charter is offered neither act. */
test("a fun dive's roster offers no certification and no next step", async ({ page }) => {
  const trip = await findTripOnBoard(page, "blue-mantis", /Two-Tank Reef/);
  const title = ((await trip.textContent()) ?? "").trim();
  await trip.click();
  // Crew is on Edit trip; the guest list the diver joins is the trip itself.
  await openTripTab(page, "Trip");
  // The departure's own masthead is what says the page has rendered.
  await page.getByRole("heading", { level: 1, name: title }).waitFor();
  await expect(page.getByText(staff("trips.roster.nextStepSummary"), { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText(staff("trips.roster.certifyDiver"), { exact: true })).toHaveCount(0);
});

// story: CERT-01
test("a diver record keeps card refusals visible and clears a wrong no-card stamp", async ({
  page,
  request,
}) => {
  test.setTimeout(30_000);
  await seedFacts(request, ["troublePanels"]);

  // Rowan's seeded self-declared level is the card-sighting path: a bad number
  // must return to the same open disclosure, then a plausible number must
  // certify the claim.
  await page.goto("/shop/blue-mantis/divers?q=Rowan");
  await page.getByRole("link", { name: /Rowan Feld/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Rowan Feld" })).toBeVisible();
  await openDiverFileGroup(page, "Certification records");
  const cards = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: staff("divers.certifications.heading") }) })
    .filter({ visible: true });
  // Rowan carries two self-declared cards — a level and a specialty — so the
  // group holds two identically-named disclosures. `#card-awaiting` is the
  // anchor the status ledger's "Verify it" lands on: the *first* card waiting
  // for somebody, in render order, which is the level card this test is about.
  await cards
    .locator("li")
    .filter({ has: page.locator("#card-awaiting") })
    .getByText(staff("divers.certifications.sightCard"), { exact: true })
    .click();

  const sightingNumber = page.locator('input[name="sightedIdentifier"]').filter({ visible: true });
  await sightingNumber.fill("xx");
  await page.getByRole("button", { name: staff("divers.certifications.markCertified") }).click();
  await expect(
    page.getByText(cardNumberImplausibleCopy, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.locator('details[open] input[name="sightedIdentifier"]').filter({ visible: true }),
  ).toHaveCount(1);

  await sightingNumber.fill("PADI-ROWAN-2026");
  await page.getByRole("button", { name: staff("divers.certifications.markCertified") }).click();
  // No banner: the row itself changed, which is the whole outcome. A sighting
  // rewrites the card from what the staffer read off it, so unlike the one-tap
  // review beside it there is nothing to undo and no toast to offer one.
  //
  // The number now shares its line with who sighted it and when, so it is read
  // as part of that sentence rather than as a string of its own — and the row
  // wears **no badge at all**, because being certified is the state the shop
  // wants and a badge marks the exceptional one (ADR
  // 20260827-people-not-lists, decision 6). The attribution is what says it.
  const sighted = cards
    .locator("li")
    .filter({ hasText: "PADI-ROWAN-2026" })
    .filter({ visible: true });
  await expect(sighted).toContainText(/Certified by .+ on /);

  // Nadia is the test-only uncarded state. Clearing it removes the warning
  // rather than turning the record into a certified one, and the confirmation
  // is the durable page-level outcome after the panel unmounts.
  await page.goto("/shop/blue-mantis/divers?q=Nadia");
  await page.getByRole("link", { name: /Nadia Petrov/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Nadia Petrov" })).toBeVisible();
  // The door's own fact; the way to clear it is inside the group. Scoped to
  // the door: a booked diver's card gap opens the group on arrival, and the
  // statement inside repeats the words.
  await expect(
    page
      .getByTestId("diver-file-group-certifications")
      .locator("summary")
      .getByText(staff("shared.certificationSummary.notCertified"), { exact: true }),
  ).toBeVisible();
  await openDiverFileGroup(page, "Certification records");
  await page
    .getByRole("button", { name: staff("divers.certifications.clearNoCertification") })
    .click();
  await expect(page.getByRole("status")).toContainText(noCertificationClearedCopy);
  await expect(
    page.getByText(staff("shared.certificationSummary.notCertified"), { exact: true }),
  ).toHaveCount(0);
});

/*
 * The three card-photo upload tests that used to sit here (CR-011 oversize
 * rejection, CR-012 decode/re-encode and disguised-file rejection) went with
 * the picker itself — there is no longer any way to attach a photo to a level
 * or specialty card. The shared upload pipeline they exercised is unchanged
 * and still covered by `src/lib/platform/storage/index.test.ts` and the course, recap,
 * and dive-site uploads that still use it.
 */

/**
 * The diver's own half of the same evidence loop.
 *
 * A diver whose readiness says "we still need your certification details" had
 * nowhere to put it: the checklist named the blocker and offered no action, so
 * the card arrived as a photo in a reply-to email or not until the dock
 * (2026-08-06 review). What they type lands `pending` like any other captured
 * record — the whole point is that it reaches the staff review that already
 * existed, not that it clears anything.
 */
// story: READY-04
test("a diver types their card in from the readiness page, and staff verify it there", async ({
  page,
}) => {
  // Three full journeys in one flow: staff creates the trip, a signed-out
  // diver books it and files their card from the readiness page, then staff
  // sign back in and verify it — two sign-in/out round trips plus a public
  // booking, each a multi-navigation sequence of its own.
  test.setTimeout(90_000);
  const cardNumber = `SELF-${e2eNow().getTime()}`;
  const title = `Self Cert Run ${e2eNow().getTime()}`;

  // This shop's default gate is Open Water, so a brand-new diver with no card
  // on file lands on the readiness page blocked for exactly one reason.
  await createTrip(page, {
    title,
    date: daysFromNow(5),
    departsAt: "08:00",
    returnsAt: "11:00",
    capacity: 6,
  });
  await signOut(page);

  await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
  await page
    .getByRole("list", { name: diverCopy("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: title })
    .getByRole("link")
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Nadia Okonkwo");
  await page
    .getByLabel("Email", { exact: true })
    .fill(`selfcert-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);

  // The blocker carries the form that answers it, inside the spine's own
  // certification step (ADR 20260827-the-divers-thread, decision 3) — and
  // collapsed within it, because a diver short several cards gets one
  // disclosure per card rather than a stack of open forms.
  const certification = await openThreadStep(page, "certification");
  const cardEntry = certification
    .locator("details")
    .filter({ has: page.getByText(diverCopy("ready.certHeading"), { exact: true }) });
  await expect(cardEntry).toBeVisible();
  await expect(cardEntry.getByLabel(diverCopy("ready.certNumber"))).toBeHidden();

  await cardEntry.getByText(diverCopy("ready.certHeading"), { exact: true }).click();
  await cardEntry.getByLabel(diverCopy("ready.certAgency")).selectOption({ label: "PADI" });
  await cardEntry
    .getByLabel(diverCopy("ready.certLevel"), { exact: true })
    .selectOption({ label: staff("shared.readiness.certificationLevels.advanced_open_water") });
  await cardEntry.getByLabel(diverCopy("ready.certNumber")).fill(cardNumber);
  await cardEntry.getByRole("button", { name: diverCopy("ready.certSubmit") }).click();
  await expect(
    page.getByRole("status").filter({ hasText: diverCopy("ready.certSaved") }),
  ).toBeVisible();

  // Capture, never clearance: the row must not report itself as cleared, and
  // the same number typed again is recognised rather than refused.
  // Scoped to the step and read without a visibility filter: the offer is gone
  // from the DOM once the card is on file, and a closed step would make a
  // visible-only assertion pass for the wrong reason.
  await expect(
    page
      .locator('[data-thread-step="certification"]')
      .getByText(diverCopy("ready.certHeading"), { exact: true }),
  ).toHaveCount(0);

  // Staff find it waiting for review on the diver's own record, and verify it.
  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Nadia Okonkwo");
  await page.getByRole("link", { name: /Nadia Okonkwo/ }).click();
  await openDiverFileGroup(page, "Certification records");
  // The number the diver typed is on the row, where a staffer checking it
  // against the plastic can read it. This is the only place a diver can file
  // one: the booking form asked for a rung and a card between 2026-08-20 and
  // 2026-08-27, and no longer asks at all (ADR
  // 20260820-attested-at-booking-verified-at-boarding, amended).
  const card = page.locator("li").filter({ hasText: cardNumber }).filter({ visible: true }).last();
  await expect(card).toBeVisible();
  // Not trusted: the diver typed it, so it reaches the same review a
  // staff-captured card does and clears nothing until someone confirms it. The
  // row says which weak state it is in rather than the bare "pending" it used
  // to wear — one badge per row, and every non-certified state carries a word
  // (ADR 20260827-people-not-lists, decision 6).
  await expect(card).toContainText(selfDeclaredLabelCopy);

  // And the confirm is **not** the one-tap promote a staff-captured card gets.
  // A diver-typed row wears `self_declared_at`, so `reviewCard` refuses
  // without the agency and number read off the card in the staffer's hand —
  // otherwise a number invented on a phone would land `verified`, the state
  // readiness reads (`security-reviewer`, 2026-08-20).
  await card
    .locator("summary")
    .filter({ hasText: staff("divers.certifications.sightCard") })
    .click();
  await card.getByLabel(staff("divers.certifications.agency")).selectOption({ label: "PADI" });
  await card.getByLabel(staff("divers.certifications.cardNumber")).fill(cardNumber);
  await card.getByRole("button", { name: staff("divers.certifications.markCertified") }).click();
  await expect(
    page.locator("li").filter({ hasText: cardNumber }).filter({ visible: true }).last(),
  ).toContainText("certified");
});

/**
 * **"I'm not certified yet", on the diver's own page** (third UX review, item
 * 23). The sale does not ask (2026-08-27), so the certification step is where
 * a first-timer meets agency, level and number with nothing to pick. They get
 * an honest answer instead: the seat stays Blocked under its own reason, the
 * page points at the shop's try-it course, and the diver record says it.
 */
// story: READY-04
test("a diver with no card says so on the readiness page, and the desk sees why", async ({
  page,
}) => {
  test.setTimeout(90_000);
  // Unique per attempt: the database outlives a retry, and two records with
  // one name make the diver search ambiguous.
  const stamp = Date.now();
  const title = `Not Yet Run ${stamp}`;
  const diver = `Tomás Ferreira ${stamp}`;
  await createTrip(page, {
    title,
    date: daysFromNow(5),
    departsAt: "08:00",
    returnsAt: "11:00",
    capacity: 6,
  });
  await signOut(page);

  await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
  await page
    .getByRole("list", { name: diverCopy("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: title })
    .getByRole("link")
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill(diver);
  await page.getByLabel("Email", { exact: true }).fill(`notyet-${stamp}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);

  const certification = await openThreadStep(page, "certification");
  await certification.getByText(diverCopy("ready.certNotYetLead")).waitFor();
  await certification.getByRole("button", { name: diverCopy("ready.certNotYetButton") }).click();
  // Asked once: the statement cannot be taken back from this page.
  await expect(certification.getByText(diverCopy("ready.certNotYetConfirm"))).toBeVisible();
  await certification.getByRole("button", { name: diverCopy("ready.lateConfirmButton") }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The shop will get in touch about your options" }),
  ).toBeVisible();

  // Still Blocked, under its own reason, with the try-it course as the door
  // and the card form still there for a card found in a drawer.
  const step = await openThreadStep(page, "certification");
  await expect(
    step.getByRole("link", { name: "Not certified? Discover Scuba Diving is how to start" }),
  ).toBeVisible();
  await expect(step.getByText(diverCopy("ready.certHeading"), { exact: true })).toBeVisible();
  await expect(step.getByRole("button", { name: diverCopy("ready.certNotYetButton") })).toHaveCount(
    0,
  );

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/divers");
  await page.getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") }).fill(diver);
  await page.getByRole("link", { name: diver }).click();
  await expect(page.getByText(/Says they’re not certified yet/).first()).toBeVisible();
});

test("a refused card number keeps the agency and card that were picked", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers");
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: /Priya Sharma/ }).click();
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  const form = captureForm(page);
  const agency = form.getByLabel(staff("divers.certifications.agency"));
  const card = form.getByLabel(staff("divers.certifications.cardLabel"), { exact: true });
  const number = form.getByLabel(staff("divers.certifications.cardNumber"));
  const add = form.getByRole("button", { name: staff("divers.certifications.captureForReview") });

  await agency.selectOption("ssi");
  await card.selectOption("level:rescue");
  await number.fill("xx");
  await add.click();
  await expect(page.getByText(staff("divers.notices.invalid"))).toBeVisible();
  await expect(agency).toHaveValue("ssi");
  await expect(card).toHaveValue("level:rescue");
  await expect(number).toHaveValue("xx");

  await number.fill("SSI-771204");
  await add.click();
  await expect(group.getByText("SSI-771204")).toBeVisible();
  if (!(await number.isVisible())) {
    await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  }
  await expect(number).toHaveValue("");
  await expect(card).toHaveValue("level:open_water");
});
