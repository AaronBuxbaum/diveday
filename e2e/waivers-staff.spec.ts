import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { openCounterFor, openDiverFileGroup } from "./helpers";
import { HELD_SEND_TIMEOUT_MS, openCopiedWaiverLink, waiverLinkFromToast } from "./waiver-helpers";

const staff = staffTranslator("en-US");

const medicalAttestationCopy = staffTranslator("en-US")("trips.notices.waiverMedicalAttestation");

const waiversNotAuthorizedCopy = staffTranslator("en-US")("shared.refusal.waiversNotAuthorized");

signedInAsOwner();

test.describe("signed out", () => {
  // The file-wide owner session (signedInAsOwner() above) would otherwise
  // bounce /sign-in straight to the shop, so only the genuinely-anonymous
  // case lives here now — the captain cases below get their own real
  // session via `signedInAs("captain")` instead of overriding this one to
  // empty and then signing in live.
  test.use({ storageState: { cookies: [], origins: [] } });

  // Task 155's mandated security-reviewer pass found staff read access to
  // signed, medical-adjacent evidence needed direct adversarial coverage. The
  // signed-record ledger now shares the waiver page, so exercise that current
  // route directly rather than relying on template-editor coverage.
  test("an anonymous visitor is sent to sign in from the signed-waiver audit", async ({ page }) => {
    await page.goto("/shop/blue-mantis/divers/waivers");
    await expect(page).toHaveURL(/\/sign-in/);
  });
});

test.describe("as captain", () => {
  signedInAs("captain");

  // story: WAIV-12
  test("staff outside owner/manager can't reach the waiver editor", async ({ page }) => {
    // Editing the waiver (and the medical jurisdiction it presents) is
    // owner/manager work; a captain is bounced to Today with an explanation
    // rather than teleported there silently (task 82, UX persona 11 "Kai").
    await page.goto("/shop/blue-mantis/settings/waivers");
    // Not a URL assertion: FlashParams strips `?notice=waivers-not-authorized`
    // via history.replaceState shortly after mount — the rendered banner is
    // the stable signal.
    await expect(page).toHaveURL(/\/shop\/blue-mantis(\?.*)?$/);
    await expect(page.getByText(waiversNotAuthorizedCopy)).toBeVisible();
  });

  // story: WAIV-12
  test("staff outside owner/manager can't reach the signed-waiver audit either", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/divers/waivers");
    await expect(page).toHaveURL(/\/shop\/blue-mantis(\?.*)?$/);
    await expect(page.getByText(waiversNotAuthorizedCopy)).toBeVisible();
    // No signed-record evidence ever reaches the page for a refused role.
    await expect(page.getByText(staff("waiversStaff.signatures.medicalWaiting"))).toHaveCount(0);
  });
});

/**
 * The third door onto "signed on paper", and the one that is about the person
 * rather than a departure: a diver phones ahead, or hands the release over at
 * the desk days before their boat, and the record is where the staffer already
 * is. Before this the only way out of the diver's record was to find one of
 * their trips and go to it — the same errand the check-in queue's own control
 * was added to end.
 */
test("a paper release is recorded from the diver's own record, not just from a departure", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  // The demo roster is well past one page and sorted alphabetically — search
  // for her rather than assume she is on the unfiltered first page.
  await page
    .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
    .fill("Priya Sharma");
  await page.getByRole("link", { name: "Priya Sharma", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Priya Sharma", level: 1 })).toBeVisible();
  // The Waiver group leads with where the release stands; the four routes to a
  // signature sit under it as peers rather than one send button with the rest
  // ranked behind it.
  await expect(page.getByText(staff("divers.stats.waiverNotSigned"))).toBeVisible();
  // An unsigned release opens its group onto the ways to get it signed.
  await openDiverFileGroup(page, "Waiver");
  const waiverGroup = page.getByRole("region", { name: staff("divers.stats.waiver") });
  await expect(
    waiverGroup.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
  ).toBeVisible();
  await expect(
    waiverGroup.getByRole("button", { name: staff("divers.stats.copyWaiverLink") }),
  ).toBeVisible();

  await page.getByRole("button", { name: staff("shared.paperWaiver.markSignedOnPaper") }).click();
  // The medical attestation is the control, not a buried confirm. The browser's
  // own `required` blocks an unchecked submit; strip it to prove the *server*
  // refuses too, rather than trusting client convenience with a signed release
  // nobody attested the medical side of.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('input[name="medicalAttested"]')) {
      el.removeAttribute("required");
    }
  });
  await page
    .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
    .click();
  await expect(page.getByText(medicalAttestationCopy, { exact: false })).toBeVisible();
  // Beside the form that earned it, never a banner at the top of a record this
  // long (docs/design/forms-and-controls.md). The standing is still "Not
  // signed", said once, on the group's door: the body below it holds only the
  // ways to get it signed.
  await expect(waiverGroup.getByText(staff("divers.stats.waiverNotSigned"))).toBeVisible();

  // The refused attestation left the form standing rather than collapsing over
  // its own error: the box is right there to tick.
  await page.getByLabel("I have this diver’s signed release on file", { exact: false }).check();
  await page
    .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
    .click();

  // The same immutable record a self-service signature produces, read back
  // person-wide: the row's state word flips, and every send route retires
  // because there is nothing left for it to do.
  await expect(page.getByText(staff("divers.stats.waiverNotSigned"))).toHaveCount(0);
  // Nothing left to send or record: the group is a plain row now.
  await expect(
    page.getByRole("region", { name: staff("divers.stats.waiver"), exact: true }),
  ).toContainText(/Signed · Good until/);
  await expect(page.getByText(staff("shared.paperWaiver.markSignedOnPaper"))).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
  ).toHaveCount(0);

  // And it is genuinely gone rather than merely hidden — the counter, which
  // reads the same evidence through readiness, now offers her a check-in.
  await openCounterFor(page, "blue-mantis", "Priya Sharma");
  await expect(page.getByRole("button", { name: "Check in Priya Sharma" })).toBeVisible();
});

test("a diver without a booking can receive an independent waiver from their record", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  const stamp = Date.now();
  await page.goto("/shop/blue-mantis/divers?add=1");
  await page.getByLabel("Full name").fill(`Unscheduled E2E Diver ${stamp}`);
  await page.getByLabel("Email").fill(`unscheduled-${stamp}@example.com`);
  await page.getByLabel("Phone").fill("+13055550188");
  await page.getByRole("button", { name: "Add diver" }).click();
  await page.waitForURL(/\/shop\/blue-mantis\/divers\/[^/]+$/);

  await expect(
    page.getByRole("heading", { name: `Unscheduled E2E Diver ${stamp}`, level: 1 }),
  ).toBeVisible();
  // The four routes sit in the open under the waiver group's door, which an
  // unsigned release opens on its own.
  await openDiverFileGroup(page, "Waiver");
  // A diver with both an address and a textable number is offered both, beside
  // the link every record always carries.
  await expect(
    page.getByRole("button", { name: staff("divers.stats.sendWaiverViaEmail") }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }),
  ).toBeVisible();

  // "Copy link" is the one that never depends on a provider: it issues a
  // counter link and puts it straight on the clipboard, with nothing sent
  // (issue #3983). The URL is never printed on the page — the clipboard is the
  // only way to it. The tap copies immediately (a `Toast`, not a result strip
  // with a second button inside it — see `waiverLinkFromToast`).
  await page.getByRole("button", { name: staff("divers.stats.copyWaiverLink") }).click();
  const firstHref = await waiverLinkFromToast(page);

  /**
   * A text that fails hands nothing back (the e2e fleet configures no SMS
   * provider; the button's own ring and name say so, never a banner — see
   * WaiverDeliveryActions): the week-long link a text carries never reaches
   * staff. The way to a URL is Copy link again, which is a fresh counter link
   * and retires the one before.
   */
  await page.getByRole("button", { name: staff("divers.stats.sendWaiverViaSms") }).click();
  await expect(page.getByRole("button", { name: /Text waiver.*Not set up/ })).toBeVisible({
    timeout: HELD_SEND_TIMEOUT_MS,
  });
  await page.getByRole("button", { name: staff("divers.stats.copyWaiverLink") }).click();
  const secondHref = await waiverLinkFromToast(page);
  expect(secondHref).not.toBe(firstHref);

  // The fresh link opens straight to its form (#4064).
  await openCopiedWaiverLink(page, secondHref);
});

// story: WAIV-10
test("staff edit the single shop waiver and each edit is kept as a version", async ({ page }) => {
  await page.goto("/shop/blue-mantis/settings/waivers");

  // The current version is shown under the title. The demo shop ships with two
  // superseded wordings already on file (src/db/seed/waiver-versions.ts), the
  // way a trading shop's paperwork looks, so its live release is version 3
  // rather than a bare version 1.
  await expect(page.getByText(/Version 3 ·/)).toBeVisible();

  // The editor is a Settings page (Aaron, 2026-11-13): setup lives there, the
  // signed records are read in Divers.

  // Editing pre-fills the current text and saves a new version rather than
  // mutating the one divers may already have signed. Title is immutable.
  const releaseTextarea = page.getByRole("textbox", { name: staff("waiversStaff.fieldLabel") });
  await expect(releaseTextarea).toHaveValue(/scuba diving/);
  await releaseTextarea.fill(
    "Revised release: I accept the inherent risks of boat charters and open-water diving for this trip.",
  );
  // **Materiality is a choice, and the cost is on the option itself.** The demo
  // shop holds signed releases against version 3, and publishing a version
  // puts every one of them back in the queue — so what that costs is stated on
  // the thing being selected rather than in a message that arrives once the
  // choice has already been made (issue #720, ADR 20260827-people-not-lists).
  const materialOption = page
    .locator("label")
    .filter({ hasText: staff("waiversStaff.publish.material") });
  await expect(materialOption).toContainText(/Asks all \d+ standing signatures to sign again/);
  // **The operational half.** The lifetime number says what publishing costs;
  // this one says which boat it lands on, and it is the one that changes what
  // the shop does next (issue #790). Never larger than the whole set.
  const choiceText = await materialOption.innerText();
  const [, signed] = /Asks all (\d+) standing signatures/.exec(choiceText) ?? [];
  const [, soon] = /(\d+) divers board within/.exec(choiceText) ?? [];
  expect(Number(soon)).toBeGreaterThan(0);
  // Strictly fewer, not merely no more: the first filter keyed on the booking
  // join rather than the trip join, so the two numbers came out equal and the
  // page restated the alarming number as an operational one.
  expect(Number(soon)).toBeLessThan(Number(signed));

  // Nothing has been chosen yet, so there is nothing to publish: the form is
  // invalid and the browser refuses the submit rather than the app guessing a
  // materiality on the shop's behalf.
  await expect(page.getByRole("radio", { name: /A material change/ })).not.toBeChecked();
  await expect(page.getByRole("radio", { name: /A correction/ })).not.toBeChecked();

  await page.getByRole("radio", { name: /A material change/ }).check();
  // Two taps on the material path, and only there: the second one repeats what
  // it is about to cost.
  await page
    .getByRole("button", { name: staff("waiversStaff.publish.action"), exact: true })
    .click();
  await page.getByRole("button", { name: /Publish: \d+ signs? again/ }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "sign again before boarding" }),
  ).toContainText("sign again before boarding");
  // The shop now owes those divers a link, and the batch send is one tap away
  // rather than a hunt.
  await expect(
    page.getByRole("link", { name: staff("waiversStaff.banner.resigningSendLink") }),
  ).toHaveAttribute("href", /\/shop\/[a-z0-9-]+$/);

  // The page advances to the next version — and with nothing signed against
  // it yet there is no longer a choice to make, so Publish stands alone.
  await expect(page.getByText(/Version 4 ·/)).toBeVisible();
  await expect(page.getByRole("radio", { name: /A material change/ })).toHaveCount(0);
});

/**
 * **Opening the editor and pressing Save must cost nothing.**
 *
 * Nothing used to compare the submitted body to the current one, so a staffer
 * who opened the release to *read* it and pressed Save on the way out published
 * a version — and a new version is what makes every signature the shop holds
 * stop counting. The whole roster of every forward departure flipped to
 * blocked, and the page said "Saved" (issue #720).
 *
 * A shop of its own: this writes the shop's waiver template, which the per-test
 * reset does not restore (ADR 20260815-per-test-private-shops).
 */
/**
 * **Opening the editor and pressing Save must cost nothing.**
 *
 * Nothing used to compare the submitted body to the current one, so a staffer
 * who opened the release to *read* it and pressed Save on the way out published
 * a version — and a new version is what makes every signature the shop holds
 * stop counting. The whole roster of every forward departure flipped to
 * blocked, and the page said "Saved" (issue #720).
 *
 * Runs against the shared demo shop rather than a `privateShop`, and that is
 * the assertion, not a shortcut: if this regresses, the save it makes is a real
 * one. The version number below is what catches it either way.
 */
// story: WAIV-10
test("saving the release unchanged publishes nothing and says so", async ({ page }) => {
  // `#release` opens the editor on arrival — the fragment the Settings door
  // and any bounced-back notice both use.
  await page.goto("/shop/blue-mantis/settings/waivers#release");

  await expect(page.getByText(/Version 3 ·/)).toBeVisible();

  // Not one character touched — the tap a staffer makes on the way out. The
  // choice and its confirm still work exactly as they would for a real edit,
  // because until the body is submitted nothing knows this is a no-op; what
  // changed is what happens when it lands.
  await page.getByRole("radio", { name: /A material change/ }).check();
  await page
    .getByRole("button", { name: staff("waiversStaff.publish.action"), exact: true })
    .click();
  await page.getByRole("button", { name: /Publish: \d+ signs? again/ }).click();

  await expect(page.getByRole("status")).toContainText("No change");
  await expect(page.getByText(/Version 3 ·/)).toBeVisible();
});

/**
 * The signature audit paged forward-only by cursor: "Show more records" and,
 * once you had moved, "Back to the top of the list" — so a reviewer four pages
 * into a shop's signed evidence could only start over, and was never told how
 * much evidence was left. On an *audit* that is not a nicety: "page 4 of 9" is
 * how a reviewer knows what they have and have not walked. It wears the shared
 * pager now (ADR 20260803-one-pagination-model), and what this proves is the
 * capability that was missing — going back one page lands where you came from.
 */
// story: WAIV-12
test("the signature audit pages both ways, and keeps a pinned record while it does", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers/waivers");
  const pager = page.getByRole("navigation", { name: staff("shared.pager.label") });
  // Not "skip when there's nothing to page": the demo shop's signed history is
  // well past one page, so a missing pager is the regression, not a pass.
  await expect(pager).toBeVisible();
  await expect(pager).toContainText(/Page 1 of \d+/);

  const rows = page.locator('details[id^="waiver-record-"]');
  // Identity by the row's own id rather than by the name in it: the name is
  // quiet text on the summary now, and two divers can share one.
  const firstId = await rows.first().getAttribute("id");

  await pager.getByRole("link", { name: staff("shared.pager.next") }).click();
  // A page turn is a blocking client navigation: `?page=` is search-param
  // data, which no App Shell carries, so nothing paints and the URL does not
  // move until the server's response for page 2 lands. Wait for the navigation
  // with the navigation API — the shape `orders-demo.spec.ts` already uses on
  // this identical interaction — rather than polling the URL as a value on the
  // assertion budget, which is the first thing to run out on a loaded shard.
  await page.waitForURL(/[?&]page=2/);
  await expect(page.getByRole("navigation", { name: staff("shared.pager.label") })).toContainText(
    "Page 2 of",
  );
  const secondId = await rows.first().getAttribute("id");
  expect(secondId).not.toBe(firstId);

  // Forward once more, then back one — page 2 again, not page 1 and not the top.
  await page
    .getByRole("navigation", { name: staff("shared.pager.label") })
    .getByRole("link", { name: staff("shared.pager.next") })
    .click();
  await expect(page.getByRole("navigation", { name: staff("shared.pager.label") })).toContainText(
    "Page 3 of",
  );
  await page
    .getByRole("navigation", { name: staff("shared.pager.label") })
    .getByRole("link", { name: staff("shared.pager.previous") })
    .click();
  await expect(page.getByRole("navigation", { name: staff("shared.pager.label") })).toContainText(
    "Page 2 of",
  );
  expect(await rows.first().getAttribute("id")).toBe(secondId);

  // A `?record=` pin resolves whichever page it lives on, so turning a page
  // must not drop it — the roster's "View signed record" link is exactly how a
  // reviewer arrives here, and losing the pin mid-audit strands them.
  const pinnedId = (await rows.first().getAttribute("id"))?.replace("waiver-record-", "");
  await page.goto(`/shop/blue-mantis/divers/waivers?record=${pinnedId}`);
  const pinnedRow = page.locator(`details[id="waiver-record-${pinnedId}"]`);
  await expect(pinnedRow).toBeVisible();
  await page
    .getByRole("navigation", { name: staff("shared.pager.label") })
    .getByRole("link", { name: staff("shared.pager.next") })
    .click();
  await expect(page).toHaveURL(/record=/);
  await expect(pinnedRow).toBeVisible();
});

/**
 * **A signed release is findable in one line** (third UX review, item 31).
 * The demo holds hundreds of signed records; a search on the diver and a
 * medical view narrow the log and its count together, and keep each other.
 */
// story: WAIV-12
test("the signed records search by diver and narrow to medical holds", async ({ page }) => {
  await page.goto("/shop/blue-mantis/divers/waivers");
  const pager = page.getByRole("navigation", { name: staff("shared.pager.label") });
  await expect(pager).toContainText(/Page 1 of \d+/);
  const rows = page.locator('details[id^="waiver-record-"]');
  await expect(rows.first()).toBeVisible();
  const fullListCount = await rows.count();
  const fullPagerText = await pager.innerText();

  // The demo's medical hold is status-only: a physician referral with no
  // answers stored. It is a hold all the same, so the view lists it.
  const views = page.getByRole("navigation", {
    name: staff("waiversStaff.signatures.views.label"),
  });
  await views.getByRole("link", { name: staff("waiversStaff.signatures.views.medical") }).click();
  await page.waitForURL(/[?&]view=medical/);
  await expect(rows.filter({ hasText: "Morgan Vale" }).first()).toBeVisible();

  // A search keeps the view it was typed under.
  const search = page.getByRole("searchbox", {
    name: staff("waiversStaff.signatures.searchLabel"),
  });
  await search.fill("Morgan Vale");
  await search.press("Enter");
  await page.waitForURL(/[?&]q=Morgan/);
  await expect(page).toHaveURL(/[?&]view=medical/);
  await expect(rows.filter({ hasNotText: "Morgan Vale" })).toHaveCount(0);

  // Nothing matching says so, and clearing the search widens back out.
  await search.fill("Nobody-by-this-name");
  await search.press("Enter");
  await expect(page.getByText(staff("waiversStaff.signatures.noMatch"))).toBeVisible();
  await page.getByRole("link", { name: staff("waiversStaff.signatures.searchClear") }).click();
  await expect(rows.first()).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page).toHaveURL(/[?&]view=medical/);

  await views
    .getByRole("link", { name: staff("waiversStaff.signatures.views.all"), exact: true })
    .click();
  await expect(page).not.toHaveURL(/[?&]view=/);
  await expect(
    views.getByRole("link", { name: staff("waiversStaff.signatures.views.all"), exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    views.getByRole("link", { name: staff("waiversStaff.signatures.views.medical") }),
  ).not.toHaveAttribute("aria-current", "true");
  await expect(rows).toHaveCount(fullListCount);
  await expect(pager).toHaveText(fullPagerText, { useInnerText: true });
});

test.describe("the blank release", () => {
  test("an owner opens the current release blank, with the version on it", async ({ page }) => {
    await page.goto("/shop/blue-mantis/settings/waivers/print");
    const t = staffTranslator("en-US");
    await expect(page.getByText(/^Release version \d+$/)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: t("waiversStaff.blank.medicalHeading") }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: t("waiversStaff.blank.signatureHeading") }),
    ).toBeVisible();
    // Nothing on a printed form is an answer.
    await expect(page.locator("[data-blank-release] input")).toHaveCount(0);
  });
});

test.describe("the blank release as captain", () => {
  signedInAs("captain");

  test("staff outside owner/manager can't print the release", async ({ page }) => {
    await page.goto("/shop/blue-mantis/settings/waivers/print");
    await expect(page).toHaveURL(/\/shop\/blue-mantis(\?.*)?$/);
    await expect(page.locator("[data-blank-release]")).toHaveCount(0);
  });
});
