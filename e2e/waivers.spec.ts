import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import { openFirstRosterRowWith, openTripFromBoard, openTripTab } from "./trip-page-helpers";
import {
  expectSignedOnThread,
  HELD_SEND_TIMEOUT_MS,
  sendWaiverForFirstDiver,
  waiverRequestLinkAfterSend,
} from "./waiver-helpers";

const staff = staffTranslator("en-US");

const yesReassuranceCopy = diverTranslator("en-US")("waiver.questionnaire.yesReassurance");
const errorMedicalCopy = diverTranslator("en-US")("waiver.errorMedical");
const errorContactPairCopy = diverTranslator("en-US")("waiver.errorContactPair");
const courtesyEsCopy = diverTranslator("es-ES")("waiver.courtesyNotice");
const followUpsOpenCopy = diverTranslator("en-US")("waiver.questionnaire.outcomeFollowUpsOpen");

const medicalReviewCopy = staffTranslator("en-US")("shared.readiness.blockers.medicalReview");

/** The seeded charter every waiver flow in this file starts from. */
const TRIP = "Two-Tank Reef — Molasses & French";
const receiptCopy = diverTranslator("en-US");

signedInAsOwner();

test("the demo keeps its synthetic medical-review training hold on a future trip", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Afternoon Two-Tank — French Reef");
  await openTripTab(page, "Trip");

  const diver = await rosterRow(page, "Morgan Vale");
  await openRosterDetails(diver);
  // The hold is the row's reason line, with its doors under it, no tinted panel restating it.
  await expect(diver.getByText(medicalReviewCopy)).toBeVisible();
  await expect(
    diver.getByRole("link", { name: staff("trips.roster.recordPhysicianClearance") }),
  ).toBeVisible();
  await diver.getByRole("link", { name: staff("trips.roster.viewSignedRecord") }).click();
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await expect(
    page.getByRole("heading", { name: staff("waiversStaff.record.title") }),
  ).toBeVisible();
  await expect(page.getByText(staff("waiversStaff.record.medicalReview"))).toBeVisible();
  await expect(
    page.getByRole("heading", { name: staff("waiversStaff.record.releaseHeading") }),
  ).toBeVisible();
});

// story: WAIV-01
test("one waiver button sends a resumable link and a medical yes surfaces follow-up", async ({
  page,
}) => {
  // Sequential navigations plus a held send's eight seconds (ADR 20260906-before-you-ask).
  test.setTimeout(30_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  // The roster and its waiver control live on the Trip surface.
  await openTripTab(page, "Trip");
  const staffTripUrl = page.url();

  // Spelled out, not `sendWaiverForFirstDiver()`: this asserts the no-provider notice itself.
  const diverSection = page.locator("#roster").filter({ visible: true });
  // For an unsent diver the button reads "Send waiver". E2e has no email provider, so the control falls
  // to its private link affordance.
  const firstUnsent = await openFirstRosterRowWith(page, "Send waiver");
  await firstUnsent
    .getByRole("button", { name: staff("trips.roster.waiverSend"), exact: true })
    .click();
  const resultNotice = diverSection.getByRole("status");
  // The send holds eight seconds with Undo first (ADR 20260906-before-you-ask).
  await expect(resultNotice).toContainText("send email from this deployment yet", {
    timeout: HELD_SEND_TIMEOUT_MS,
  });
  const waiverHref = await waiverRequestLinkAfterSend(page, firstUnsent);

  await page.goto(waiverHref);
  await expect(
    page.getByRole("heading", { name: receiptCopy("waiver.beforeDockTitle") }),
  ).toBeVisible();
  // The trip this waiver is for is named on the page, so a diver can verify what they sign for.
  await expect(page.getByText(/^Two-Tank Reef — Molasses & French · /)).toBeVisible();
  // A blank never overwrites a stored contact, so the hint says where to go instead. It renders only
  // when a name and phone are on file, which the seeded roster carries.
  await expect(
    page.getByText(/Ask the shop if you need the contact taken off your record/),
  ).toBeVisible();
  // "Need help" goes to the shop's own contact channel, not DiveDay's homepage.
  await expect(page.getByRole("link", { name: "Contact Blue Mantis Divers" })).toHaveAttribute(
    "href",
    "mailto:front.desk@mail.example",
  );
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Priya Sharma");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();

  // No question starts pre-answered, so even "save and finish later" must touch every radio group
  // before the browser's `required` lets it submit. The draft prefills them on reload.
  const noRadios = page.getByRole("radio", { name: "No" });
  // The questionnaire streams in after the shell, and `count()` never waits: wait for the first radio.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount; i++) {
    await noRadios.nth(i).check();
  }
  await page.getByRole("button", { name: receiptCopy("waiver.saveForLater") }).click();
  // Scoped by text: the questionnaire-progress bar is also `role="status"`.
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toHaveValue("Priya Sharma");
  // The draft's saved answers prefill on reload — nothing reverts to unanswered.
  await expect(noRadios.first()).toBeChecked();

  // Question 3 is a direct physician-referral question; its yes must become a staff follow-up.
  const referralFieldset = page.locator("fieldset").filter({ visible: true }).nth(2);
  await referralFieldset.getByRole("radio", { name: "Yes" }).check();
  // The reassurance line shows under the question just answered yes; every question carries the text,
  // so this is scoped to that fieldset.
  await expect(referralFieldset.getByText(yesReassuranceCopy)).toBeVisible();
  const waiverUrl = page.url();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // A referred signer lands on the release's receipt, which leads back to the thread.
  const threadPath = new URL(waiverUrl).pathname.replace(/\/waiver$/, "");
  await expect(page.getByText(receiptCopy("waiver.signedBody"))).toBeVisible();
  await expect(page.locator(`a[href="${threadPath}"]`).first()).toBeVisible();

  // Revisiting the same waiver keeps the signed confirmation and referral.
  await page.goto(waiverUrl);
  // The completed state's heading is the page's only one, and an `<h1>`.
  await expect(
    page.getByRole("heading", { name: receiptCopy("capability.waiverReceived"), level: 1 }),
  ).toBeVisible();
  await expect(page.getByText(receiptCopy("waiver.signedBody"))).toBeVisible();
  await expect(page.getByText(receiptCopy("waiver.medicalReferralNext"))).toBeVisible();
  await expect(page.getByRole("link", { name: "front.desk@mail.example" })).toHaveAttribute(
    "href",
    "mailto:front.desk@mail.example",
  );
  await expect(page.locator(`a[href="${threadPath}"]`).first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: receiptCopy("waiver.scheduledSites") }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Molasses Reef" })).toBeVisible();
  // Medical stays open on a referred release: a settled mark there would tick its own blocking state
  // under the sentence saying a doctor must confirm. The demo shop asks its own questions, so four steps.
  await expect(page.getByTestId("waiver-step-rail")).toContainText("3 of 4 done");

  // The page a referred diver hands their doctor (H-20261014-physician-form-for-referral): the answers
  // wait behind their date of birth, which the page never prints.
  await page.getByRole("link", { name: receiptCopy("waiver.doctor.title") }).click();
  await expect(
    page.getByRole("heading", { name: receiptCopy("waiver.doctor.title"), level: 1 }),
  ).toBeVisible();
  const form = page.getByTestId("doctor-evaluation-form");
  await expect(form).toContainText(/Diver Medical \| Participant Questionnaire/);
  await expect(form).toContainText("Priya Sharma");
  await expect(
    form.getByRole("link", { name: receiptCopy("waiver.doctor.formLink") }),
  ).toHaveAttribute("href", /uhms\.org\/.+10346_EN/);
  await expect(page.getByText("Question 3")).toHaveCount(0);
  await expect(page.getByText("I struggle to perform moderate exercise")).toHaveCount(0);
  await page.emulateMedia({ media: "print" });
  try {
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersLocked"), { exact: true }),
    ).toBeHidden();
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersPrintOmitted"), { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(receiptCopy("waiver.doctor.birthdateLabel"))).toBeHidden();
  } finally {
    await page.emulateMedia({ media: "screen" });
  }
  await page.getByLabel(receiptCopy("waiver.doctor.birthdateLabel")).fill("1900-01-01");
  await page.getByRole("button", { name: receiptCopy("waiver.doctor.unlock") }).click();
  await expect(page.getByText(/^That date doesn’t match the one/)).toBeVisible();
  await page.emulateMedia({ media: "print" });
  try {
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersLocked"), { exact: true }),
    ).toBeHidden();
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersPrintOmitted"), { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(receiptCopy("waiver.doctor.birthdateLabel"))).toBeHidden();
  } finally {
    await page.emulateMedia({ media: "screen" });
  }

  await expect(page.getByText("Question 3")).toHaveCount(0);
  // The signed form comes back here, to the shop's staff only (#2797).
  await expect(page.getByText(/^Send a photo or PDF of the signed form here/)).toBeVisible();
  await expect(page.getByLabel(/signed form/i).first()).toBeAttached();

  // Back on the roster, the button reports the flagged state, and the answer is spelled out for staff.
  await page.goto(staffTripUrl);
  await openRosterDetails(await rosterRow(page, "Priya Sharma"));
  await expect(diverSection.getByText(medicalReviewCopy)).toBeVisible();

  // The reason line's door opens the signed release: every question, with the yes standing out.
  await diverSection.getByRole("link", { name: staff("trips.roster.viewSignedRecord") }).click();
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await expect(
    page.getByRole("heading", { name: staff("waiversStaff.record.title") }),
  ).toBeVisible();
  const flagged = page
    .getByRole("listitem")
    .filter({ hasText: "I struggle to perform moderate exercise" });
  await expect(flagged).toContainText(staff("waiversStaff.record.answerYes"));
  await expect(page.getByText(staff("waiversStaff.record.medicalReview"))).toBeVisible();
  // At rest only the flagged prompt is on the page; "Show answers" brings the rest.
  const answers = page.getByRole("listitem").filter({ hasText: /No$/ });
  await expect(answers).toHaveCount(0);
  await page.getByRole("button", { name: staff("waiversStaff.record.showAnswers") }).click();
  await expect(answers.first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: staff("waiversStaff.record.showAnswers") }),
  ).toHaveCount(0);
});

// story: WAIV-02
test("the medical questionnaire refuses to complete with an unanswered question, even past client validation", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Adversarial Diver");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  // Scoped to the questionnaire: the demo shop's insurance question has a "No" too.
  const noRadios = page
    .locator("#medical-questionnaire")
    .getByRole("radio", { name: staff("waiversStaff.record.answerNo") });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount - 1; i++) {
    await noRadios.nth(i).check();
  }
  // Strip `required` to prove the server refuses an unanswered question rather than treating it as No.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('input[type="radio"]')) {
      el.removeAttribute("required");
    }
  });
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expect(page.getByText(errorMedicalCopy)).toBeVisible();
  // The notice also links back to the questionnaire it names as incomplete.
  await expect(
    page.getByRole("link", { name: receiptCopy("waiver.errorJumpToField") }),
  ).toHaveAttribute("href", "#medical-questionnaire");
  await expect(
    page.getByRole("heading", { name: receiptCopy("capability.waiverReceived"), level: 1 }),
  ).not.toBeVisible();
});

/** **The half-edited contact**: the rule is written over `EmergencyContactSubmission` in `src/lib/messages/contact.ts`. */
// story: WAIV-02
test("a contact with one box filled and the other cleared is refused, not spliced", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const contactName = page.getByLabel("Contact name");
  const contactPhone = page.getByLabel("Contact phone");
  await contactName.waitFor();
  // Whatever the shop already holds must survive the refusal untouched.
  const nameOnFile = await contactName.inputValue();

  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Priya Sharma");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await contactName.fill("Someone Else");
  await contactPhone.fill("");
  await page.getByRole("button", { name: "Sign waiver" }).click();

  // Refused on the box the diver emptied, beside the control. The contact is not part of the saved
  // draft, so the refusal restores what the shop holds.
  await expect(page.getByText(errorContactPairCopy)).toBeVisible();
  await expect(contactPhone).toHaveAttribute("aria-invalid", "true");
  await expect(contactPhone).toBeFocused();
  await expect(
    page.getByRole("heading", { name: receiptCopy("capability.waiverReceived"), level: 1 }),
  ).not.toBeVisible();
  await expect(contactName).toHaveValue(nameOnFile);

  // Both boxes filled, and the release signs.
  await contactName.fill("Asha Sharma");
  await contactPhone.fill("+1 305 555 0231");
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);
});

/** "Type your full name" *is* the signature, so it must match the name booked. */
// story: WAIV-03
test("a waiver signed under someone else's name is refused, and the link stays signable", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  // The required name is stated on the field, so the rule is guidance before it is a refusal.
  await expect(page.getByText("As booked: Priya Sharma")).toBeVisible();

  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Someone Else Entirely");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  // Answer the medical questions, or this would test the wrong refusal.
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await page.getByRole("button", { name: "Sign waiver" }).click();

  await expect(
    page.getByText("doesn’t match the name on this booking", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: receiptCopy("capability.waiverReceived"), level: 1 }),
  ).not.toBeVisible();

  // The refusal is the field's own invalid state, never a banner, and the reader is carried to it
  // (the redirect's #anchor without JS, `FieldErrorFocus` with it).
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#waiver-error")).toHaveCount(0);
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toBeFocused();

  // A repeat of the same refusal must re-fire the focus move: the redirect carries a per-attempt nonce.
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).click();
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).not.toBeFocused();
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Someone Else Again");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expect(
    page.getByText("doesn’t match the name on this booking", { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toBeFocused();

  // The refusal re-renders server-side; everything else filled in must survive.
  await expect(page.getByLabel(receiptCopy("waiver.agreementCheckbox"))).toBeChecked();
  await expect(page.getByRole("radio", { name: "No", checked: true })).toHaveCount(
    await page.getByRole("radio", { name: "No" }).count(),
  );

  // The same link still signs, and different casing or spacing is not a different person.
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("priya  sharma");
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);
});

test("an incomplete sign submit is blocked client-side and focuses the missing field", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  // Leave the name blank: the browser's own validation blocks the submit before the server.
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  // Answer the medical questions, or this would test the wrong refusal.
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expect(page).toHaveURL(/\/ready\/[^/?]+\/waiver$/);
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toBeFocused();
});

/**
 * **A radio's focus ring is drawn on its answer pill, not round the dot**: an outline follows
 * `border-radius`, and a native radio's is 0. Asked of the browser, since a stylesheet-string test
 * once passed while the ring stayed square.
 */
test("a keyboard-focused medical answer rings its pill, not its dot", async ({ page }) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const radio = page.locator("#medical-questionnaire").getByRole("radio").first();
  await radio.waitFor();
  // From the keyboard, so `:focus-visible` is the browser's own verdict.
  await radio.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(radio).toBeFocused();

  const ring = await radio.evaluate((input) => {
    const label = input.closest("label");
    const own = getComputedStyle(input);
    const pill = label ? getComputedStyle(label) : null;
    return {
      focusVisible: input.matches(":focus-visible"),
      radioOutline: own.outlineStyle,
      labelOutline: pill?.outlineStyle ?? "no label",
      labelOutlineWidth: pill?.outlineWidth ?? "no label",
      labelRadius: pill?.borderTopLeftRadius ?? "no label",
    };
  });
  expect(ring.focusVisible).toBe(true);
  expect(ring.radioOutline).toBe("none");
  expect(ring.labelOutline).not.toBe("none");
  expect(ring.labelOutlineWidth).toBe("3px");
  expect(ring.labelRadius).not.toBe("0px");
});

// story: WAIV-05
test("a non-English visitor sees a notice that the waiver text itself stays in English", async ({
  page,
  workerBaseURL,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  // A fresh context with an explicit `locale` sends a real Accept-Language, which
  // `setExtraHTTPHeaders` cannot override for navigations. The shop's default is English, so the
  // notice follows the visitor.
  const visitorContext = await page
    .context()
    .browser()
    ?.newContext({ baseURL: workerBaseURL, locale: "es-ES" });
  if (!visitorContext) throw new Error("expected a browser to create a second context from");
  const visitorPage = makeActivitySafe(await visitorContext.newPage());
  await visitorPage.goto(`${new URL(page.url()).origin}${waiverHref}`);
  await expect(
    visitorPage
      .getByText(courtesyEsCopy, {
        exact: false,
      })
      .filter({ visible: true }),
  ).toBeVisible();
  await visitorContext.close();
});

// story: WAIV-04
test("saving a draft preserves partial conditional questionnaire answers", async ({ page }) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Adversarial Draft Diver");
  // "Save and finish later" is `formNoValidate` and accepts partial answers; completing still fails
  // closed.
  const noRadios = page.getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount - 1; i++) {
    await noRadios.nth(i).check();
  }
  await page.getByRole("button", { name: receiptCopy("waiver.saveForLater") }).click();
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();
  await expect(page.getByLabel(receiptCopy("waiver.typeFullName"))).toHaveValue(
    "Adversarial Draft Diver",
  );
  expect(await page.getByRole("radio", { name: "No", checked: true }).count()).toBe(
    questionCount - 1,
  );
});

/**
 * **A restored draft must not answer a Box the diver never opened**: an over-45 yes after reload
 * opens Box B, whose questions must be unanswered, not a stored `no` the diver never chose.
 */
// story: WAIV-04
test("a Box opened after a draft reload asks its questions rather than answering them", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Reopened Box Diver");
  const noRadios = page.getByRole("radio", { name: "No" });
  await noRadios.first().waitFor();
  // "No" throughout, including the over-45 question that opens Box B.
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount; i++) await noRadios.nth(i).check();
  await page.getByRole("button", { name: receiptCopy("waiver.saveForLater") }).click();
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();

  // Come back to the saved draft and correct the one answer.
  await page.goto(waiverHref ?? "/");
  const over45 = page.getByRole("group", { name: /over 45 years of age/i });
  await over45.getByRole("radio", { name: "Yes" }).check();

  // Scoped to the heading's parent: the questionnaire is itself a section, so a `has:` filter would
  // count the page-one answers as the Box's.
  const boxB = page.getByRole("heading", { name: /BOX B/ }).locator("xpath=..");
  await expect(boxB.getByRole("radio").first()).toBeVisible();
  await expect(boxB.getByRole("radio", { checked: true })).toHaveCount(0);
  // The Box has questions, so the count above is not zero for an empty scope.
  expect(await boxB.getByRole("radio").count()).toBeGreaterThan(0);
});

/**
 * **The waiver paces itself** (ADR 20260827-the-divers-thread): the rule is pinned in
 * `WaiverStepRail.test.tsx`; this proves the live count is wired to the diver's own radios, and never
 * reads 4 of 4 on a form still being filled in.
 */
test("the step rail paces the waiver and never reads 4 of 4 before it is signed", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const rail = page.getByTestId("waiver-step-rail");
  // Each step named in words beside a mark that differs by shape, readable without colour.
  for (const step of ["Release", "Medical", "Questions", "Sign"]) {
    await expect(rail.getByText(step, { exact: true })).toBeVisible();
  }
  await expect(rail).toContainText("0 of 4 done");
  // Not a navigator: nothing lets a diver tap past the release to the signature.
  await expect(rail.getByRole("link")).toHaveCount(0);

  const noRadios = page.getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  // Release settles on the first medical answer: it has no "I have read this" control of its own.
  await noRadios.first().check();
  await expect(rail).toContainText("1 of 4 done");

  for (let i = 1; i < questionCount; i++) {
    await noRadios.nth(i).check();
  }
  await expect(rail).toContainText("3 of 4 done");

  // A typed name and a ticked box are not a signature.
  await page.getByLabel(receiptCopy("waiver.typeFullName")).fill("Priya Sharma");
  await page.getByLabel(receiptCopy("waiver.agreementCheckbox")).check();
  await expect(rail).toContainText("3 of 4 done");

  // Saving is still a real submit, so a diver with no JavaScript keeps their answers.
  await expect(
    page.getByRole("button", { name: receiptCopy("waiver.saveForLater") }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // Signed, the thread's checklist ticks the step; the receipt is only for a release held for a physician.
  await expectSignedOnThread(page);
});

/**
 * **An honest yes re-opens the medical step**: "I am over 45" puts Box B's required questions on the
 * page, so Medical must not settle on the page-one ratio over a submit the server will refuse.
 */
test("a Box a diver's own yes opens keeps the rail's Medical step open", async ({ page }) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const rail = page.getByTestId("waiver-step-rail");
  // Scoped to the questionnaire: the insurance question has a "No" too.
  const noRadios = page.locator("#medical-questionnaire").getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const pageOneCount = await noRadios.count();
  for (let i = 0; i < pageOneCount; i++) {
    await noRadios.nth(i).check();
  }
  // The demo shop's questions are optional, but Questions waits until the diver reaches them.
  await expect(rail).toContainText("2 of 4 done");
  await page.locator("#shop-questions").scrollIntoViewIfNeeded();
  await expect(rail).toContainText("3 of 4 done");

  // One answer changed, and four required questions arrive with it.
  const over45 = page.getByRole("group", { name: /I am over 45 years of age/ });
  await over45.getByRole("radio", { name: "Yes" }).check();
  await expect(rail).toContainText("1 of 4 done");
  await expect(page.getByText(followUpsOpenCopy, { exact: false })).toBeVisible();
  // The counter keeps the page-one denominator: one that grows when you answer honestly punishes honesty.
  const counter = page.getByText(`${pageOneCount} of ${pageOneCount} answered`);
  await expect(counter).toBeVisible();

  // `filter({ has })` also matches the wrapping questionnaire section; the Box is the inner one.
  const boxB = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: /BOX B/ }) })
    .last();
  const boxNoRadios = boxB.getByRole("radio", { name: "No" });
  const boxCount = await boxNoRadios.count();
  expect(boxCount).toBeGreaterThan(0);
  for (let i = 0; i < boxCount; i++) {
    await boxNoRadios.nth(i).check();
  }
  await expect(rail).toContainText("3 of 4 done");
  await expect(counter).toBeVisible();
});

/**
 * The waiver page must never lay out wider than a phone. Pasted waiver text carries unbreakable runs
 * (underscores, URLs), which `whitespace-pre-wrap` alone does not break. Measured with
 * `overflow-x: clip` lifted, since the clip clamps `scrollWidth`.
 */
test("the waiver page fits a phone even with unbreakable text in the template", async ({
  page,
}) => {
  // The held send takes eight seconds (ADR 20260906-before-you-ask).
  test.setTimeout(60_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const link = await sendWaiverForFirstDiver(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(link);
  await expect(
    page.getByRole("heading", { name: receiptCopy("waiver.beforeDockTitle") }),
  ).toBeVisible();

  const layoutWidth = await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("[data-waiver-template-body]");
    if (!body) throw new Error("the waiver template body is not on the page");
    body.textContent = `Signature: ______________________________________________
See https://example.com/policies/liability-release-and-assumption-of-risk-2026-revision`;
    const previousOverflow = document.body.style.overflowX;
    document.body.style.overflowX = "visible";
    const width = document.documentElement.scrollWidth;
    document.body.style.overflowX = previousOverflow;
    return width;
  });

  expect(layoutWidth).toBe(390);
});
