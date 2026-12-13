import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import {
  expectSignedOnThread,
  HELD_SEND_TIMEOUT_MS,
  openFirstRosterRowWith,
  openRosterDetails,
  openTripFromBoard,
  openTripTab,
  rosterRow,
  sendWaiverForFirstDiver,
  waiverRequestLinkAfterSend,
} from "./helpers";

const yesReassuranceCopy = diverTranslator("en-US")("waiver.yesReassurance");
const errorMedicalCopy = diverTranslator("en-US")("waiver.errorMedical");
const errorContactPairCopy = diverTranslator("en-US")("waiver.errorContactPair");
const englishOnlyEsCopy = diverTranslator("es-ES")("waiver.englishOnlyNotice");
const followUpsOpenCopy = diverTranslator("en-US")("waiver.outcomeFollowUpsOpen");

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
  // The hold is the row's reason line, with its doors under it (Aaron,
  // 2026-10-06): no tinted panel restating it.
  await expect(diver.getByText(medicalReviewCopy)).toBeVisible();
  await expect(diver.getByRole("link", { name: "Record physician clearance" })).toBeVisible();
  await diver.getByRole("link", { name: "View signed record" }).click();
  // The signed release itself, on the diver's record: what they signed and
  // where its medical side stands.
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await expect(page.getByRole("heading", { name: "Signed waiver" })).toBeVisible();
  await expect(page.getByText("Waiting on a physician’s evaluation.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What they signed" })).toBeVisible();
});

// story: WAIV-01
test("one waiver button sends a resumable link and a medical yes surfaces follow-up", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, and the
  // explicit budget below covers the hold. No `test.slow()` beside it: the
  // later `test.setTimeout` replaces whatever slow() set, so the two never
  // composed (issue #1906).
  // Chains several sequential navigations and status-toast waits — same
  // aggregate-cost reasoning as the visual specs' test.setTimeout: legitimate
  // per-step cost under 2-worker CI load can sum past the default 15s test
  // budget even when no individual step is stuck.
  test.setTimeout(30_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  // The roster and its waiver control live on the Trip surface.
  await openTripTab(page, "Trip");
  const staffTripUrl = page.url();

  // Not `sendWaiverForFirstDiver()` like the tests below: this one asserts the
  // no-provider notice copy itself and keeps `diverSection` for the follow-up
  // assertions further down, so the send stays spelled out here.
  const diverSection = page.locator("#roster").filter({ visible: true });
  // The whole waiver is a single button; for an unsent diver it reads "Send
  // waiver". Exact, so it can't pick up a longer label on a neighbouring
  // control. e2e has no email provider configured, so the shared
  // WaiverSendControl always falls to its private link affordance here rather
  // than "Waiver sent to …".
  const firstUnsent = await openFirstRosterRowWith(page, "Send waiver");
  await firstUnsent.getByRole("button", { name: "Send waiver", exact: true }).click();
  const resultNotice = diverSection.getByRole("status");
  // The send holds eight seconds with Undo first (ADR 20260906-before-you-ask,
  // decision 2); the outcome is allowed the hold plus the send.
  await expect(resultNotice).toContainText("send email from this deployment yet", {
    timeout: HELD_SEND_TIMEOUT_MS,
  });
  const waiverHref = await waiverRequestLinkAfterSend(page, firstUnsent);

  await page.goto(waiverHref);
  await expect(page.getByRole("heading", { name: "A quick step before the dock" })).toBeVisible();
  // The trip this waiver is for is named on the page itself (task 42) — a
  // diver can verify what they're signing for instead of trusting a link
  // that only ever named the shop.
  await expect(page.getByText(/^Two-Tank Reef — Molasses & French · /)).toBeVisible();
  // The Sign step lives as long as the diver's readiness link and states no
  // expiry of its own (ADR 20261105-waiver-folds-into-the-thread).
  // A blank never overwrites a stored contact, so there is no way in the
  // product for a diver to say "there is nobody" — the hint says where to go
  // instead of leaving them guessing (#1399). This branch renders only when a
  // name *and* a phone are already on file, which the seeded roster carries.
  await expect(
    page.getByText(/Ask the shop if you need the contact taken off your record/),
  ).toBeVisible();
  // The footer's "need help" link goes to the shop's own contact channel, not
  // DiveDay's marketing homepage (a regression this page used to have).
  await expect(page.getByRole("link", { name: "Contact Blue Mantis Divers" })).toHaveAttribute(
    "href",
    "mailto:front.desk@mail.example",
  );
  await page.getByLabel("Type your full name").fill("Priya Sharma");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();

  // No question starts pre-answered — every one needs a conscious choice, so
  // even a mid-way "save and finish later" has to touch every radio group
  // before the browser's own `required` validation lets the form submit.
  // Answer every question "No" here; the saved draft prefills them the same
  // way on reload (below), so only the one question that flips to "Yes"
  // needs to be touched again.
  const noRadios = page.getByRole("radio", { name: "No" });
  // The questionnaire streams in after the shell (`instant = true`, ADR
  // 20260804-instant-navigation), and `count()` reads the DOM as it is —
  // the one locator call that never waits. Taken straight after `goto` it
  // returned 0 on CI (run 33582348021: no `check` call after the navigation
  // in the trace), the loop ran zero times and the rail read "0 of 3 done".
  // Waiting for the first radio is waiting for the thing under test.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount; i++) {
    await noRadios.nth(i).check();
  }
  await page.getByRole("button", { name: "Save and finish later" }).click();
  // Scoped by text, not just role: the sticky questionnaire-progress bar
  // (QuestionnaireProgress) is also `role="status"` on this page now, so a
  // bare role query is ambiguous — same `.filter({ hasText })` pattern used
  // elsewhere in the e2e suite (e.g. manifest.spec.ts, divers.spec.ts) when
  // more than one status region can be on screen at once.
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();
  await expect(page.getByLabel("Type your full name")).toHaveValue("Priya Sharma");
  // The draft's saved answers prefill on reload — nothing reverts to unanswered.
  await expect(noRadios.first()).toBeChecked();

  // Question 3 is one of the three direct physician-referral questions in the
  // 2026 RSTC form; its affirmative answer must become an explicit staff
  // follow-up item.
  const referralFieldset = page.locator("fieldset").filter({ visible: true }).nth(2);
  await referralFieldset.getByRole("radio", { name: "Yes" }).check();
  // Task 41: the reassurance line reveals right under that question the
  // moment "Yes" is picked — repeated at the point of anxiety, not just once
  // in the small print above the whole questionnaire. Every question renders
  // the same reassurance text (only the one under a checked "Yes" is
  // actually visible via CSS), so this is scoped to the one fieldset that
  // was just checked rather than matching all eight and hitting Playwright's
  // strict-mode ambiguity.
  await expect(referralFieldset.getByText(yesReassuranceCopy)).toBeVisible();
  const waiverUrl = page.url();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // A referred signer lands on the release's receipt, not the checklist
  // (`completeWaiverFromReady`), and the receipt leads back to the thread.
  const threadPath = new URL(waiverUrl).pathname.replace(/\/waiver$/, "");
  await expect(page.getByText(receiptCopy("waiver.signedBody"))).toBeVisible();
  await expect(page.locator(`a[href="${threadPath}"]`).first()).toBeVisible();

  // Revisiting the same waiver keeps the signed confirmation and referral.
  await page.goto(waiverUrl);
  // The completed state's EarnedMoment is this page's only heading — assert
  // the level explicitly so a regression back to <h2> (no <h1> on the page at
  // all) fails here instead of silently passing a level-agnostic query.
  await expect(page.getByRole("heading", { name: "Waiver received", level: 1 })).toBeVisible();
  await expect(page.getByText(receiptCopy("waiver.signedBody"))).toBeVisible();
  await expect(page.getByText(receiptCopy("waiver.medicalReferralNext"))).toBeVisible();
  await expect(page.getByRole("link", { name: "front.desk@mail.example" })).toHaveAttribute(
    "href",
    "mailto:front.desk@mail.example",
  );
  await expect(page.locator(`a[href="${threadPath}"]`).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your scheduled dive sites" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Molasses Reef" })).toBeVisible();
  // The rail closes at two, not three. This record is signed and its medical
  // side is open — a settled check beside "Medical" here is the product ticking
  // its own blocking state, three lines under the sentence saying a doctor must
  // confirm in writing (glossary, **Waiver / release**), and the diver who
  // reads the last thing on the page is the one who never chases the sign-off
  // and turns up at the dock unboardable.
  // Four steps, because the demo shop asks its own questions
  // (`seed/waiver-questions.ts`): Release, Questions and Sign settle; Medical
  // stays open.
  await expect(page.getByTestId("waiver-step-rail")).toContainText("3 of 4 done");

  // The page a referred diver hands their doctor (H-20261014-physician-form-for-referral, amended after the
  // layer r5-3 reviews): their name and the official form to print; the
  // answers wait behind their date of birth, which the page never prints.
  await page.getByRole("link", { name: "Take this to your doctor" }).click();
  await expect(
    page.getByRole("heading", { name: "Take this to your doctor", level: 1 }),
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
    await expect(page.getByLabel("Date of birth")).toBeHidden();
  } finally {
    await page.emulateMedia({ media: "screen" });
  }
  await page.getByLabel("Date of birth").fill("1900-01-01");
  await page.getByRole("button", { name: "Show my answers" }).click();
  await expect(page.getByText(/^That date doesn’t match the one/)).toBeVisible();
  await page.emulateMedia({ media: "print" });
  try {
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersLocked"), { exact: true }),
    ).toBeHidden();
    await expect(
      page.getByText(receiptCopy("waiver.doctor.answersPrintOmitted"), { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Date of birth")).toBeHidden();
  } finally {
    await page.emulateMedia({ media: "screen" });
  }

  await expect(page.getByText("Question 3")).toHaveCount(0);
  // The signed form comes back here, to the shop's staff only (#2797).
  await expect(page.getByText(/^Send a photo or PDF of the signed form here/)).toBeVisible();
  await expect(page.getByLabel(/signed form/i).first()).toBeAttached();

  // Back on the roster, the single button now reports the completed-but-flagged
  // state, and the medical answer is spelled out for staff follow-up.
  await page.goto(staffTripUrl);
  await openRosterDetails(await rosterRow(page, "Priya Sharma"));
  await expect(diverSection.getByText(medicalReviewCopy)).toBeVisible();

  // The reason line's door opens the signed release itself (Aaron,
  // 2026-10-06: "you actually can't even view the signed record!"): every
  // question the diver was asked, with the yes they gave standing out.
  await diverSection.getByRole("link", { name: "View signed record" }).click();
  await page.waitForURL(/\/divers\/[^/]+\/waivers\/[^/]+$/);
  await expect(page.getByRole("heading", { name: "Signed waiver" })).toBeVisible();
  const flagged = page
    .getByRole("listitem")
    .filter({ hasText: "I struggle to perform moderate exercise" });
  await expect(flagged).toContainText("Yes");
  await expect(page.getByText("Waiting on a physician’s evaluation.")).toBeVisible();
  // The rest of the questionnaire is read on purpose (issue #2157): at rest
  // only the flagged prompt is on the page, and "Show answers" puts the
  // reader on the diver's trail before every answer arrives.
  const answers = page.getByRole("listitem").filter({ hasText: /No$/ });
  await expect(answers).toHaveCount(0);
  await page.getByRole("button", { name: "Show answers" }).click();
  await expect(answers.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Show answers" })).toHaveCount(0);
});

// story: WAIV-02
test("the medical questionnaire refuses to complete with an unanswered question, even past client validation", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel("Type your full name").fill("Adversarial Diver");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  // Answer every question except the last one. The questionnaire's own
  // radios: the demo shop's insurance question has a "No" too.
  const noRadios = page.locator("#medical-questionnaire").getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount - 1; i++) {
    await noRadios.nth(i).check();
  }
  // The browser's own `required` validation would already block this; strip
  // it to prove the *server* — not just client-side convenience — refuses to
  // complete the waiver with a question unanswered, rather than silently
  // treating it as a "No" nobody actually chose.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('input[type="radio"]')) {
      el.removeAttribute("required");
    }
  });
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // The server redirects with an error notice — the completed state never
  // renders, and no default answer was silently accepted for the diver.
  await expect(page.getByText(errorMedicalCopy)).toBeVisible();
  // The notice also links back to the questionnaire it names as incomplete.
  await expect(page.getByRole("link", { name: "Jump to that field" })).toHaveAttribute(
    "href",
    "#medical-questionnaire",
  );
  await expect(page.getByRole("heading", { name: "Waiver received", level: 1 })).not.toBeVisible();
});

/**
 * **The half-edited contact**, driven the way a diver meets it: type a new name
 * over a number you know is wrong, and sign. The rule this exercises, and the
 * splice it exists to stop, are written out over `EmergencyContactSubmission`
 * in `src/lib/messages/contact.ts`.
 */
// story: WAIV-02
test("a contact with one box filled and the other cleared is refused, not spliced", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const contactName = page.getByLabel("Contact name");
  const contactPhone = page.getByLabel("Contact phone");
  await contactName.waitFor();
  // Whatever the shop already holds — the assertion below is that this
  // survives the refusal untouched, whether it is a pair or nothing at all.
  const nameOnFile = await contactName.inputValue();

  await page.getByLabel("Type your full name").fill("Priya Sharma");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await contactName.fill("Someone Else");
  await contactPhone.fill("");
  await page.getByRole("button", { name: "Sign waiver" }).click();

  // Refused on the box the diver emptied, in the same shape as every other
  // refusal here: the words beside the control, the reader carried to it, no
  // page banner. The sentence says nothing changed, because the boxes below it
  // are back to whatever the shop holds — the contact is not part of the draft
  // this page saves, so the refusal restores rather than re-shows.
  await expect(page.getByText(errorContactPairCopy)).toBeVisible();
  await expect(contactPhone).toHaveAttribute("aria-invalid", "true");
  await expect(contactPhone).toBeFocused();
  await expect(page.getByRole("heading", { name: "Waiver received", level: 1 })).not.toBeVisible();
  // Nothing was written: the box reads what the shop had before the attempt,
  // not the name the diver typed over it.
  await expect(contactName).toHaveValue(nameOnFile);

  // Both boxes filled, and the release signs.
  await contactName.fill("Asha Sharma");
  await contactPhone.fill("+1 305 555 0231");
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);
});

/**
 * "Type your full name" *is* the signature — it used to accept any two
 * characters, so a release could be executed under a name that was nobody's
 * and still read as signed on the manifest.
 */
// story: WAIV-03
test("a waiver signed under someone else's name is refused, and the link stays signable", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  // The name the release has to be signed under is stated on the field, so the
  // rule is guidance before it is ever a refusal.
  await expect(page.getByText("As booked: Priya Sharma")).toBeVisible();

  await page.getByLabel("Type your full name").fill("Someone Else Entirely");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  // The medical questions are the form's substance: a run that ticked none of
  // them and submitted anyway would be testing the wrong refusal.
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await page.getByRole("button", { name: "Sign waiver" }).click();

  await expect(
    page.getByText("doesn’t match the name on this booking", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Waiver received", level: 1 })).not.toBeVisible();

  // The refusal renders *on the field it names* — wired as the control's own
  // invalid state — and never as a page banner; the reader is carried to it
  // (the redirect's #anchor for a JS-less browser, `FieldErrorFocus` with
  // JavaScript, which also puts the cursor there).
  await expect(page.getByLabel("Type your full name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#waiver-error")).toHaveCount(0);
  await expect(page.getByLabel("Type your full name")).toBeFocused();

  // A *repeat* of the identical refusal must re-fire that focus move — the
  // redirect carries a per-attempt nonce precisely so the second attempt
  // remounts the focus effect instead of rendering an unchanged tree.
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").click();
  await expect(page.getByLabel("Type your full name")).not.toBeFocused();
  await page.getByLabel("Type your full name").fill("Someone Else Again");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expect(
    page.getByText("doesn’t match the name on this booking", { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel("Type your full name")).toBeFocused();

  // The refusal redirects back to this same page and re-renders it from
  // scratch server-side — everything the diver had already filled in must
  // survive that round trip, not just the mismatched name.
  await expect(
    page.getByLabel("I have read this waiver, understand it, and agree to it."),
  ).toBeChecked();
  await expect(page.getByRole("radio", { name: "No", checked: true })).toHaveCount(
    await page.getByRole("radio", { name: "No" }).count(),
  );

  // Refused before the record was touched: the same link still signs, and a
  // middle initial or different casing is not treated as a different person.
  await page.getByLabel("Type your full name").fill("priya  sharma");
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expectSignedOnThread(page);
});

test("an incomplete sign submit is blocked client-side and focuses the missing field", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  // Answer every medical question and check the agreement box, but leave the
  // signature name blank — the browser's own `required`/`minLength`
  // validation should block the submit before it ever reaches the server.
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  // The medical questions are the form's substance: a run that ticked none of
  // them and submitted anyway would be testing the wrong refusal.
  const medicalNo = page.getByRole("radio", { name: "No" });
  await expect(medicalNo).not.toHaveCount(0);
  for (const radio of await medicalNo.all()) {
    await radio.check();
  }
  await page.getByRole("button", { name: "Sign waiver" }).click();
  await expect(page).toHaveURL(/\/ready\/[^/?]+\/waiver$/);
  await expect(page.getByLabel("Type your full name")).toBeFocused();
});

/**
 * **A radio's focus ring is drawn on its answer pill, not round the dot.**
 * An outline follows `border-radius`, and a native radio's is 0 however it is
 * asked for (Preflight's `input { border-radius: 0 }`, and Chromium resetting
 * an `appearance: auto` radio's border), so the global ring was a square round
 * a 16px circle (#2007). The ring moved to the label every radio sits in. A
 * stylesheet-string test once passed while the ring stayed square, so this asks
 * the browser what it paints.
 */
test("a keyboard-focused medical answer rings its pill, not its dot", async ({ page }) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const radio = page.locator("#medical-questionnaire").getByRole("radio").first();
  await radio.waitFor();
  // From the keyboard, so `:focus-visible` is the browser's own verdict: back
  // out of the group and Tab into it, which lands on its first answer while
  // none is checked.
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
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  // The waiver link is a bearer-token page a diver opens on their own device,
  // unauthenticated and with their own device's locale — a fresh context with
  // an explicit `locale` sends the real Accept-Language header a browser would
  // (unlike page.setExtraHTTPHeaders, which Chromium doesn't let override its
  // own negotiated Accept-Language for navigation requests). The demo shop's
  // own default is English, so this proves the notice follows the visitor,
  // not the shop.
  const visitorContext = await page
    .context()
    .browser()
    ?.newContext({ baseURL: workerBaseURL, locale: "es-ES" });
  if (!visitorContext) throw new Error("expected a browser to create a second context from");
  const visitorPage = makeActivitySafe(await visitorContext.newPage());
  await visitorPage.goto(`${new URL(page.url()).origin}${waiverHref}`);
  await expect(
    visitorPage
      .getByText(englishOnlyEsCopy, {
        exact: false,
      })
      .filter({ visible: true }),
  ).toBeVisible();
  await visitorContext.close();
});

// story: WAIV-04
test("saving a draft preserves partial conditional questionnaire answers", async ({ page }) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel("Type your full name").fill("Adversarial Draft Diver");
  // Answer every question except the last one. "Save and finish later" carries
  // `formNoValidate` and intentionally accepts partial answers, while the
  // complete action still fails closed until the remaining question is set.
  const noRadios = page.getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount - 1; i++) {
    await noRadios.nth(i).check();
  }
  await page.getByRole("button", { name: "Save and finish later" }).click();
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();
  await expect(page.getByLabel("Type your full name")).toHaveValue("Adversarial Draft Diver");
  expect(await page.getByRole("radio", { name: "No", checked: true }).count()).toBe(
    questionCount - 1,
  );
});

/**
 * **A restored draft must not answer a Box the diver never opened** — issue
 * #1135, and the half a unit test cannot reach on its own.
 *
 * The path is entirely ordinary: a diver answers the page-one list, saves (or
 * mistypes their name and gets refused, which saves the same draft), comes
 * back, and honestly changes "I am over 45" to yes. Before this, every draft
 * carried an explicit `no` for all thirty-three Box children — the form reader
 * wrote one for every child of every *unanswered* parent — so Box B opened with
 * its four cardiac questions already answered, the rail read the medical step
 * done, and the next thing the diver did was sign.
 *
 * The existing draft test above walks straight past it: no Box is open on
 * reload, so the phantom answers are never rendered and never counted.
 */
// story: WAIV-04
test("a Box opened after a draft reload asks its questions rather than answering them", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  await page.getByLabel("Type your full name").fill("Reopened Box Diver");
  const noRadios = page.getByRole("radio", { name: "No" });
  await noRadios.first().waitFor();
  // The whole page-one list, "no" throughout — including the over-45 question,
  // which is the one that opens Box B.
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount; i++) await noRadios.nth(i).check();
  await page.getByRole("button", { name: "Save and finish later" }).click();
  await expect(page.getByRole("status").filter({ hasText: "progress is saved" })).toBeVisible();

  // Come back to the saved draft and correct the one answer.
  await page.goto(waiverHref ?? "/");
  const over45 = page.getByRole("group", { name: /over 45 years of age/i });
  await over45.getByRole("radio", { name: "Yes" }).check();

  // Box B is on the page, and every one of its questions is unanswered.
  //
  // Scoped to the heading's own parent rather than to `section` + a `has:`
  // filter: the questionnaire is itself inside a section, so the filter matches
  // that ancestor too and the ten page-one answers count as the Box's.
  const boxB = page.getByRole("heading", { name: /BOX B/ }).locator("xpath=..");
  await expect(boxB.getByRole("radio").first()).toBeVisible();
  await expect(boxB.getByRole("radio", { checked: true })).toHaveCount(0);
  // And the Box genuinely has questions in it, so the count above is not zero
  // because the scope came back empty.
  expect(await boxB.getByRole("radio").count()).toBeGreaterThan(0);
});

/**
 * **The waiver paces itself** — ADR 20260827-the-divers-thread, decision 5.
 *
 * The counting rule, walked end to end on the real page: fresh draft 0 of 4,
 * any medical answer 1 of 4, all answered 3 of 4 (the demo shop's own
 * questions are all optional, so their step settles with Medical), and never 4
 * of 4 on a form still being filled in. The rule itself is pinned without a
 * browser in `src/app/(token)/waivers/[token]/WaiverStepRail.test.tsx`; what only this
 * can prove is that the live count is wired to the diver's own radios.
 */
test("the step rail paces the waiver and never reads 4 of 4 before it is signed", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const rail = page.getByTestId("waiver-step-rail");
  // Release · Medical · Questions · Sign, each named in words beside a mark
  // that differs by shape as well as ink — the rail is readable with no colour
  // perception. Questions is there because the demo shop asks its own.
  for (const step of ["Release", "Medical", "Questions", "Sign"]) {
    await expect(rail.getByText(step, { exact: true })).toBeVisible();
  }
  await expect(rail).toContainText("0 of 4 done");
  // Not a navigator on first pass: nothing here lets a diver tap past the
  // release to the signature.
  await expect(rail.getByRole("link")).toHaveCount(0);

  const noRadios = page.getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  // Release settles on the first medical answer, and only then: the release has
  // no "I have read this" control of its own — presenting the full text is what
  // typed consent means here — so moving into the questions is the evidence.
  await noRadios.first().check();
  await expect(rail).toContainText("1 of 4 done");

  for (let i = 1; i < questionCount; i++) {
    await noRadios.nth(i).check();
  }
  await expect(rail).toContainText("3 of 4 done");

  // And it stops there. A typed name and a ticked box are not a signature, so
  // the page a diver is still filling in can never read 4 of 4.
  await page.getByLabel("Type your full name").fill("Priya Sharma");
  await page.getByLabel("I have read this waiver, understand it, and agree to it.").check();
  await expect(rail).toContainText("3 of 4 done");

  // One primary. Saving is still a real submit on the same form — the
  // affordance demoted to a text link, the mechanism did not — so a diver with
  // no JavaScript keeps the answers they came back to finish.
  await expect(page.getByRole("button", { name: "Save and finish later" })).toBeVisible();
  await page.getByRole("button", { name: "Sign waiver" }).click();
  // Signed, the thread's checklist ticks the step: the release's own receipt,
  // and its 4 of 4, are drawn only for a release held for a physician.
  await expectSignedOnThread(page);
});

/**
 * **An honest yes re-opens the medical step** — the case the rail spec above
 * misses by construction, because answering "No" to everything opens no Box at
 * all, and the 2026-08-28 review found it.
 *
 * "I am over 45 years of age" is the most ordinary yes on a dive boat and it
 * puts Box B's four required questions on the page. The page-one list is
 * complete at that moment and the *form* is not, so a rail that settled Medical
 * on the ratio alone would tick the section done directly above the outcome
 * line saying "answer those and you're done" — and over a submit the server is
 * about to refuse, which is the one path that can lose a diver's answers.
 */
test("a Box a diver's own yes opens keeps the rail's Medical step open", async ({ page }) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const waiverHref = await sendWaiverForFirstDiver(page);

  await page.goto(waiverHref ?? "/");
  const rail = page.getByTestId("waiver-step-rail");
  // The questionnaire's own radios: the demo shop's insurance question has a
  // "No" too, and the counter below counts page one alone.
  const noRadios = page.locator("#medical-questionnaire").getByRole("radio", { name: "No" });
  // Same wait as the first test above: the questionnaire streams in after `goto` resolves.
  await noRadios.first().waitFor();
  const pageOneCount = await noRadios.count();
  for (let i = 0; i < pageOneCount; i++) {
    await noRadios.nth(i).check();
  }
  // The demo shop's own questions are all optional, but Questions waits until
  // the diver has reached them (dive-domain review 2, S7).
  await expect(rail).toContainText("2 of 4 done");
  await page.locator("#shop-questions").scrollIntoViewIfNeeded();
  await expect(rail).toContainText("3 of 4 done");

  // One answer changed, and four required questions arrive with it.
  const over45 = page.getByRole("group", { name: /I am over 45 years of age/ });
  await over45.getByRole("radio", { name: "Yes" }).check();
  await expect(rail).toContainText("1 of 4 done");
  await expect(page.getByText(followUpsOpenCopy, { exact: false })).toBeVisible();
  // The *counter* keeps the page-one denominator through all of it: one that
  // grows when you answer honestly punishes honesty, and it was the settle
  // mark, not the ratio, that owed the diver an answer here.
  const counter = page.getByText(`${pageOneCount} of ${pageOneCount} answered`);
  await expect(counter).toBeVisible();

  // The Box is the section its heading opens. `filter({ has })` also matches
  // the questionnaire section wrapping it, and the Box is the inner of the two.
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
 * The waiver is signed on a phone, on a dock, from a text message — so the page
 * must never lay itself out wider than the screen it arrives on.
 *
 * The one thing on it that can is the shop's own waiver text, which is pasted
 * in from a PDF or a word processor and routinely carries runs no line break
 * can fall inside: a signature rule of underscores, a policy URL, a long
 * insurer name. `whitespace-pre-wrap` only breaks at whitespace, so before
 * `wrap-anywhere` one of those laid the page out at 455px against a 390px
 * viewport. `body { overflow-x: clip }` hides the sideways scroll but not the
 * widened layout viewport, which is what a diver sees as empty space beside the
 * page — and it is also why this measures with the clip lifted, since the clip
 * clamps `scrollWidth` and would report the bug as fixed.
 */
test("the waiver page fits a phone even with unbreakable text in the template", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, and the
  // explicit budget below covers the hold. No `test.slow()` beside it: the
  // later `test.setTimeout` replaces whatever slow() set, so the two never
  // composed (issue #1906).
  test.setTimeout(60_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, TRIP);
  await openTripTab(page, "Trip");
  const link = await sendWaiverForFirstDiver(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "A quick step before the dock" })).toBeVisible();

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
