import { factValue } from "./fact-values";
/** Visual captures: the roster gate and the manifest at sea: roll call, buddy teams and roster refusals. */

import { AT_SEA_DAY_TITLE } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import {
  manifestRow,
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openDiveLog,
  openManifestPerson,
  personPanel,
} from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openRosterDetails, openRosterNotes, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import {
  addFoundGuest,
  openTripAboutRow,
  openTripFromBoard,
  openTripPhase,
  openTripTab,
  seededTripId,
} from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard, staffCopy } from "./visual-harness";
import {
  ADVANCED_CHARTER,
  AOW_COURSE,
  DEEP_CHARTER,
  liveRosterConfirmation,
  openReefTrip,
  openSailedTrip,
  rosterConfirmedOnScreen,
} from "./visual-scenes";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const levelRefusalCopy = staffTranslator("en-US")("shared.tripAdmission.level", {
  level: "Advanced Open Water",
  held: "Open Water",
});
const deepCardRefusalCopy = staffTranslator("en-US")("shared.tripAdmission.cards", {
  count: 1,
  list: "Deep",
});

const pickedHanaCopy = staffTranslator("en-US")("shared.identityCheck.reasonPickedName", {
  bookedAs: "Hana Park",
  name: "June Park",
});

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      // H-20260724-one-person-per-email: a seat booked through a shared inbox under a name that doesn't match
      // the person on file shows the fail-closed "Confirm identity" blocker until staff vouch for it.
      test(`the roster identity gate renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, "Night Dive — City of Washington");
        await openTripTab(page, "Trip");
        // The held seat leads the list, and opened says why.
        await rosterRow(page, "June Park");
        await page.getByText(pickedHanaCopy).first().waitFor();
        await capture(page, "trip-guests-identity", scheme);
      });

      /**
       * **The same seat with its reference panel open**: while the flag stands the panel withholds the
       * matched person's medical prompts, date of birth, emergency contact and sizes (only email and phone
       * stay, to ask with), showing one substitute line (`showsPersonDetail`). The collapsed frame cannot
       * see that. `openRosterDetails`, since a bare click closes an already-open row.
       */
      test(`the roster's held seat withholds its particulars (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, "Night Dive — City of Washington");
        await openTripTab(page, "Trip");
        const row = await rosterRow(page, "June Park");
        await row.getByText("Booked as Hana Park", { exact: false }).waitFor();
        await openRosterDetails(row);
        // The substitute line, which the baseline exists for; the panel is open either way.
        await expect(
          row.getByText(staffCopy("trips.roster.identityWithheldDetails"), { exact: true }),
        ).toBeVisible();
        // The record's own email and phone stay out, to ask with.
        await expect(row.getByTestId("identity-contact")).toBeVisible();
        // And the control that clears it, in the frame beside them.
        await expect(row.getByRole("button", { name: "Same person as June Park" })).toBeVisible();
        await expect(row.getByText("Different person")).toBeVisible();
        await capture(page, "trip-guests-identity-open", scheme);
      });

      /**
       * After a dive, the non-"Boarded" control means **did not return to the boat**: its own wording, a
       * danger-toned row and a checkpoint that stays open, distinct from the dock's "never left". The screen a
       * captain reads when someone is still in the water. The per-test reset puts the write back.
       */
      test(`the manifest's after-dive missing-diver state renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // Board, trip, Manifest, a checkpoint switch and a roll-call write.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        // Don't race the background offline save.
        await offlineCopySaved(page);
        await page
          .getByRole("link", { name: "After dive 1" })
          .evaluate((link: HTMLElement) => link.click());
        await page.waitForURL(/checkpoint=after_dive_1/);
        await openDeckDetails(page);
        // Scoped to the diver list: the crew section carries the same words. Two deliberate steps: the claim
        // lives in the person's panel, never on the row.
        const missingRow = await manifestRow(page, "Diego Alvarez");
        await openManifestPerson(missingRow);
        const markNotBack = personPanel(page).getByRole("button", {
          name: staff("shared.offlineManifest.single.markNotBackAboard"),
        });
        await markNotBack.evaluate((button) => button.scrollIntoView({ block: "center" }));
        await markNotBack.click();
        await expect(page.locator("[data-deck-receipt]")).toContainText(
          staffCopy("manifest.deck.savedMissing"),
        );
        await openManifestPerson(await manifestRow(page, "Diego Alvarez"));
        // The panel the alarm leaves open carries "Start a missing diver report" for the owner.
        const startReport = personPanel(page).getByRole("button", {
          name: /^Start a missing diver report — /,
        });
        await startReport.evaluate((button) => button.scrollIntoView({ block: "center" }));
        await page.mouse.move(0, 0);
        await capture(page, "manifest-not-back-aboard-panel", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
        await page
          .getByRole("button", { name: staffCopy("manifest.deck.attention"), exact: true })
          .click();
        await expect(page.locator('[data-deck-screen="attention"]')).toBeVisible();
        await page.mouse.move(0, 0);
        await capture(page, "manifest-not-back-aboard", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
      });

      /** **The boat at sea, mid roll call**: the demo always has one underway, with one buddy pair still to surface. Read only. */
      test(`the boat at sea's open after-dive count renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        // The day's spine carries the departure's title as its door.
        await page.goto("/shop/blue-mantis");
        await page.getByRole("link", { name: AT_SEA_DAY_TITLE, exact: true }).first().click();
        await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await offlineCopySaved(page);
        const confirmed = liveRosterConfirmation(page, {
          tripId: new URL(page.url()).pathname.split("/")[4],
          checkpoint: "after_dive_2",
        });
        await page
          .getByRole("link", { name: "After dive 2" })
          .evaluate((link: HTMLElement) => link.click());
        await page.waitForURL(/checkpoint=after_dive_2/);
        await openDeckDetails(page);
        await page.locator("#deck-flow > div > details[open] > summary").click();
        await page.mouse.move(0, 0);
        await confirmed;
        await capture(page, "manifest-at-sea-mid-roll-call", scheme);
      });

      /**
       * **The plan-change door, open** (ADR 20260904-reef-all-the-way-down): a coded reason the diver reads
       * and a note only the shop sees, inside the dive log's collapsed disclosure. The catch-up strip already
       * rides the plain `manifest` shot.
       */
      test.describe("isolated operational fixture", () => {
        test.use({
          storageState: { cookies: [], origins: [] },
          privateShopSlug: "manifest-plan-change",
        });
        test(`the manifest's plan-change fields render true to the design (${scheme})`, async ({
          page,
          request,
          privateShop,
        }) => {
          // The dive log lives on the Trip page, On the water, with dive 1 counted.
          test.setTimeout(FLOW_TIMEOUT_MS);
          const boatOnTheWater = factValue(
            await seedFacts(request, [{ name: "boatOnTheWater", state: "outstanding" }], {
              slug: privateShop.slug,
            }),
            "boatOnTheWater",
          );
          await page.goto(`/shop/${privateShop.slug}/trips/${boatOnTheWater.tripId}`);
          const log = await openDiveLog(page, boatOnTheWater.tripId, 1);
          // Waits on a control the open form renders and the closed one does not.
          await log.getByLabel("Actual site").fill("French Reef");
          await log.getByLabel(staff("manifest.planChange.reasonLabel")).waitFor();
          await page.mouse.move(0, 0);
          await capture(page, "manifest-plan-change", scheme);
        });
      });

      /**
       * **The Seen group's tally**, the only feedback a tap gets, which exists only after a crew has tapped.
       * One chip tapped twice: a second tap must count, not read as a second animal. The reset clears it.
       */
      test(`the manifest's Seen tally renders true to the design (${scheme})`, async ({ page }) => {
        // The first-light boat: the group exists only once a departure has sailed.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openSailedTrip(page);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await offlineCopySaved(page);
        const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)\/manifest/)?.[1];
        if (!tripId) throw new Error("The sailed trip manifest must identify its trip");
        const confirmed = liveRosterConfirmation(page, { tripId, checkpoint: "after_dive_1" });
        await page
          .getByRole("link", { name: "After dive 1" })
          .evaluate((link: HTMLElement) => link.click());
        await page.waitForURL(/checkpoint=after_dive_1/);
        await openDeckDetails(page);
        await confirmed;
        const seen = page.getByRole("region", { name: "Seen" });
        const chip = seen.getByRole("button", {
          name: diver("marineLife.species.southern-stingray.name"),
          exact: true,
        });
        await chip.evaluate((button) => button.scrollIntoView({ block: "center" }));
        await chip.click();
        // Wait on what the write renders: the click resolves when the request leaves.
        const tally = seen
          .getByRole("listitem")
          .filter({ hasText: diver("marineLife.species.southern-stingray.name") });
        await expect(tally).toContainText("1");
        await chip.click();
        await expect(tally).toContainText("2");
        const grouper = seen.getByRole("button", {
          name: diver("marineLife.species.goliath-grouper.name"),
          exact: true,
        });
        await expect(grouper).toBeEnabled();
        await grouper.click();
        await expect(seen.getByRole("listitem")).toHaveCount(2);
        await expect(grouper).toBeEnabled();
        // Sighting writes can supersede the roster proof: photograph the persisted tally after a fresh read.
        const persisted = liveRosterConfirmation(page, { tripId, checkpoint: "after_dive_1" });
        await page.reload();
        await openDeckDetails(page);
        await persisted;
        await expect(tally).toContainText("2");
        await expect(seen.getByRole("listitem")).toHaveCount(2);
        await page.mouse.move(0, 0);
        await capture(page, "manifest-seen", scheme, {
          beforeScreenshot: async () => {
            await expect(
              page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
            ).toHaveCount(0);
          },
        });
      });

      /**
       * **One person's panel, open** (ADR 20260827-the-departure-is-two-working-surfaces): the contact as
       * reference text, the rental line, the buddy team, the note field, and the second step that records
       * "not back aboard".
       */
      test(`a diver row's person panel renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openReefTrip(page);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await offlineCopySaved(page);
        const row = await manifestRow(page, "Tom Okafor");
        await openManifestPerson(row);
        // Painted before the shot. Scoped to the row: the print-only copy of the facts carries the heading too.
        await expect(personPanel(page).getByText("Emergency contact")).toBeVisible();
        await expect(
          personPanel(page).getByLabel(staff("trips.roster.addNoteLabel")),
        ).toBeVisible();
        // The click leaves the pointer on the summary, which would bank a hover underline.
        await page.mouse.move(0, 0);
        await capture(page, "manifest-person-panel", scheme);
      });

      /**
       * A split buddy team after a dive (ADR 20260804-buddy-teams): Tom back aboard and his teammate Lena
       * recorded not back. Lena merely uncalled is the calm mid-count state. The seed has no roll-call
       * events, so the state is driven here and the reset puts it back.
       */
      test(`the manifest's split buddy team renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // Board, trip, Manifest, a checkpoint switch and a roll-call write.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await offlineCopySaved(page);
        const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)\/manifest/)?.[1];
        if (!tripId) throw new Error("The reef trip manifest must identify its trip");
        // The fresh roster, confirmed by the scoped 204 after navigation and each write.
        const checkpointConfirmed = liveRosterConfirmation(page, {
          tripId,
          checkpoint: "after_dive_1",
        });
        await page
          .getByRole("link", { name: "After dive 1" })
          .evaluate((link: HTMLElement) => link.click());
        await page.waitForURL(/checkpoint=after_dive_1/);
        await openDeckDetails(page);
        await checkpointConfirmed;
        await openDeckPerson(page, "Tom Okafor");
        const tomConfirmed = liveRosterConfirmation(page, { tripId, checkpoint: "after_dive_1" });
        await page
          .getByRole("button", {
            name: staffCopy("manifest.deck.record", { name: "Tom Okafor" }),
            exact: true,
          })
          .click();
        await expect(page.locator("[data-deck-receipt]")).toContainText(
          staffCopy("manifest.deck.savedAboard"),
        );
        await tomConfirmed;
        await openManifestPerson(await manifestRow(page, "Lena Fischer"));
        const lenaConfirmed = liveRosterConfirmation(page, { tripId, checkpoint: "after_dive_1" });
        await personPanel(page)
          .getByRole("button", {
            name: staff("shared.offlineManifest.single.markNotBackAboard"),
            exact: true,
          })
          .click();
        await expect(page.locator("[data-deck-receipt]")).toContainText(
          staffCopy("manifest.deck.savedMissing"),
        );
        await lenaConfirmed;
        const tomRow = await manifestRow(page, "Tom Okafor");
        await expect(tomRow.getByText("Lena not back aboard", { exact: true })).toBeVisible();
        await page.mouse.move(0, 0);
        await capture(page, "manifest-buddy-divergence", scheme, {
          beforeScreenshot: async () => {
            await expect(
              page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
            ).toHaveCount(0);
            await expect(tomRow.getByText("Lena not back aboard", { exact: true })).toBeVisible();
          },
        });
      });

      test(`the manifest stage controls keep keyboard focus visible at both track edges (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.goto("/shop/blue-mantis");
        await page.getByRole("link", { name: AT_SEA_DAY_TITLE, exact: true }).first().click();
        await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
        // Until the roster's live check lands, the deck carries "Guest list may be out of date"; don't shoot
        // inside that window.
        const confirmed = liveRosterConfirmation(page);
        await openTripTab(page, "Manifest");
        await openDeckDetails(page);
        await offlineCopySaved(page);
        await confirmed;
        const boarding = page.getByRole("button", { name: "Boarding", exact: true });
        const home = page
          .locator('form:has(input[name="stage"][value="home"])')
          .getByRole("button", { name: staff("manifest.deck.home"), exact: true });
        await expect(boarding).toBeVisible();
        await expect(home).toBeVisible();

        const focusByTab = async (label: "Boarding" | "Home") => {
          const target = label === "Home" ? home : boarding;
          await target.evaluate((button) => {
            if (!(button instanceof HTMLElement)) {
              throw new Error(`The ${label} stage control is not an HTML element`);
            }
            const focusable = Array.from(
              document.querySelectorAll<HTMLElement>(
                'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
              ),
            ).filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
            const index = focusable.indexOf(button);
            const previous = focusable[index - 1];
            if (!previous) throw new Error(`No preceding keyboard stop before the ${label} stage`);
            previous.focus();
          });
          await page.keyboard.press("Tab");
          await expect(target).toBeFocused();
          await expect(target).toHaveCSS("outline-offset", "-3px");
        };

        await capture(page, "manifest-stage-boarding-focus", scheme, {
          beforeShot: async () => {
            await focusByTab("Boarding");
            await expect(boarding).toBeFocused();
          },
        });
        await capture(page, "manifest-stage-home-focus", scheme, {
          beforeShot: async () => {
            await focusByTab("Home");
            await expect(home).toBeFocused();
          },
        });
      });

      if (scheme === "light") {
        test.describe("a manifest past both capacities", () => {
          test.use({
            storageState: { cookies: [], origins: [] },
            privateShopSlug: "manifest-over-capacity-visual",
            privateShopFacts: ["troublePanels", "manifestOverCapacity"],
          });
          test("the manifest keeps both capacity warnings distinct", async ({
            page,
            privateShop,
          }) => {
            const manifestOverCapacity = factValue(privateShop.values, "manifestOverCapacity");

            const confirmed = liveRosterConfirmation(page);
            await page.goto(
              `/shop/${privateShop.slug}/trips/${manifestOverCapacity.tripId}/manifest`,
            );
            await page
              .getByRole("button", { name: staffCopy("manifest.deck.attention"), exact: true })
              .click();
            await expect(
              page.getByText(/beyond the passenger capacity set for this trip/),
            ).toBeVisible();
            await expect(
              page.getByText(/beyond the total capacity set for this boat, crew included/),
            ).toBeVisible();
            await confirmed;
            await capture(page, "manifest-over-capacity-warnings", scheme);
          });
        });
      }

      /**
       * The buddy-team builder (ADR 20260804-buddy-teams): any team size, crew marked on the
       * divemaster-led trio, per-member removal. The Boat tab's sheet carries no panel.
       */
      test(`the manifest's buddy-team builder renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripPhase(page, "ready");
        const panel = page.locator("section", {
          has: page.getByRole("heading", { name: "Buddy teams" }),
        });
        // The panel rests collapsed; open it as a staffer would.
        await panel.locator("summary").first().click();
        await expect(panel.getByText("Keiko Tanaka (crew)", { exact: true })).toBeVisible();
        await panel.scrollIntoViewIfNeeded();
        await capture(page, "manifest-buddy-teams-panel", scheme);
      });

      // H-20260724-certification-levels-agency-rules: a site past the seeded 12 m reaches 105 ft, and the
      // cards do not establish junior status, so the roster asks the crew to verify each limit, as an
      // advisory. No revert: the reset re-seeds `dive_sites` before every test.
      test(`the roster's depth warning renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // One briefing save, then board, trip and Guests.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.goto("/shop/blue-mantis/dive-sites");
        const siteHref = await page
          .getByRole("link", { name: "Molasses Reef", exact: true })
          .first()
          .getAttribute("href");
        if (!siteHref) throw new Error("no dive-site link for Molasses Reef");
        // A full navigation lets the site editor hydrate before the first fill.
        await page.goto(siteHref);
        await page.getByLabel(/Maximum depth/).fill("105");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText(staff("diveSites.edit.savedNotice"))).toBeVisible();
        await page.goto(siteHref);
        await expect(page.getByLabel(/Maximum depth/)).toHaveValue("105");

        await openReefTrip(page);
        await openTripTab(page, "Trip");
        // At Check-in the depth check rides each guest's row; the sentence is on the guest opened.
        await expect(
          page
            .locator('[data-fix-group="toCome"] li')
            .filter({ hasText: staffCopy("trips.fixList.reason.depth") })
            .first(),
        ).toBeVisible();
        const june = await rosterRow(page, "June Park");
        await expect(
          june.getByText(staffCopy("trips.roster.depthVerificationCard"), { exact: false }),
        ).toBeVisible();
        await capture(page, "trip-guests-depth-warning", scheme);
      });

      // Deleting a private note lands behind an undo toast (docs/design/principles.md §7). Its own test so the
      // note never leaks into another capture.
      test(`the roster's note-delete undo toast renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // Board → trip → Guests, then an add and a delete round-trip.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripTab(page, "Trip");
        const row = await rosterRow(page, "Priya Sharma");
        const noteBody = "Visual regression seed note for the undo toast.";
        await openRosterNotes(row);
        await row.getByLabel(staff("trips.roster.addNoteLabel")).fill(noteBody);
        await row.getByRole("button", { name: staff("trips.roster.addPrivateNote") }).click();
        // Adding a note does not navigate: the note appearing is the confirmation.
        await row.getByText(noteBody).waitFor();

        // The disclosure is still open, hence the helper, which checks before clicking.
        await openRosterNotes(row);
        await row.getByRole("button", { name: staff("trips.roster.delete") }).click();
        await page.getByText(staff("trips.roster.noteDeletedToast")).waitFor();
        await capture(page, "trip-guests-note-undo", scheme);
      });

      /**
       * **The boat's cert gate, refused, on the staff surface** (ADR 20260803-trip-admission-at-booking).
       * Two captures for two structurally different sentences: a level refusal names both rungs and offers
       * no card to add; a card refusal names the missing specialty. The seed lets each boat refuse for one reason.
       */
      test(`the roster's level refusal renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // A board crawl to a day-31 departure, then a real seating attempt.
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER);
        // Diego's verified Open Water card means the refusal can only be about the rung.
        await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Diego+Alvarez`);
        await addFoundGuest(page, "Diego Alvarez");
        await page.getByText(levelRefusalCopy).waitFor();
        await capture(page, "trip-guests-refusal-level", scheme);
      });

      test(`the roster's missing-card refusal renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await seededTripId(page, "blue-mantis", DEEP_CHARTER);
        // Odile holds the top rung and no specialty card.
        await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Odile+Marchand`);
        await addFoundGuest(page, "Odile Marchand");
        await page.getByText(deepCardRefusalCopy).waitFor();
        await capture(page, "trip-guests-refusal-card", scheme);
      });

      /**
       * A course session's requirements: the gate its site carries, saying it never blocks enrolment, with
       * no form, since the rules come from the course and the site.
       */
      test(`a course session's requirements render true to the design (${scheme})`, async ({
        page,
      }) => {
        // A board crawl out to the day-29 session, then the capture.
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await seededTripId(page, "blue-mantis", AOW_COURSE);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?phase=filling`);
        const courseAdmission = staffCopy("trips.clock.filling.courseCard", {
          level: staffCopy("shared.readiness.certificationLevels.open_water"),
        });
        await expect(page.getByText(courseAdmission).first()).toBeVisible();
        await capture(page, "trip-filling-course-admission", scheme);
        await openTripAboutRow(page, "Who can book");
        await expect(page.locator("details#requirements")).toContainText(courseAdmission);
        await page
          .locator("details#requirements")
          .getByText(/never blocks? enrollment/)
          .first()
          .waitFor();
        await capture(page, "trip-manage-course-requirements", scheme);
      });
    });
  });
}
