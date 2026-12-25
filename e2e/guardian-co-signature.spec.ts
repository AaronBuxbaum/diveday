import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  choosePartySize,
  counterPath,
  daysFromNow,
  openDiverFileGroup,
  openNamedScheduleTrip,
  openThreadStep,
  signOut,
} from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { createTrip } from "./trip-page-helpers";
import { openCopiedWaiverLink, openPaperWaiverForm, waiverLinkFromToast } from "./waiver-helpers";

const staff = staffTranslator("en-US");

const guardianNameIsDiverCopy = diverTranslator("en-US")("waiver.errorGuardianNameIsDiver");
const waiverGuardianNameCopy = staffTranslator("en-US")("divers.notices.waiverGuardianName");

const under18HintCopy = diverTranslator("en-US")("party.under18Hint");

const diverText = diverTranslator("en-US");

/**
 * **A minor's release is signed twice** (ADR 20260907-guardian-co-signature).
 *
 * The whole flow, in the order a shop meets it: a date of birth goes on a
 * diver's record, the release link they are sent asks for a parent as well,
 * signing it alone is refused by the *server* and not merely by the browser,
 * and once both signatures are on it the record says who co-signed.
 *
 * Its own diver, minted per run, rather than the seeded thirteen-year-old:
 * hers is already co-signed (`DEMO_GUARDIANS` in `src/db/seed/bookings.ts`, so
 * the demo boat shows the co-signature rather than a permanent blocker), and a
 * spec that unpicked that would be changing the fixture every other spec on the
 * shared shop reads.
 */
const SHOP = DEMO_SHOP_SLUG;

signedInAsOwner();

// story: GUARD-01
test("a minor's release asks for a parent, refuses without one, and names who co-signed", async ({
  page,
}) => {
  // End-to-end minor onboarding and waiver execution: creates a diver, edits
  // their DOB to 13, retrieves their signed waiver link, completes the full
  // questionnaire, exercises two separate guardian refusals (empty required
  // fields and self-guardian), submits the co-signature, and verifies the
  // record in the staff view. Measured at 16.2s under runner load against
  // the 15s default (run #39457126701; 14.0s on green shard run #39450503597).
  test.setTimeout(30_000);
  const stamp = Date.now();
  const diver = `Minor E2E Diver ${stamp}`;

  await page.goto(`/shop/${SHOP}/divers?add=1`);
  await page.getByLabel(staff("divers.header.fullNameLabel")).fill(diver);
  await page.getByLabel(staff("divers.header.emailLabel")).fill(`minor-${stamp}@example.com`);
  await page.getByRole("button", { name: "Add diver" }).click();
  await page.waitForURL(new RegExp(`/shop/${SHOP}/divers/[0-9a-f-]{36}`));
  const record = new URL(page.url()).pathname;

  // Thirteen. `?edit=1` names the disclosure the date of birth lives behind
  // rather than relying on where a freshly-added record happens to land.
  await page.goto(`${record}?edit=1`);
  await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill(daysFromNow(-365 * 13));
  await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));

  // Back to the record's own URL first: the save lands on a `?notice=`, and its
  // banner is a second `role="status"` beside the copy toast that
  // `waiverLinkFromToast` reads.
  await page.goto(record);
  // An unsigned release opens its group onto the ways to get it signed;
  // `openDiverFileGroup` only opens a door that is shut.
  await openDiverFileGroup(page, "Waiver");
  await page.getByRole("button", { name: staff("shared.waiverSend.copyLink") }).click();
  // A minor's release with no seat waits on the desk's word that a parent is
  // at the counter (#4019).
  await expect(page.getByRole("status")).toHaveText(staff("shared.waiverSend.guardianCheck"));
  await page.getByRole("button", { name: staff("shared.waiverSend.guardianConfirm") }).click();
  await openCopiedWaiverLink(page, await waiverLinkFromToast(page));

  // The section the rule adds, and the one thing about it that is not a field:
  // the page's single Sign button now belongs to the guardian's card, so
  // nobody signs above a section they have not read.
  await expect(
    page.getByRole("heading", { name: diverText("waiver.guardianHeading") }),
  ).toBeVisible();
  await expect(page.getByText(`${diver} is under 18`)).toBeVisible();

  await page.getByLabel(diverText("waiver.typeFullName")).fill(diver);
  await page.getByLabel(diverText("waiver.agreementCheckbox")).check();
  const noRadios = page.getByRole("radio", { name: diverText("waiver.answerNo") });
  await noRadios.first().waitFor();
  const questionCount = await noRadios.count();
  for (let i = 0; i < questionCount; i++) {
    await noRadios.nth(i).check();
  }

  // **Adversarial.** The guardian's controls carry `required`, so a browser
  // blocks an empty submit on its own. Strip that and the *server* still has to
  // refuse — a signed release is the document, and client convenience is not
  // what stands between a twelve-year-old and one they gave alone.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll(
      '[name="guardianName"], [name="guardianEmail"], [name="guardianRelationship"], [name="guardianAcknowledged"]',
    )) {
      el.removeAttribute("required");
    }
  });
  await page.getByRole("button", { name: diverText("waiver.signButton") }).click();
  await expect(page.getByText(diverText("waiver.errorGuardianName"))).toBeVisible();
  // And the link survives the refusal: a family that missed the section is not
  // sent back to the shop for a new one.
  await expect(
    page.getByRole("heading", { name: diverText("waiver.guardianHeading") }),
  ).toBeVisible();

  // The one refusal a browser can never make: the diver typing their own name
  // as their own guardian. One signature in two hats.
  await page.getByLabel(diverText("waiver.guardianName")).fill(diver);
  await page.getByLabel(diverText("waiver.guardianEmail")).fill(`parent-${stamp}@example.com`);
  await page.getByLabel(`Relationship to ${diver}`).selectOption("parent");
  await page.getByLabel("I am this diver’s parent or legal guardian", { exact: false }).check();
  await page.getByRole("button", { name: diverText("waiver.signButton") }).click();
  await expect(page.getByText(guardianNameIsDiverCopy)).toBeVisible();

  // Signed by both, and the page settles exactly as an adult's does. No
  // `/ready` hand-off here: this diver holds no seat, so the thread has no
  // next step to send them to.
  //
  // **With the address cleared** (issue #1453): the guardian's email is
  // optional, and the release a family with none gives is a release. The
  // browser used to refuse this submit on its own `required`; the server used
  // to refuse it after that.
  await page.getByLabel(diverText("waiver.guardianName")).fill(`Jordan Guardian ${stamp}`);
  await page.getByLabel(diverText("waiver.guardianEmail")).fill("");
  await page.getByRole("button", { name: diverText("waiver.signButton") }).click();
  await expect(
    page.getByRole("heading", { name: diverText("waiver.counterSigned") }),
  ).toBeVisible();

  // What staff read back: not "Signed" and a date, but who signed it with them.
  await page.goto(record);
  // A current waiver is a plain row: the standing, its date, and who signed it
  // with them are all on the one line.
  const waiverGroup = page.getByRole("region", { name: "Waiver", exact: true });
  await expect(waiverGroup).toContainText(/Good until/);
  await expect(waiverGroup).toContainText(`Co-signed by Jordan Guardian ${stamp} (parent)`);
});

/**
 * **The namesake family, on paper, at the counter** (issue #1573, owner
 * decision 2026-09-10; ADR 20260907-guardian-co-signature, decision 10).
 *
 * A parent whose ID reads exactly like their child's is refused on both paths
 * and has been since the co-signature shipped — which left a family standing
 * at a counter with a signed form the shop could not record. The paper path
 * now has one way through, and this walks it end to end from the surface a
 * staffer actually meets it on: the refusal, the confirmation it now offers,
 * and the record that comes out the other side saying who co-signed.
 *
 * **At the counter rather than on the diver record**, because the confirmation
 * says in the first person that the staffer watched two people sign, and the
 * counter is a door a diver is standing at. The diver record is the absentee
 * case by design, and the second half of this test pins that it offers no way
 * through (`dive-domain-expert`, issue #1453).
 *
 * The online half of the same rule does **not** move, and the test above pins
 * that: a guardian typing the diver's own name into `/waivers/[token]` is
 * still refused, because online the shop has no evidence a second person is
 * in the room. `src/db/waivers/waivers.test.ts` holds the adversarial version.
 */
// story: GUARD-04
test("a namesake parent can co-sign on paper, on the staffer's own attestation", async ({
  page,
  request,
}) => {
  // The demo shop has a blocked adult and a co-signed minor and nobody who is
  // both, so the one row this flow needs is seeded rather than built: Lena
  // Fischer, thirteen, with her release taken back out from under her. The
  // seat comes back by id because the queue addresses its departure that way.
  const seeded = await seedFacts(request, ["troublePanels", "blockedMinor"]);
  const blockedMinor = factValue(seeded, "blockedMinor");

  // Straight to her departure's Trip page — the counter while its arrivals
  // are open — which puts her row on screen in one render and keeps it there.
  // The paper form is the roster row's own, behind the row's disclosure.
  await page.goto(counterPath(SHOP, blockedMinor.tripId));
  const row = await rosterRow(page, "Lena Fischer");
  await expect(
    row.getByRole("region", {
      name: staffTranslator("en-US")("trips.folio.beforeBoarding"),
      exact: true,
    }),
  ).toBeVisible();

  const fillPaperForm = async () => {
    await row
      .getByLabel("I have this diver’s signed release on file", { exact: false })
      .filter({ visible: true })
      .check();
    await row.getByLabel(staff("shared.paperWaiver.guardianNameLabel")).fill("Lena Fischer");
    await row
      .getByLabel(staff("shared.paperWaiver.guardianRelationshipLabel"))
      .selectOption("parent");
  };

  await openRosterDetails(row);
  await openPaperWaiverForm(row);
  // **A minor's attestation names who answered the health questions** (issue
  // #1668). The adult sentence stops at "no answer needs physician sign-off",
  // and on a minor's record that was the only medical assertion there was —
  // saying the staffer read the questionnaire and nothing about who filled it
  // in. The online consent has named the questions since #1452; this is the
  // paper path saying the same thing. That the adult sentence is *unchanged*
  // is pinned in `PaperWaiverControl.test.tsx`; the other specs that open this
  // form match its opening clause loosely, which both sentences share.
  await expect(
    row
      .getByText(staffTranslator("en-US")("shared.paperWaiver.medicalAttestationMinorLabel"))
      .first(),
  ).toBeVisible();
  await fillPaperForm();
  // **The refusal is still the default.** Nothing about this submission says
  // the staffer watched two people sign, so the shop is told what happened and
  // the release is not recorded.
  await row.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }).click();
  await expect(row.getByText("The co-signer’s name is the diver’s own")).toBeVisible();

  // **And nothing the staffer typed was thrown away** (issue #1674). The
  // refusal used to redirect with a `?notice=`, which remounted these boxes
  // empty — so reaching the one new tick began by retyping the medical
  // attestation, the co-signer's name and the relationship, at a wet counter
  // with a family waiting. This is the surface where it bit hardest, because
  // the tick below appears only on this second pass.
  await expect(
    row
      .getByLabel("I have this diver’s signed release on file", { exact: false })
      .filter({ visible: true }),
  ).toBeChecked();
  await expect(row.getByLabel(staff("shared.paperWaiver.guardianNameLabel"))).toHaveValue(
    "Lena Fischer",
  );
  await expect(row.getByLabel(staff("shared.paperWaiver.guardianRelationshipLabel"))).toHaveValue(
    "parent",
  );

  // And the way through, which only this refusal draws: the form comes back
  // open, carrying the staffer's own assertion about what they saw. One tick
  // and one tap — nothing is retyped, which is the whole of #1674, and the
  // recording below would be refused on the browser's own `required` if the
  // relationship had not survived.
  const namesake = row.getByLabel("This co-signer and this diver have the same name", {
    exact: false,
  });
  await expect(namesake).toBeVisible();
  await namesake.check();
  await row.getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") }).click();

  // The blocker is genuinely gone rather than hidden: the same immutable
  // record a self-service signature produces, so the desk offers the act it
  // was holding back.
  await expect(row.getByRole("button", { name: "Check in Lena Fischer" })).toBeVisible();
});

/**
 * **The diver record offers no way through the same refusal**, and that is the
 * point rather than an omission.
 *
 * That door is the absentee case — the family phoned ahead, or handed a
 * release over months before they booked — and the confirmation next door
 * asserts that the staffer watched two people sign. Offering it to somebody
 * reading a scanned PDF in February asks them to attest to a thing nobody
 * witnessed, and `in_person_attested_namesake` exists to tell a regulator that
 * somebody did (`dive-domain-expert`, issue #1453).
 *
 * Driven by the notice in the URL rather than by a submit, because `?notice=`
 * is exactly the untrusted input a staffer could reach this state with by
 * hand: if the checkbox is drawn for anyone, it is drawn here.
 */
// story: GUARD-05
test("the diver record refuses a namesake co-signer and offers no tick", async ({ page }) => {
  const stamp = Date.now();
  const diver = `Namesake E2E Diver ${stamp}`;

  await page.goto(`/shop/${SHOP}/divers?add=1`);
  await page.getByLabel(staff("divers.header.fullNameLabel")).fill(diver);
  await page.getByLabel("Email").fill(`namesake-${stamp}@example.com`);
  await page.getByRole("button", { name: "Add diver" }).click();
  await page.waitForURL(new RegExp(`/shop/${SHOP}/divers/[0-9a-f-]{36}`));
  const record = new URL(page.url()).pathname;

  await page.goto(`${record}?edit=1`);
  await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill(daysFromNow(-365 * 13));
  await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));

  const waiverCard = page.getByRole("region", { name: "Waiver" });
  await page.goto(record);
  await openDiverFileGroup(page, "Waiver");
  await openPaperWaiverForm(waiverCard);
  await page.getByLabel("I have this diver’s signed release on file", { exact: false }).check();
  await page.getByLabel(staff("shared.paperWaiver.guardianNameLabel")).fill(diver);
  await page
    .getByLabel(staff("shared.paperWaiver.guardianRelationshipLabel"))
    .selectOption("parent");
  await page
    .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
    .click();

  // Refused, and told where the confirmation lives instead of being offered one
  // here. The form is still standing with what was typed in it (issue #1674) —
  // this door loses nothing either, it just has no way through.
  await expect(page.getByText("The co-signer’s name is the diver’s own")).toBeVisible();
  await expect(page.getByText(waiverGuardianNameCopy)).toBeVisible();
  await expect(page.getByLabel(staff("shared.paperWaiver.guardianNameLabel"))).toHaveValue(diver);
  await expect(page.getByLabel(staff("shared.paperWaiver.guardianRelationshipLabel"))).toHaveValue(
    "parent",
  );
  await expect(
    page.getByLabel("I have this diver’s signed release on file", { exact: false }),
  ).toBeChecked();
  await expect(
    page.getByLabel("This co-signer and this diver have the same name", { exact: false }),
  ).toHaveCount(0);
});

/**
 * **"Under 18" on the public party form** (H-20261013-under-18-on-party, 2026-10-13). The form asks
 * nobody a date of birth, so before this box a child booked online signed her
 * release alone. Ticked, the seat asks for a parent on the same release page a
 * known minor's does.
 */
// story: GUARD-02
test("a seat booked as under 18 asks for a parent on its release", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const title = `Under 18 Run ${stamp}`;
  const diver = `Teen E2E Diver ${stamp}`;
  await createTrip(page, {
    title,
    date: daysFromNow(6),
    departsAt: "08:00",
    returnsAt: "11:00",
    capacity: 6,
  });
  await signOut(page);

  await page.goto(`/s/${SHOP}`, { waitUntil: "domcontentloaded" });
  await openNamedScheduleTrip(page, title);
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill(diver);
  await page.getByLabel("Email", { exact: true }).fill(`teen-${stamp}@example.com`);
  await page.getByRole("checkbox", { name: /^Under 18/ }).check();
  await expect(page.getByText(under18HintCopy)).toBeVisible();
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);

  const sign = await openThreadStep(page, "sign");
  await sign.getByRole("button", { name: diverText("waiver.independentTitle") }).click();
  await expect(
    page.getByRole("heading", { name: diverText("waiver.guardianHeading") }),
  ).toBeVisible();
  await expect(page.getByText(`${diver} is under 18`)).toBeVisible();
});

/**
 * **A parent signs a child's release from their own page** (H-20261014-parent-signs-minor-release, ADR
 * 20261014-parent-signs-minor-release). Mia is booked "Under 18" with no
 * email of her own, so nothing reaches anyone for her; the lead's panel offers
 * "Sign Mia's waiver", which opens Mia's release with the guardian's card on
 * the parent's own link. Mia's claim link says a parent signs with her.
 */
// story: GUARD-03
test("a parent signs the release of a child they booked, from their own page", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const title = `Family Run ${stamp}`;
  const child = `Mia E2E ${stamp}`;
  await createTrip(page, {
    title,
    date: daysFromNow(6),
    departsAt: "08:00",
    returnsAt: "11:00",
    capacity: 6,
  });
  await signOut(page);

  await page.goto(`/s/${SHOP}`, { waitUntil: "domcontentloaded" });
  await openNamedScheduleTrip(page, title);
  await choosePartySize(page, 2);
  await page.getByLabel("Name", { exact: true }).fill(`Dana E2E ${stamp}`);
  await page.getByLabel("Email", { exact: true }).fill(`dana-${stamp}@example.com`);
  await page.getByLabel("Diver 2 name").fill(child);
  await page.getByLabel(diverText("party.useMainContactEmail")).check();
  await page
    .getByRole("checkbox", { name: /^Under 18/ })
    .nth(1)
    .check();
  await page.getByRole("button", { name: "Book 2 seats" }).click();
  await expect(page).toHaveURL(/\/ready\//);

  const seatRow = page.locator("#party-seats li").filter({ hasText: child });
  await expect(
    seatRow.getByText(diverText("seatClaim.minorSignBody", { name: child })),
  ).toBeVisible();
  await seatRow.getByText(diverText("seatClaim.showLink")).click();
  const claimPath = ((await seatRow.locator("p.font-mono").textContent()) ?? "").match(
    /\/claim\/[^\s/?#]+/,
  )?.[0];
  expect(claimPath).toBeTruthy();

  await seatRow.getByRole("button", { name: `Sign ${child}’s waiver` }).click();
  // On the parent's own link, never a waiver link (issue #2743).
  await expect(page).toHaveURL(/\/ready\/[^/]+\/party\/[^/]+\/waiver$/);
  await expect(
    page.getByRole("heading", { name: diverText("waiver.guardianHeading") }),
  ).toBeVisible();
  await expect(page.getByText(`${child} is under 18`)).toBeVisible();

  // The child's own claim link says the same thing to whoever opens it.
  await page.goto(claimPath ?? "/");
  await expect(
    page.getByText(diverText("seatClaim.minorNote", { seatName: child }), { exact: false }),
  ).toBeVisible();
});
