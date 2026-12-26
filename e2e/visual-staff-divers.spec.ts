import { factValue } from "./fact-values";
/** Visual captures: the diver roster and a diver's record. */

import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { installExtensionStandIn, installExtensionStandInNow } from "./extension-stand-in";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import { openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { openDiverProfile } from "./visual-diver-record";
import {
  capture,
  captureFolded,
  installVisualBuildGuard,
  staffCopy,
  VIEWPORTS,
} from "./visual-harness";
import { openPaperWaiverForm } from "./waiver-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const gueLevelUnconfirmedCopy = staffTranslator("en-US")(
  "divers.certifications.agencyCheck.levelUnconfirmed",
  { agency: "GUE" },
);

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

/** A pending GUE card exercises automatic checks without changing SSI's manual handoff. */
async function addPendingGueCard(page: Page, search: string, name: string) {
  await openDiverProfile(page, search, name);
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  const form = group
    .locator("form", {
      has: page.getByRole("button", { name: staff("divers.certifications.captureForReview") }),
    })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption("gue");
  await form.locator('select[name="certification"]').selectOption("level:open_water");
  await form.getByLabel(staff("divers.certifications.cardNumber")).fill("GUE-4411");
  await form.getByRole("button", { name: staff("divers.certifications.captureForReview") }).click();
  return openDiverFileGroup(page, "Certification records");
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      test(`a card type check renders (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        await openDiverFileGroup(page, "Certification records");
        await page.getByText(staffCopy("divers.certifications.juniorCardChange")).first().click();
        await expect(
          page.getByLabel(staffCopy("divers.certifications.juniorCardSelect")).first(),
        ).toHaveValue("");
        await capture(page, "diver-card-type-check", scheme);
      });

      // The roster: one ledger at every width (ADR 20260827-people-not-lists). Wait for the roster itself,
      // not the skeleton.
      test(`the diver roster renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers");
        await page.getByRole("heading", { level: 1, name: staff("divers.page.title") }).waitFor();
        await page
          .getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") })
          .waitFor();
        // The search row is a box and a button, both from first paint: wait for both halves.
        await page.getByRole("link", { name: "Add diver" }).waitFor();
        // ...and the first letter group, which the skeleton's bars stand in for.
        await page.locator("main ul li").first().waitFor();
        await capture(page, "divers", scheme);
      });

      // Sorted by last dive, most recent first, with the order line offering the alphabet back.
      test(`the diver roster sorted by last dive (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers?sort=last_dived");
        await page.getByRole("heading", { level: 1, name: staff("divers.page.title") }).waitFor();
        await page.getByText(staff("divers.list.lastDivedGroup")).first().waitFor();
        await page.locator("main ul li").first().waitFor();
        await capture(page, "divers-last-dived", scheme);
      });

      /**
       * **The same roster, scrolled: the bar wearing the page's name** (ADR 20260907-nothing-from-nowhere).
       * Light only: the fold is a phone behaviour, and dark is shot at the desktop width alone.
       */
      if (scheme === "light") {
        test("the bar folds the page's title in on a phone (light)", async ({ page }) => {
          await page.goto("/shop/blue-mantis/divers");
          await page.getByRole("heading", { level: 1, name: staff("divers.page.title") }).waitFor();
          await page.locator("main ul li").first().waitFor();
          await captureFolded(page, "chrome-folded-title", "light");
        });
      }

      /** The add-diver form, the front desk's most-filled form. */
      test(`the add-diver form renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers?add=1");
        await page
          .getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") })
          .waitFor();
        await capture(page, "divers-new", scheme);
      });

      test(`a restored add-diver draft renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/divers?add=1");
        const name = "Ada Lindqvist";
        const saved = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            Boolean(response.request().headers()["next-action"]) &&
            Boolean(response.request().postData()?.includes(name)),
        );
        await page.getByLabel(staffCopy("divers.page.fullNameLabel")).fill(name);
        await page
          .getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true })
          .getByRole("link", { name: staff("divers.page.title"), exact: true })
          .click();
        await expect(page).toHaveURL(/\/divers$/);
        expect((await saved).ok()).toBe(true);
        await page.goto("/shop/blue-mantis/divers?add=1");
        await expect(page.getByLabel(staffCopy("divers.page.fullNameLabel"))).toHaveValue(name);
        const startOver = page.getByRole("button", {
          name: staffCopy("shared.formDraft.startOver"),
        });
        await expect(startOver).toBeVisible();
        try {
          await capture(page, "divers-new-restored-draft", scheme);
        } finally {
          await startOver.click();
          await expect(startOver).toHaveCount(0);
        }
      });

      // The Deleted view's own chrome: the demo shop deletes nobody.
      test(`the deleted-divers view renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers");
        const search = page.getByRole("searchbox", {
          name: staff("divers.list.searchDiversLabel"),
        });
        await expect(search).toBeFocused();
        await page.getByRole("link", { name: "Deleted", exact: true }).click();
        await page.waitForURL(/filter=removed/);
        await page.getByRole("heading", { level: 1, name: staff("divers.page.title") }).waitFor();
        await page.getByText(staff("divers.list.removedNote")).waitFor();
        await search.focus();
        await capture(page, "divers-removed", scheme, {
          beforeShot: async () => expect(search).toBeFocused(),
        });
      });

      /**
       * **One diver's whole record** (ADR 20260827-people-not-lists). Priya's seeded trail runs past one
       * page, so the folded Activity group is real here.
       */
      test(`a diver's record renders true to the design (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        // The story is the last and widest section; waiting on it keeps the shot off a half-assembled record.
        await page.getByRole("region", { name: staff("divers.story.heading") }).waitFor();
        await capture(page, "diver-profile", scheme);
      });

      test(`Bram's fitting note appears once beside its resolution (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Bram", "Bram de Vries");
        const gear = await openDiverFileGroup(page, staffCopy("divers.file.gearHeading"));
        const note = gear.getByText(/^No XL fins on the shelf/);
        await expect(note).toHaveCount(1);
        await expect(note).toBeVisible();
        await expect(
          gear.getByRole("button", {
            name: staffCopy("divers.rentalFit.fitResolved"),
            exact: true,
          }),
        ).toBeVisible();
        await capture(page, "diver-bram-fitting-note", scheme);
      });

      test(`record actions stay above the expanded booking panel (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        const menu = page.getByRole("button", { name: staff("divers.record.menuLabel") });
        const before = await menu.boundingBox();
        await page
          .locator("summary", { hasText: staffCopy("divers.bookActivity.bookDeparture") })
          .click();
        await expect(
          page.getByRole("combobox", { name: staffCopy("divers.bookActivity.courseOrDiveLabel") }),
        ).toBeVisible();
        const after = await menu.boundingBox();
        expect(before).not.toBeNull();
        expect(after).not.toBeNull();
        expect(after?.y).toBe(before?.y);
        await menu.click();
        await expect(
          page.getByRole("link", { name: staff("divers.export.downloadButton.idle") }),
        ).toBeVisible();
        await capture(page, "diver-booking-record-actions", scheme, {
          beforeShot: async () => {
            // Each viewport must position a newly opened menu, not only resize one opened on desktop.
            await menu.click();
            await menu.click();
            await page.mouse.move(0, 0);
            await expect
              .poll(() =>
                page.locator("[data-row-menu]").evaluate((panel) => {
                  const bounds = panel.getBoundingClientRect();
                  return Math.min(bounds.left, document.documentElement.clientWidth - bounds.right);
                }),
              )
              .toBeGreaterThanOrEqual(0);
          },
        });
      });

      test(`later departures stay open on the diver record (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        await page
          .locator("summary", { hasText: staffCopy("divers.bookActivity.bookDeparture") })
          .click();
        await page
          .getByRole("link", { name: staffCopy("divers.bookActivity.laterDepartures") })
          .click();
        await page.waitForURL(/bookingPage=2/);
        await expect(
          page.getByRole("combobox", { name: staffCopy("divers.bookActivity.courseOrDiveLabel") }),
        ).toBeVisible();
        await page.getByRole("region", { name: staff("divers.story.heading") }).waitFor();
        await capture(page, "diver-booking-later", scheme);
      });

      test(`a diver's agency verification targets render true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Mateo Duarte", "Mateo Duarte");
        await openDiverFileGroup(page, "Certification records");
        await page.getByRole("link", { name: "Check with SSI", exact: true }).waitFor();
        await capture(page, "diver-agency-verification-link", scheme);
        await installExtensionStandInNow(page);
        await page.evaluate(() => {
          window.addEventListener("message", (event) => {
            const data = event.data;
            if (data?.source !== "diveday-page" || data.type !== "ssi-manual-fill") return;
            window.postMessage(
              {
                source: "diveday-cert-check",
                type: "agency-check-result",
                requestId: data.requestId,
                ok: false,
                reason: "manual_opened",
              },
              window.location.origin,
            );
          });
        });
        await page.getByRole("button", { name: "Check with SSI", exact: true }).waitFor();
        await capture(page, "diver-agency-verification-action", scheme);
        await page.getByRole("button", { name: "Check with SSI", exact: true }).click();
        await page.getByText(staffCopy("divers.certifications.agencyCheck.manualOpened")).waitFor();
        await capture(page, "diver-agency-verification-manual", scheme);
      });

      test(`the drysuit observation form keeps its input and action level (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        const gear = await openDiverFileGroup(page, "Gear and sizes");
        await gear.getByText("Edit", { exact: true }).click();
        await gear
          .getByRole("radio", {
            name: staff("divers.rentalFit.suitChoices.own_drysuit"),
            exact: true,
          })
          .check();
        await gear.getByRole("button", { name: diver("rental.saveFit") }).click();
        await page.getByText(staffCopy("divers.notices.profileSaved"), { exact: true }).waitFor();
        await gear.locator(":scope > summary").click();
        await openDiverFileGroup(page, "Certification records");
        await page
          .getByLabel(staff("divers.certifications.drysuitSeenNoteLabel"))
          .fill("Own drysuit, three shore dives with us");
        await capture(page, "diver-drysuit-observation-form", scheme);
      });

      /**
       * **The bench on a diver's own record** (ADR 20261008-gear-work-orders). Tom has a seeded ticket
       * waiting on a part, so the group stands open.
       */
      test(`a diver's own gear renders true to the design (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Tom Okafor", "Tom Okafor");
        await page.getByRole("region", { name: staff("workOrders.diver.heading") }).waitFor();
        await openDiverFileGroup(page, "Gear they own");
        await capture(page, "diver-record-bench", scheme);
      });

      /**
       * **The record with nothing outstanding**, which the seeded demo never shows: the status section
       * renders nothing at all (`diver-status.test.ts`). Built from a fresh diver whose release and contact
       * the details form takes.
       */
      test(`a clear diver's record renders true to the design (${scheme})`, async ({ page }) => {
        // Deterministic, not `Date.now()`: the name renders in several places. The reset purges every
        // non-staff person, so the fixed identity is free.
        const name = "Clear Diver";
        await page.goto("/shop/blue-mantis/divers?add=1");
        await page
          .getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") })
          .waitFor();
        await page.getByLabel("Full name").fill(name);
        await page.getByLabel("Email").fill("clear-diver@example.com");
        await page.getByRole("button", { name: "Add diver", exact: true }).click();
        await page.getByRole("heading", { level: 1, name }).waitFor();
        // The roster's add form lands here with the details editor open.
        await page.getByLabel(staff("divers.header.emergencyContactNameLabel")).fill("Kojo Mensah");
        await page
          .getByLabel(staff("divers.header.emergencyContactPhoneLabel"))
          .fill("+13055550177");
        await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
        // Wait for the save's own redirect before reloading: the reload alone aborted the request mid-write.
        await page.waitForURL(/notice=person-saved/);
        // Reload to a record at rest before touching the Waiver group: the save's re-render detached the
        // paper-waiver button mid-click.
        await page.reload();
        await page.getByRole("heading", { level: 1, name }).waitFor();
        await openDiverFileGroup(page, "Waiver");
        await openPaperWaiverForm(page);
        await page
          .getByLabel("I have this diver’s signed release on file", { exact: false })
          .check();
        await Promise.all([
          page.waitForURL(/notice=diver-clear/),
          page
            .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
            .click(),
        ]);
        // The earned moment says the ledger emptied: the page's one coral element.
        await page.getByText("That was the last thing").waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-record-clear", scheme);
      });

      /**
       * **A cleared date of birth asks for an age**: Lena, the seeded thirteen-year-old, is refused on the
       * date field, so a known minor never reads as an adult. The refusal writes nothing.
       */
      test(`a refused date-of-birth clear renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Lena", "Lena Fischer");
        await openDiverFileGroup(page, "Contact details");
        await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill("");
        await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
        await page.waitForURL(/notice=date-of-birth-age-unstated/);
        await page.getByText("To clear the date of birth").waitFor();
        await capture(page, "diver-record-dob-clear-refused", scheme);
      });

      /**
       * **The form that ends a medical hold**: the physician's evaluation date and their name or the form.
       * The demo's Morgan Vale carries the synthetic hold.
       */
      test(`the physician-clearance form renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/divers?q=Morgan");
        await page.getByRole("link", { name: "Morgan Vale" }).click();
        await page.getByRole("heading", { level: 1, name: "Morgan Vale" }).waitFor();
        await page
          .getByRole("button", { name: staff("shared.medicalClearance.recordClearance") })
          .click();
        // The submit is what the disclosure reveals.
        await page
          .getByRole("button", { name: staff("shared.medicalClearance.confirm") })
          .waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-medical-clearance-form", scheme);
      });

      /**
       * **The record of an answer that was no**: a refused clearance, dated, with no send-another-link door.
       * The demo's Rowan Pike carries the synthetic refusal.
       */
      test(`a refused physician evaluation renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/divers?q=Rowan");
        await page.getByRole("link", { name: "Rowan Pike" }).click();
        await page.getByRole("heading", { level: 1, name: "Rowan Pike" }).waitFor();
        // The group's summary carries the standing, so the words mean the group has resolved.
        await page.getByText(staff("shared.medicalClearance.outcomeNotCleared")).first().waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-medical-not-cleared", scheme);
      });

      /**
       * **The signed release itself**, as "View signed record" opens it. Rowan Pike's has the most to say:
       * the physician's refusal above the release text.
       */
      test(`a signed waiver renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, "Afternoon Two-Tank — French Reef");
        const row = await rosterRow(page, "Rowan Pike");
        await openRosterDetails(row);
        await row.getByRole("link", { name: staff("trips.roster.viewSignedRecord") }).click();
        await page
          .getByRole("heading", { level: 1, name: staff("waiversStaff.record.title") })
          .waitFor();
        await page
          .getByRole("heading", { name: staff("waiversStaff.record.releaseHeading") })
          .waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-signed-waiver", scheme);
      });

      /**
       * The possible-duplicates panel, from a second record made for a seeded diver, so the seed itself is
       * no duplicate. The per-test reset removes the temporary record.
       */
      test(`a possible duplicate record renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/divers?add=1");
        await page
          .getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") })
          .waitFor();
        await page.getByLabel("Full name").fill("Priya Sharma");
        await page.getByLabel("Email").fill("priya.duplicate@example.com");
        // Seeded Priya's own number: a name alone is never offered as a duplicate.
        await page.getByLabel("Phone").fill("+1 305 555 0110");
        await page.getByRole("button", { name: "Add diver", exact: true }).click();
        // Waits on the half of the prompt that names this diver.
        await page.getByRole("heading", { name: /^Is this the same Priya Sharma\?/ }).waitFor();
        await page.getByRole("button", { name: staff("divers.page.confirmMatchesSubmit") }).click();
        await page.getByRole("heading", { level: 1, name: "Priya Sharma" }).waitFor();
        await page.getByRole("heading", { name: staff("divers.merge.heading") }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-profile-merge", scheme);
      });

      test(`additional duplicate candidates render true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "mergeCandidates"]);
        const mergeCandidates = factValue(seeded, "mergeCandidates");
        await page.goto(`/shop/blue-mantis/divers/${mergeCandidates.sourceId}`);
        const panel = page.locator("#merge");
        await expect(panel.getByRole("link", { name: /Compare with/ })).toHaveCount(5);
        await capture(page, "diver-profile-merge-more", scheme);
        await panel.getByRole("button", { name: staffCopy("divers.merge.showMore") }).click();
        await expect(panel.getByRole("link", { name: /Compare with/ })).toHaveCount(8);
        await expect(
          panel.getByRole("link", {
            name: staffCopy("divers.merge.compareWith", { name: "Mara Duplicate 06" }),
          }),
        ).toBeFocused();
        await page.mouse.move(0, 0);
        await capture(page, "diver-profile-merge-expanded", scheme);
      });

      /**
       * **The merge preview**, reached from the duplicate made above. `pinAddedDate` moves both records'
       * database-clock "Added" stamps onto the frozen clock.
       */
      test(`the merge preview renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await page.goto("/shop/blue-mantis/divers?add=1");
        await page
          .getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") })
          .waitFor();
        await page.getByLabel("Full name").fill("Priya Sharma");
        await page.getByLabel("Email").fill("priya.duplicate@example.com");
        // Seeded Priya's own number: a name alone is never offered as a duplicate.
        await page.getByLabel("Phone").fill("+1 305 555 0110");
        await page.getByRole("button", { name: "Add diver", exact: true }).click();
        await page.getByRole("heading", { name: /^Is this the same Priya Sharma\?/ }).waitFor();
        await page.getByRole("button", { name: staff("divers.page.confirmMatchesSubmit") }).click();
        await page.getByRole("heading", { level: 1, name: "Priya Sharma" }).waitFor();
        const { pinAddedDate } = await seedFacts(request, [
          { name: "pinAddedDate", fullName: "Priya Sharma" },
        ]);
        expect(pinAddedDate).toEqual({ pinned: 2 });
        await page.getByRole("link", { name: "Compare with Priya Sharma" }).first().click();
        await page
          .getByRole("heading", { level: 1, name: staff("divers.mergePreview.title") })
          .waitFor();
        // Swap so the seeded Priya is merged away and "What moves" shows real movement. Both share a name, so
        // the link names which Priya it keeps.
        await page.getByRole("link", { name: /^Keep Priya Sharma \(Added .*\) instead$/ }).click();
        await page
          .getByRole("heading", { level: 1, name: staff("divers.mergePreview.title") })
          .waitFor();
        await page
          .getByRole("heading", { name: staff("divers.mergePreview.movesHeading") })
          .waitFor();
        await page
          .getByRole("rowheader", { name: staff("divers.mergePreview.groups.bookings") })
          .waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-merge-preview", scheme);
      });

      /** **A card waiting for a check, with its agency's lookup beside it**: Mateo Duarte's seeded SSI card is pending. */
      test(`a pending card's agency check link renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Mateo", "Mateo Duarte");
        const group = await openDiverFileGroup(page, "Certification records");
        await group.getByRole("link", { name: "Check with SSI" }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-profile-agency-check", scheme);
      });

      /**
       * **The other cards an agency's page lists, offered after a match** (ADR
       * 20261008-cert-check-extension). The extension is stood in for at the page's one seam.
       */
      test(`an agency check's offer of the page's other cards renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await installExtensionStandIn(page);
        await page.addInitScript(() => {
          window.addEventListener("message", (event) => {
            const data = event.data;
            if (data?.source !== "diveday-page" || data.type !== "agency-check") return;
            window.postMessage(
              {
                source: "diveday-cert-check",
                type: "agency-check-result",
                requestId: data.requestId,
                ok: true,
                pageText: `GUE Verification\n${data.query.firstName} ${data.query.lastName}\nCard ${data.query.cardNumber}\nRecreational Diver 1`,
              },
              window.location.origin,
            );
          });
        });
        // Undo stays after the acknowledgement interval; the capture checks its Dismiss control at both widths.
        await page.clock.install();
        const group = await addPendingGueCard(page, "Mateo", "Mateo Duarte");
        await group.getByRole("button", { name: "Check with GUE" }).click();
        await group
          .getByRole("group", {
            name: "GUE also shows these certifications. Add them? Each waits for Mark certified.",
          })
          .waitFor();
        const toast = page.getByRole("status").filter({ hasText: "GUE shows this certification." });
        await toast.waitFor();
        await page.mouse.move(0, 0);
        await page.clock.fastForward(13_000);
        await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible();
        await expect(toast.getByRole("button", { name: "Dismiss" })).toBeVisible();
        for (const viewport of VIEWPORTS) {
          await page.setViewportSize(viewport);
          const layout = await page.evaluate(() => {
            const group = document.querySelector('[data-testid="diver-file-group-certifications"]');
            const toast = [...(group?.querySelectorAll('[role="status"]') ?? [])].find((node) =>
              node.textContent?.includes("GUE shows this certification."),
            );
            if (!group || !toast) return { missing: true, overlaps: [] };
            const box = toast.getBoundingClientRect();
            const targets = [...group.querySelectorAll(".font-medium, button, a[href]")].filter(
              (node) => !toast.contains(node),
            );
            const overlaps = targets.flatMap((node) => {
              const rect = node.getBoundingClientRect();
              const overlap =
                rect.width > 0 &&
                rect.height > 0 &&
                box.left < rect.right &&
                box.right > rect.left &&
                box.top < rect.bottom &&
                box.bottom > rect.top;
              return overlap ? [node.textContent?.trim() || node.tagName] : [];
            });
            return { missing: false, position: getComputedStyle(toast).position, overlaps };
          });
          expect(
            layout.missing,
            `toast should be in the certification group at ${viewport.width}px`,
          ).toBe(false);
          expect(layout.position, `toast should stay in page flow at ${viewport.width}px`).toBe(
            "static",
          );
          expect(
            layout.overlaps,
            `toast should not cover names or actions at ${viewport.width}px`,
          ).toEqual([]);
          await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible();
          await expect(toast.getByRole("button", { name: "Dismiss" })).toBeVisible();
        }
        await capture(page, "diver-profile-agency-listed", scheme);
      });

      /**
       * **A Divers-tab row after an agency check that came up short** (H-20261008-cert-check-extension), the
       * extension stood in for at the page's one seam: the agency's words, its link and another try.
       */
      test(`a Divers-tab row's agency check, short of a match, renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await installExtensionStandIn(page);
        await page.addInitScript(() => {
          window.addEventListener("message", (event) => {
            const data = event.data;
            if (data?.source !== "diveday-page" || data.type !== "agency-check") return;
            window.postMessage(
              {
                source: "diveday-cert-check",
                type: "agency-check-result",
                requestId: data.requestId,
                ok: true,
                pageText: `GUE Verification\n${data.query.firstName} ${data.query.lastName}\nCard ${data.query.cardNumber}\nFundamentals`,
              },
              window.location.origin,
            );
          });
        });
        await addPendingGueCard(page, "Tyler", "Tyler Brooks");
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, "Two-Tank Reef — French Reef");
        await openTripTab(page, "Trip");
        const roster = await rosterRow(page, "Tyler Brooks");
        await roster.getByRole("button", { name: "Check with GUE" }).click();
        await roster.getByText(gueLevelUnconfirmedCopy).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "trip-guests-agency-check", scheme);
      });

      /**
       * **The record of a deleted diver**, the only place "Erase personal data" is offered (ADR
       * 20260802-diver-data-erasure). Deletes one rather than seeding it, so the Deleted view's empty
       * capture stays empty; the reset puts Felix back.
       */
      test(`a deleted diver's record renders true to the design (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Felix", "Felix Grant");
        const record = page.url().split("?")[0] ?? "";
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: staff("divers.record.menuLabel") }).click();
        await page.getByRole("button", { name: staff("divers.remove.removeDiver") }).click();
        await page.getByText("Diver deleted").waitFor();
        await page.goto(record);
        // Both ends of the page, by name, so the shot never lands on a half-rendered record.
        await page.getByText(staff("divers.removed.heading")).waitFor();
        await page.getByRole("heading", { name: staff("divers.erase.heading") }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-profile-deleted", scheme);
      });

      /**
       * **The erase control refusing a typed name**: the button stands level with the box, not the error's
       * line. The real action refuses, so nothing is seeded or erased.
       */
      test(`the erase control's refused name renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Felix", "Felix Grant");
        const record = page.url().split("?")[0] ?? "";
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: staff("divers.record.menuLabel") }).click();
        await page.getByRole("button", { name: staff("divers.remove.removeDiver") }).click();
        await page.getByText("Diver deleted").waitFor();
        await page.goto(record);
        await page.getByText("Erase Felix Grant’s personal data").click();
        await page.getByLabel("Type Felix Grant to confirm").fill("Felix Gr");
        await page.getByRole("button", { name: staff("divers.erase.heading") }).click();
        // The refusal on the box itself, so the shot never lands mid-redirect.
        await page.getByRole("alert").filter({ hasText: "nothing was erased" }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "diver-profile-erase-refused", scheme);
      });

      /**
       * The waiver card with its paper attestation open: the four ways a release gets signed must read as one
       * group, and the panel carries the medical attestation a staffer puts their name to.
       */
      test(`the waiver card's paper attestation renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        await openDiverFileGroup(page, "Waiver");
        await openPaperWaiverForm(page);
        // The panel itself, so the capture never photographs the row mid-swap.
        await page
          .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
          .waitFor();
        await capture(page, "diver-profile-paper-waiver", scheme);
      });

      test(`a recorded paper release and its signature log render true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Priya", "Priya Sharma");
        const personId = page.url().match(/\/divers\/([^/?#]+)/)?.[1];
        if (!personId) throw new Error("paper capture needs the diver identity");
        await openDiverFileGroup(page, "Waiver");
        await openPaperWaiverForm(page);
        await page
          .getByLabel("I have this diver’s signed release on file", { exact: false })
          .check();
        await Promise.all([
          page.waitForURL(/notice=waiver-paper-recorded/),
          page
            .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
            .click(),
        ]);
        const signed = page.locator(`a[href*="/divers/${personId}/waivers/"]`).first();
        await expect(signed).toBeVisible();
        const href = await signed.getAttribute("href");
        const recordId = href?.split("/").at(-1);
        if (!href || !recordId) throw new Error("paper capture needs the actual recorded release");
        await page.goto(href);
        await page.getByText(staffCopy("waiversStaff.record.paperEvidence")).waitFor();
        await capture(page, "signed-paper-waiver-record", scheme);
        await page.goto(
          `/shop/blue-mantis/divers/waivers?record=${recordId}#signed-records-heading`,
        );
        await page
          .locator(`#waiver-record-${recordId}`)
          .getByText(staffCopy("waiversStaff.signatures.paperRecorded"), { exact: true })
          .waitFor();
        await capture(page, "waiver-signatures-paper-record", scheme);
      });

      /**
       * The delivery row with one channel failed: each button wears its own channel's last outcome. Opt-in,
       * since the demo shop has no provider and a seeded failure would make the calm capture a lie.
       */
      test(`a waiver's per-channel delivery states render true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels"]);
        await openDiverProfile(page, "Priya", "Priya Sharma");
        await openDiverFileGroup(page, "Waiver");
        // The ringed button, so the capture never lands before the data that rings it.
        await page.getByRole("button", { name: /Email waiver/ }).waitFor();
        await page
          .getByText(staff("divers.stats.waiverChannelFailed"))
          .waitFor({ state: "attached" });
        await capture(page, "diver-profile-waiver-delivery", scheme);
      });

      /** A diver who says they hold no card: a warning-toned correction panel, opt-in rather than seeded. */
      test(`a diver's no-card declaration renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels"]);
        await openDiverProfile(page, "Nadia", "Nadia Petrov");
        // A booked diver's card gap opens the group, and the statement repeats the words.
        await page
          .getByTestId("diver-file-group-certifications")
          .locator("summary")
          .getByText(staff("shared.certificationSummary.notCertified"))
          .waitFor();
        await capture(page, "diver-profile-not-certified", scheme);
      });

      // The migrated diver: an imported-provenance chip and "Confirm card" (ADR
      // 20260724-import-verified-cards), and imported visits with a cancelled one struck through (ADR
      // 20260725-import-prior-visits).
      test(`an imported diver's record renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openDiverProfile(page, "Hana", "Hana Kobayashi");
        await capture(page, "diver-profile-imported", scheme);
      });

      /**
       * A diver who has paid for something: Talia Rosen is the seed's heaviest payer. A standalone payment
       * with no booking is unreachable from the seed and covered by `DiverStory.test.tsx`.
       */
      test(`a paying diver's record renders true to the design (${scheme})`, async ({ page }) => {
        await openDiverProfile(page, "Talia", "Talia Rosen");
        await page.getByRole("region", { name: staff("divers.story.heading") }).waitFor();
        await capture(page, "diver-profile-payments", scheme);
      });
    });
  });
}
