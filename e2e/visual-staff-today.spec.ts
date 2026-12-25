import { factValue } from "./fact-values";
import { eveningAnswer } from "./wire-shapes";

/** Visual captures: the staff day: Today, the desk, the counter, the evening and the staffing week. */

import { staffTranslator } from "../src/i18n/staff-messages";
import { clearCourseForms } from "./course-form-only";
import {
  bookOpenWaterSession,
  requireCourseForm,
  scheduleCrewedOpenWaterSession,
  writeCourseForm,
} from "./course-session-helpers";
import { manifestRow, offlineCopySaved, openDeckDetails } from "./deck-helpers";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { expectFolioRemedyGeometry } from "./folio-remedy-geometry";
import { counterPath, daysFromNow, openCounterFor, STAFF_DAY_HEADING } from "./helpers";
import { guestAction, openBookingActions, openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { todayCatchUpScenario } from "./today-catch-up-helper";
import { createTrip, seatFromRoster, seededTripId } from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import {
  capture,
  diverCopy,
  installVisualBuildGuard,
  registerExpectedVisualCapture,
  staffCopy,
} from "./visual-harness";
import { liveRosterConfirmation, SAILED_TRIP } from "./visual-scenes";
import { logArrivalFocus } from "./visual-state-diagnostics";
import { openPaperWaiverForm } from "./waiver-helpers";

const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    // A visual-only mint keeps the header identity stable; this scope has its own private-shop login.
    test.describe("private demo", () => {
      test.use({ privateShopSlug: `demo-first-arrival-${scheme}`, privateShopDemo: true });

      test(`the demo's first-arrival choices render true to the design (${scheme})`, async ({
        page,
        privateShop,
      }) => {
        await page.goto(`/shop/${privateShop.slug}`);
        await page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING }).waitFor();
        const starts = page.getByRole("region", { name: diverCopy("demo.startTitle") });
        await expect(starts).toBeVisible();
        for (const key of ["demo.startCaptain", "demo.startDesk", "demo.startDiver"] as const) {
          await expect(
            starts.getByRole("button", { name: diverCopy(key), exact: true }),
          ).toBeVisible();
        }
        await capture(page, "demo-first-arrival", scheme);
      });
    });

    test.describe("staff", () => {
      signedInAsOwner();

      /** **Crew get a dock time of their own** (H-20261022-crew-arrive-before-divers), 30 minutes before the divers. */
      test.describe("as the captain", () => {
        signedInAs("captain");

        test(`a captain's week names the crew's own dock time (${scheme})`, async ({ page }) => {
          await page.goto("/shop/blue-mantis");
          await page.getByRole("heading", { name: "Your week" }).waitFor();
          await page
            .getByText(/At the dock\s\d{1,2}:\d\d\s[AP]M\s· leaves/)
            .first()
            .waitFor();
          const arrivals = page.getByRole("searchbox", {
            name: staffCopy("shopHome.arrivals.label"),
          });
          await expect(arrivals).toHaveAttribute("data-hydrated", "true");
          await expect(arrivals).toBeFocused();
          await capture(page, "today-captain-your-week", scheme, {
            beforeScreenshot: async () => {
              await expect(arrivals).toBeFocused();
            },
          });
        });
      });

      test(`Today catches up on a walk-in (${scheme})`, async ({
        browser,
        page,
        workerBaseURL,
      }) => {
        const { reader, readerContext } = await todayCatchUpScenario(browser, page, workerBaseURL);
        try {
          await expect(reader.getByRole("region", { name: /Since / })).toContainText(
            "Today Catchup Diver took a seat.",
          );
          await capture(reader, "today-catch-up", scheme, {
            beforeScreenshot: async () => {
              await expect(
                reader.getByRole("alertdialog", { name: staff("shared.sessionIdle.title") }),
              ).toHaveCount(0);
              await expect(reader.getByRole("region", { name: /Since / })).toContainText(
                "Today Catchup Diver took a seat.",
              );
            },
          });
        } finally {
          await readerContext.close();
        }
      });

      test(`the day spine renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis");
        await page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING }).waitFor();
        const arrivals = page.getByRole("searchbox", {
          name: staffCopy("shopHome.arrivals.label"),
        });
        await logArrivalFocus(page, "before-capture");
        await expect(arrivals).toHaveAttribute("data-hydrated", "true");
        await expect(arrivals).toBeFocused();
        await capture(page, "today", scheme, {
          beforeScreenshot: async () => {
            await logArrivalFocus(page, "before-screenshot");
            await expect(arrivals).toHaveAttribute("data-hydrated", "true");
            await expect(arrivals).toBeFocused();
          },
        });
      });

      if (scheme === "light") {
        test("grouped departure links have a usable touch target and keyboard focus", async ({
          page,
        }) => {
          for (const width of [390, 1280]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto("/shop/blue-mantis");
            await expect(page.locator("#arrival-search")).toHaveAttribute("data-hydrated", "true");
            const link = page.locator('#needs-you h3 a[href*="/trips/"]').first();
            await expect(link).toBeVisible();
            const box = await link.boundingBox();
            expect(box?.height).toBeGreaterThanOrEqual(44);
            await link.focus();
            await page.keyboard.press("Shift+Tab");
            await page.keyboard.press("Tab");
            await expect(link).toBeFocused();
          }
        });
      }

      test(`a course station shows the course total (${scheme})`, async ({ page }) => {
        await createTrip(page, {
          course: "Open Water Diver",
          title: "Course price check",
          date: daysFromNow(1),
          departsAt: "08:00",
          returnsAt: "17:00",
        });
        await page.goto("/shop/blue-mantis");
        await page
          .locator("summary")
          .filter({ hasText: /^Tomorrow · / })
          .first()
          .click();
        const station = page
          .locator("li")
          .filter({ has: page.getByRole("heading", { name: "Course price check" }) });
        await expect(station).toContainText("$709");
        await capture(page, "today-course-price", scheme);
      });

      test(`the help editor opens beneath its person summary (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis");
        await page
          .getByRole("button", { name: staffCopy("today.helpRequest.arrangeHelp"), exact: true })
          .click();
        await expect(page.locator('select[name="helperPersonId"]')).toBeVisible();
        await capture(page, "today-help-request-editor", scheme);
        await page.locator('select[name="helperPersonId"]').press("Escape");
        await expect(
          page.getByRole("button", {
            name: staffCopy("today.helpRequest.arrangeHelp"),
            exact: true,
          }),
        ).toBeFocused();
      });

      // **Which boat is this diver on?** One row per booking, opening that boat's Trip page at the diver.
      test(`the arrival lookup renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis?q=Priya%20Sharma");
        await expect(
          page.getByRole("searchbox", { name: staffCopy("shopHome.arrivals.label") }),
        ).toBeFocused();
        await page
          .getByRole("link", { name: /check-in for Priya Sharma$/ })
          .first()
          .waitFor();
        await capture(page, "today-arrival-lookup", scheme);
        if (scheme === "light") {
          // The two-column seam once squeezed this label while its count stayed fixed-width.
          await page.setViewportSize({ width: 640, height: 900 });
          const horizon = page.getByRole("heading", { name: "This week", exact: true });
          await expect(horizon).toBeVisible();
          expect(
            await horizon.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true);
          registerExpectedVisualCapture("e2e/screenshots/today-arrival-lookup-light-vw-640.png");
          await page.screenshot({
            path: "e2e/screenshots/today-arrival-lookup-light-vw-640.png",
            fullPage: true,
          });
        }
      });

      // A diver who told the shop they are running late, through the opt-in trouble state.
      test(`a running-late diver in the arrival lookup renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "runningLate"]);
        expect(seeded).toHaveProperty("runningLate");
        await page.goto("/shop/blue-mantis?q=Priya%20Sharma");
        await page
          .getByText(/^Running late, said /)
          .first()
          .waitFor();
        // Today's catch-up line shows only if an earlier test in this worker opened Today: clear it.
        const gotIt = page.getByRole("button", { name: "Got it" });
        if (await gotIt.isVisible()) {
          await gotIt.click();
          await expect(gotIt).toHaveCount(0);
        }
        await capture(page, "today-arrival-lookup-running-late", scheme);
      });

      // The captain's half: a quiet line under the name on the dock roll call.
      test(`a running-late diver on the manifest renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "runningLate"]);
        const runningLate = factValue(seeded, "runningLate");
        const confirmed = liveRosterConfirmation(page);
        await page.goto(`/shop/blue-mantis/trips/${runningLate.tripId}/manifest`);
        await manifestRow(page, "Priya Sharma");
        await expect(page.getByText(/^Running late, said /).first()).toBeVisible();
        await confirmed;
        await capture(page, "manifest-running-late", scheme);
      });

      /**
       * **The identity menu, open**: Settings, the language choices and Sign out. It closes on pointerdown
       * outside, Escape or navigation, none of which `capture()` does; the test closes it with Escape.
       */
      test(`the identity menu, open, renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis");
        await page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING }).waitFor();
        const trigger = page.locator("[data-identity-menu]");
        await trigger.click();
        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        // The language rows are what the panel renders once mounted.
        await page.getByRole("button", { name: "Español" }).waitFor();
        await capture(page, "identity-menu-open", scheme);
        await page.keyboard.press("Escape");
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
      });

      /** **The demo banner's "Switch role" menu, open**, left open for the shot. */
      test(`the demo's role menu, open, renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis");
        await page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING }).waitFor();
        await page.getByRole("button", { name: /^Switch role/ }).click();
        await page.getByRole("button", { name: "Switch to Instructor" }).waitFor();
        await capture(page, "demo-role-menu", scheme);
      });

      /**
       * **A student signing a course form** (ADR 20261008-course-forms), reached the shop's way: write a
       * form, choose it for Open Water, schedule a crewed session, book it signed out. The body is the
       * shop's text in a pre-wrapped block, so its line breaks are the thing to watch.
       */
      test(`the course form signing page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const formTitle = "Safe diving practices";
        await writeCourseForm(
          page,
          formTitle,
          "I will dive within the limits of my training and plan every dive with my buddy.\n\nI will tell the instructor before any session if anything about my health changes.",
        );
        await clearCourseForms(page, "open-water-diver");
        await requireCourseForm(page, "open-water-diver", formTitle);
        // 24 days out, clear of the seeded sessions whose crew would clash.
        await scheduleCrewedOpenWaterSession(page, "Open Water Diver — forms", 24);
        await page.context().clearCookies();
        const readyPath = await bookOpenWaterSession(
          page,
          "Visual Regression Diver",
          `visual-regression-forms-${scheme}@example.com`,
        );
        await page.goto(`${readyPath}/forms`);
        await expect(page.getByRole("heading", { level: 1, name: formTitle })).toBeVisible();
        await capture(page, "course-form-sign", scheme);
      });

      /**
       * **Today once a blocked diver is on the boat**: the Needs you row takes the danger-toned "Aboard"
       * kind and keeps the blocker and its fix. `blockedAboard` boards Diego Alvarez, then supersedes his
       * release, so the row reads "Signed waiver lapsed".
       */
      test(`a station names a blocker aboard (${scheme})`, async ({ page, request }) => {
        // Through the trouble-states route: the app's gate offers a blocked diver no boarding button. In
        // production a diver boards while clear and then becomes blocked, since readiness is live.
        await seedFacts(request, ["troublePanels", "blockedAboard"]);
        await page.goto("/shop/blue-mantis");
        // This row is what the capture exists for.
        await page
          .getByRole("listitem")
          .filter({ hasText: staffCopy("today.actionKind.blocked_aboard") })
          .filter({ hasText: staffCopy("today.blockerRow.waiverLapsed", { count: 1 }) })
          .first()
          .waitFor();
        await capture(page, "today-blocked-aboard", scheme);
      });

      /** **Failed emails to several people are one row**, with one Resend button. The seed sends only successes. */
      test(`failed emails batch into one row (${scheme})`, async ({ page, request }) => {
        await seedFacts(request, ["troublePanels", "failedEmails"]);
        await page.goto("/shop/blue-mantis");
        await page
          .getByRole("button", { name: staff("today.email.resendConfirmations") })
          .waitFor();
        // The search takes its initial focus once ArrivalSearch hydrates; photograph that focused state.
        const search = page.locator("#arrival-search");
        await expect(search).toHaveAttribute("data-hydrated", "true");
        await expect(search).toBeFocused();
        await capture(page, "today-failed-emails", scheme, {
          beforeScreenshot: async () => {
            await expect(search).toBeFocused();
            await expect(page.locator("#arrival-search:focus-visible")).toBeVisible();
          },
        });
      });

      /**
       * **A full boat nobody has counted the crew on**: a named crew member has no result, so the station
       * holds back the celebration with a warning-toned line.
       */
      test(`a station holds back the confetti for an uncounted crew (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "crewUncounted"]);
        await page.goto("/shop/blue-mantis");
        // The destination's own words, not a timing guess.
        await page.getByText(/crew roll call is still open/).waitFor();
        await capture(page, "today-crew-uncounted", scheme);
      });

      /**
       * **A crew member on two of today's boats** (H-20260916-may-one-hull-carry): `crewClash` slides a
       * departure onto today's through `moveTrip`, the one door into the state.
       */
      test(`today names a crew member on two boats at once (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "crewClash"]);
        await page.goto("/shop/blue-mantis");
        // The destination's own words, not a timing guess.
        await page.getByText(staff("today.actionKind.crew_clash")).first().waitFor();
        await capture(page, "today-crew-clash", scheme);
      });

      /** **One hull on two departures at once** (H-20260916-may-one-hull-carry): Today says it once, on the earlier departure. */
      test(`today names a boat on two departures at once (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "boatClash"]);
        await page.goto("/shop/blue-mantis");
        await page.getByText(staff("today.actionKind.boat_clash")).first().waitFor();
        await capture(page, "today-boat-clash", scheme);
      });

      /**
       * **The same clash with both boats two hours out** (H-20260916-may-one-hull-carry): the sailed row
       * files at the desk in Needs you, naming its own boat.
       */
      test(`today names a boat that left with a crew clash (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "crewClashSailed"]);
        expect(seeded.crewClashSailed).toBeTruthy();
        await page.goto("/shop/blue-mantis");
        // The destination's own words, not a timing guess.
        await page.getByText(staff("today.actionKind.crew_clash_sailed")).first().waitFor();
        await capture(page, "today-crew-clash-sailed", scheme);
      });

      // The phone's More menu exists only below `lg`; the 1280 image is the plain page.
      test(`the phone's More menu (${scheme})`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/shop/blue-mantis");
        await page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING }).waitFor();
        await page
          .getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true })
          .getByRole("button", { name: staff("shared.shopSections.more") })
          .click();
        await page.getByRole("link", { name: staff("shared.shopSections.money") }).waitFor();
        await capture(page, "nav-more", scheme);
      });

      // The counter: a departure's Trip page with arrivals open, reached by arrival lookup. Priya Sharma is
      // seeded blocked inside the arrivals window, so the frame holds a blocked row and cleared rows.
      test(`the desk on a departure's Trip page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        const tripId = await openCounterFor(page, "blue-mantis", "Priya Sharma");
        await page.goto(`/shop/blue-mantis/trips/${tripId}#roster`);
        await page.locator("[data-guest-folios]").waitFor();
        await capture(page, "trip-desk", scheme);
      });

      // The desk's settled state: a departure that is home is a record, every seat filed by the roll call,
      // with nothing to clear. The seeded dawn boat keeps this independent of the roll-call action.
      test(`the desk's settled boat renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", SAILED_TRIP);
        await page.goto(counterPath("blue-mantis", tripId));
        await page.getByRole("heading", { level: 1, name: SAILED_TRIP }).waitFor();
        await page.getByRole("heading", { name: /^Sailed · \d+$/ }).waitFor();
        await capture(page, "trip-desk-checked", scheme);
      });

      // The same record with a seat the dock never counted, so all three bands stand on one departure.
      test(`a finished boat's record with an uncounted seat renders true to the design (${scheme})`, async ({
        page,
      }) => {
        const seeded = await seedFacts(page.request, ["troublePanels", "uncountedSeat"]);
        const uncountedSeat = factValue(seeded, "uncountedSeat");
        await page.goto(counterPath("blue-mantis", uncountedSeat.tripId));
        await page.getByRole("heading", { level: 1, name: SAILED_TRIP }).waitFor();
        await page.getByRole("heading", { name: /^Sailed · \d+$/ }).waitFor();
        await page.getByRole("heading", { name: /^Didn’t sail · \d+$/ }).waitFor();
        await page.getByRole("heading", { name: /^Not counted at the dock · 1$/ }).waitFor();
        await capture(page, "trip-record-uncounted", scheme);

        // Remove on that seat (H-20261015-aboard-diver-removal-at): held as possibly carried, never sailed.
        const row = await rosterRow(page, uncountedSeat.personName);
        await openRosterDetails(row);
        await openBookingActions(row);
        await guestAction(row, "Cancel booking");
        await row.getByRole("status").filter({ hasText: "at the dock, so the boat may" }).waitFor();
        await expect(
          row.getByRole("button", { name: staff("trips.roster.removeBookingConfirmButton") }),
        ).toHaveCount(0);
        await capture(page, "trip-remove-uncounted-refused", scheme);
      });

      // **Remove on a diver marked aboard a boat that has left** (H-20261015-aboard-diver-removal-at):
      // it says why it will not, with nothing to confirm.
      test(`Remove on a diver marked aboard says why it will not (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", SAILED_TRIP);
        await page.goto(counterPath("blue-mantis", tripId));
        await page.getByRole("heading", { name: /^Sailed · \d+$/ }).waitFor();
        const name = await page
          .locator('#roster a[href^="/shop/blue-mantis/divers/"]')
          .first()
          .innerText();
        const row = await rosterRow(page, name);
        await openRosterDetails(row);
        await openBookingActions(row);
        await guestAction(row, "Cancel booking");
        await row.getByRole("status").filter({ hasText: "sailed on this departure" }).waitFor();
        await expect(
          row.getByRole("button", { name: staff("trips.roster.removeBookingConfirmButton") }),
        ).toHaveCount(0);
        await capture(page, "trip-remove-aboard-refused", scheme);
      });

      /**
       * **The desk's refused paper release.** The guardian fields render only for a diver the co-signature
       * rule asks it of, and no seeded diver is both blocked and a minor: `blockedMinor` supersedes Lena
       * Fischer's release. The refusal is the row's own `useActionState` answer, so every assertion is
       * scoped to that row.
       */
      test(`the desk's refused paper release renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "blockedMinor"]);
        const blockedMinor = factValue(seeded, "blockedMinor");

        await page.goto(counterPath("blue-mantis", blockedMinor.tripId));
        const row = await rosterRow(page, "Lena Fischer");
        await expect(row).toHaveAttribute("id", `booking-${blockedMinor.bookingId}`);
        await openRosterDetails(row);
        const paperTrigger = row.getByRole("button", {
          name: staff("shared.paperWaiver.markSignedOnPaper"),
        });
        await capture(page, "trip-desk-waiver-paper-closed", scheme, {
          beforeShot: async () => {
            await expect(paperTrigger).toBeVisible();
            const triggerBounds = await paperTrigger.boundingBox();
            // From `sm` it keeps the compact action column; on a phone the doors go under the words.
            if ((page.viewportSize()?.width ?? 0) >= 640) {
              expect(triggerBounds?.width).toBeLessThanOrEqual(176);
            } else {
              expect(triggerBounds?.height).toBeLessThanOrEqual(48);
            }
          },
        });
        await openPaperWaiverForm(row);
        await row
          .getByLabel("I have this diver’s signed release on file", { exact: false })
          .filter({ visible: true })
          .check();
        await row.getByLabel(staff("shared.paperWaiver.guardianNameLabel")).fill("Lena Fischer");
        await row
          .getByLabel(staff("shared.paperWaiver.guardianRelationshipLabel"))
          .selectOption("parent");
        await row
          .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
          .click();
        await expect(row.getByText("The co-signer’s name is the diver’s own")).toBeVisible();
        // Still open, with the field the message is about: the half that needs a minor.
        await expect(row.getByLabel(staff("shared.paperWaiver.guardianNameLabel"))).toBeVisible();
        // ...and the way through the refusal names, which only this refusal draws.
        await expect(
          row.getByLabel("This co-signer and this diver have the same name", { exact: false }),
        ).toBeVisible();
        await capture(page, "trip-desk-waiver-refused", scheme, {
          beforeShot: () => expectFolioRemedyGeometry(row.locator("form:has([name=guardianName])")),
        });
      });

      /**
       * **A held seat's identity confirm, armed** (H-20260724-one-person-per-email): `InlineConfirm`'s
       * message mode inside a blocked roster row. The unarmed half is `trip-guests-identity`. Seeded
       * through the `identityHeld` fact: the flag moves readiness, which every blocked count reads.
       */
      test(`a held seat's identity confirm renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "identityHeld"]);
        const identityHeld = factValue(seeded, "identityHeld");

        await page.goto(counterPath("blue-mantis", identityHeld.tripId));
        const row = await rosterRow(page, identityHeld.diver);
        await row.getByRole("button", { name: `Same person as ${identityHeld.diver}` }).click();
        // Waited on by the consequence sentence the tap reveals: the frame's subject.
        await expect(
          row.getByText(`Confirm this booking is ${identityHeld.diver}?`, { exact: false }),
        ).toBeVisible();
        await capture(page, "trip-desk-identity-held", scheme);
      });

      /**
       * **"Not here", open**: the door opens when the boat leaves without the diver and shuts with the
       * arrivals window, which no seeded departure holds at the frozen clock. So the flow sells a seat on a
       * boat still ahead, clears the release, and sends the boat out (`departTrip` fact).
       *
       * Two frames, because the tap is two claims (`noShowClaim`): ten minutes out a seat the shop can
       * still sell, ninety minutes out a boat that left without them. Both photograph the restraint: the
       * door stays under the check-in tap, the only large target on the row.
       */
      test(`the counter's not-here door renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        // A departure, a sale and a release recorded before anything is shot.
        test.setTimeout(FLOW_TIMEOUT_MS);
        const title = "Dock Call Two-Tank";
        await createTrip(page, {
          title,
          date: daysFromNow(0),
          // 09:45 against the frozen 09:30: still ahead, so the seat can be sold. One seat, one row.
          departsAt: "09:45",
          returnsAt: "12:00",
          capacity: 1,
        });
        const tripId = await seededTripId(page, "blue-mantis", title);

        // Odile Marchand is seeded carded and booked on nothing, so she arrives blocked on the release alone.
        await seatFromRoster(page, tripId, "Odile Marchand");

        // Past the departure, inside the hour a late boat is allowed: the seat half of the door.
        const depart = async (minutesAgo: number) => {
          await seedFacts(request, [{ name: "departTrip", tripId, minutesAgo }]);
        };
        await depart(10);

        await page.goto(counterPath("blue-mantis", tripId));
        const deskRow = async () => {
          // Wait for the real guest masthead, or rosterRow can return before it unfolds.
          await expect(page.locator("[data-guest-folios]").filter({ visible: true })).toBeVisible();
          return rosterRow(page, "Odile Marchand");
        };
        const row = await deskRow();
        await openRosterDetails(row);
        await openPaperWaiverForm(row);
        await row
          .getByLabel("I have this diver’s signed release on file", { exact: false })
          .filter({ visible: true })
          .check();
        await row
          .getByRole("button", { name: staff("shared.paperWaiver.recordPaperSignature") })
          .click();
        // The door is offered under a ready row's check-in tap and nowhere else.
        await expect(row.getByRole("button", { name: "Check in Odile Marchand" })).toBeVisible();

        await openRosterDetails(row);
        await guestAction(row, "Not here");
        await expect(row.locator('[data-guest-sheet="not-here"]')).toBeVisible();
        await capture(page, "trip-desk-no-show", scheme);

        // Ninety minutes past its departure the door asks the other question; nothing else on the row moves.
        await depart(90);
        await page.goto(counterPath("blue-mantis", tripId));
        const sailedRow = await deskRow();
        await openRosterDetails(sailedRow);
        // Hydrated before the tap: a summary tapped on the server's markup did not stay open.
        await expect(page.locator("[data-check-in-queue]")).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await guestAction(sailedRow, "Not here");
        await expect(sailedRow.locator('[data-guest-sheet="not-here"]')).toBeVisible();
        await capture(page, "trip-desk-no-show-sailed", scheme);
      });

      /**
       * **"Turned away", open and then recorded** (H-20261015-who-may-turn-someone): Odile arrives blocked
       * on the release, and the recorded row sits in its own group with move and refund doors.
       */
      test(`the counter's turned-away door renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const title = "Turned Away Two-Tank";
        await createTrip(page, {
          title,
          date: daysFromNow(0),
          departsAt: "09:45",
          returnsAt: "12:00",
          capacity: 1,
        });
        const tripId = await seededTripId(page, "blue-mantis", title);
        await seatFromRoster(page, tripId, "Odile Marchand");

        await page.goto(counterPath("blue-mantis", tripId));
        await expect(page.locator("[data-check-in-queue]")).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        const row = await rosterRow(page, "Odile Marchand");
        await openRosterDetails(row);
        await guestAction(row, "Turn away");
        await expect(row.getByRole("button", { name: "Turn Odile Marchand away" })).toBeVisible();
        await capture(page, "trip-desk-turn-away", scheme);

        await row.getByRole("button", { name: "Turn Odile Marchand away" }).click();
        await expect(
          row.getByText("Seen at the desk, turned away: waiver", { exact: true }),
        ).toBeVisible();
        await capture(page, "trip-desk-turned-away", scheme);
      });

      // **The home's evening reading**: every station settled, with the day's takings. The `evening` fact
      // moves the day's departures behind the frozen clock rather than moving the clock.
      test(`the home's evening renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        // A seed write and a full-page shot.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await seedFacts(request, ["evening"]);
        await page.goto("/shop/blue-mantis");
        await page.getByRole("region", { name: staff("closeout.takings.heading") }).waitFor();
        await capture(page, "today-evening", scheme);
      });

      // **The evening after the counting**, the only surface reaching `spine.allHome`: every station's
      // status must be `all_home`, which `heads=closed` seeds. A second capture so the uncounted evening
      // keeps its own baseline; the two differ by exactly one line.
      test(`the evening's all-home moment renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        // A seed write that closes every count on the day, then a full-page shot.
        test.setTimeout(FLOW_TIMEOUT_MS);
        await seedFacts(request, [{ name: "evening", heads: "closed" }]);
        await page.goto("/shop/blue-mantis");
        // Waited on by its own words: a shot before it renders would be `today-evening` again.
        await page.getByText(/^All boats are home:/).waitFor();
        await capture(page, "today-all-home", scheme);
      });

      test(`a counted overdue boat still reads out (${scheme})`, async ({ page, request }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const { evening } = await seedFacts(request, [{ name: "evening", heads: "closed" }]);
        const id = eveningAnswer.parse(evening).departures[0]?.id;
        if (!id) throw new Error("the evening fixture moved no departures");
        await page.goto(`/shop/blue-mantis/trips/${id}/manifest`);
        await offlineCopySaved(page);
        await openDeckDetails(page);
        const underway = page.getByRole("button", { name: "Underway", exact: true });
        await underway.click();
        await expect(underway).toHaveAttribute("aria-pressed", "true");
        await page.goto("/shop/blue-mantis");
        const station = page.getByRole("listitem").filter({
          has: page.locator(`a[href="/shop/blue-mantis/trips/${id}"]`),
        });
        await expect(
          station.getByText(staffCopy("closeout.departures.status.still_out"), { exact: true }),
        ).toBeVisible();
        await capture(page, "today-counted-boat-still-out", scheme);
      });

      // Staffing as a week (ADR 20260827-the-shops-shelves): the demo's own week, with no gap row. Its 390
      // image is the day list the week collapses to below `lg`.
      test(`the staffing week renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/staffing");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await capture(page, "staffing", scheme);
      });

      // Off the current week, the only state that draws "This week" beside the arrows.
      test(`the staffing week pages off the current week (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/staffing?week=2026-07-27");
        await page.getByRole("link", { name: "This week" }).waitFor();
        await capture(page, "staffing-week-next", scheme);
      });

      // **Lost and found**: one item recorded through the dawn boat's form, on the shop's open list.
      test(`lost and found lists what crews found aboard (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", SAILED_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}/manifest`);
        await openDeckDetails(page);
        const form = page.getByTestId("lost-item-form");
        await form
          .getByLabel(staff("desk.lostFound.description"))
          .fill("Blue mask in a black case");
        await form.getByRole("button", { name: staff("desk.lostFound.submit") }).click();
        // The Boat tab's print-only sheet lists it too; wait for the screen's row.
        await page.getByTestId("lost-item").filter({ visible: true }).first().waitFor();
        await page.goto("/shop/blue-mantis/lost-found");
        await page.getByTestId("lost-item").first().waitFor();
        await capture(page, "lost-found", scheme);
      });

      /**
       * A departure the shop had crewed and no longer has, from the opt-in `crewGap` fact: a demo
       * permanently short-handed is a worse demo.
       */
      test(`the staffing week carries a crew gap in its day (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "crewGap"]);
        await page.goto("/shop/blue-mantis/staffing");
        // The destination's own words, not a timing guess.
        await page.getByText(staff("today.actionKind.uncrewed_departure")).first().waitFor();
        await capture(page, "staffing-week-gap", scheme);
      });

      /**
       * **A crew clash standing in the week**, naming the other boat. `setTripCrew` refuses an overlap, so
       * `crewClash` reaches it through `moveTrip`. The healthy week keeps its own baseline.
       */
      test(`the staffing week carries a standing crew clash (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "crewClash"]);
        const crewClash = factValue(seeded, "crewClash");

        // `?week=` snaps any date to its Monday.
        await page.goto(`/shop/blue-mantis/staffing?week=${crewClash.date}`);
        // The destination's own words, not a timing guess.
        await page
          .getByText(/^Also scheduled on /)
          .first()
          .waitFor();
        await capture(page, "staffing-week-crew-clash", scheme);
      });
    });
  });
}
