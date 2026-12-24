/** Visual captures: a shop's public pages: the schedule, embeds, trip, course and dive-site pages. */
import { diverTranslator } from "../src/i18n/messages";
import { cancelEmbeddedDeparture } from "./embed-departure-helpers";
import { factValue } from "./fact-values";
import { expect, makeActivitySafe, test } from "./fixtures";
import { bookASeatAndOpenThread, choosePartySize } from "./helpers";
import { seedFacts } from "./shop-facts";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, diverCopy, installVisualBuildGuard, PHONE_VIEWPORT } from "./visual-harness";
import {
  ADVANCED_CHARTER,
  MINIMUM_SEATS_TRIP,
  publicReefCard,
  REEF_TRIP,
  tripIdWithoutSigningIn,
} from "./visual-scenes";

const diver = diverTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("public", () => {
      // Wait for a real departure card, not the loading skeleton.
      test(`the public schedule renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis");
        await publicReefCard(page).getByRole("link").waitFor();
        await publicReefCard(page).locator("[data-schedule-fact]").waitFor();
        await capture(page, "schedule", scheme);
      });

      test(`the schedule shows room for a party (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis?partySize=4");
        await page.getByRole("combobox", { name: diver("schedule.filters.partySize") }).waitFor();
        await page.locator("form + ul").getByRole("listitem").first().waitFor();
        await capture(page, "schedule-party-size", scheme);
      });

      /**
       * **"What you might see in July"**: silent below eight recorded departures, so the opt-in
       * `monthSightings` state logs eight past ones.
       */
      test(`the shopfront says what the crews have seen this month (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "monthSightings"]);
        await page.goto("/s/blue-mantis");
        await page.getByRole("heading", { name: /^What you might see in / }).waitFor();
        await capture(page, "shopfront-month-sightings", scheme);
      });

      /**
       * **The off-season**: the storefront with nothing to list, the date-request composer open as the one
       * primary and no schedule heading over nothing. `blue-mantis` has a full board, so this empties it.
       */
      test(`the off-season storefront renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["offSeason"]);
        await page.goto("/s/blue-mantis");
        // The card is server-rendered: its heading means the quiet page rendered, not its skeleton.
        await page.getByRole("heading", { name: diver("schedule.offSeason.heading") }).waitFor();
        await capture(page, "schedule-off-season", scheme);
      });

      /**
       * The board read by someone who said what they can dive: departures above their level are dimmed and
       * marked, not removed, which only a capture can tell from missing. `canDive` paints "More filters" open.
       */
      test(`the public schedule marks what a diver cannot dive (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis?canDive=open_water");
        await publicReefCard(page).getByRole("link").waitFor();
        await page.getByText(diver("schedule.filters.aboveLevelChip")).first().waitFor();
        await capture(page, "schedule-above-level", scheme);
      });

      /** **The board read through one of the shop's own words** (ADR 20260904-reef-all-the-way-down): the current chip beside a narrowed list. */
      test(`the public schedule read through a lens renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis?lens=after-dark");
        // The reef charter wears another word, so wait on the earliest "After dark" departure.
        await page
          .locator("li")
          .filter({ hasText: "Sunset Two-Tank — French Reef" })
          .getByRole("link")
          .first()
          .waitFor();
        await capture(page, "schedule-lens", scheme);
      });

      // A dead departure link inside a shop: the shop's header, nav and footer frame it, with one action back
      // to the board. `src/proxy.ts` refuses the URL at the edge and `src/app/not-found.tsx` composes the
      // frame. Waited on by heading name: DiveDay's own 404 shell has an `<h1>` too.
      test(`a dead link inside a shop renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/trips/00000000-0000-4000-8000-000000000000");
        await page.getByRole("heading", { name: diver("notFound.shop.heading") }).waitFor();
        await capture(page, "shop-not-found", scheme);
      });

      // The unsupported-language band: `de-DE` has no bundle, so the band appears under the shop header.
      test.describe("unsupported language", () => {
        test.use({ locale: "de-DE" });

        test(`the schedule's language-fallback band renders true to the design (${scheme})`, async ({
          page,
        }) => {
          await page.goto("/s/blue-mantis");
          await publicReefCard(page).getByRole("link").waitFor();
          await capture(page, "schedule-language-fallback", scheme);
        });
      });

      // The embed's compact surface (ADR 20260726-schedule-embed). Without the settle wait this once shot an
      // empty document, viewport-tall.
      test(`the embedded schedule renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/embed/calendar");
        await publicReefCard(page).getByRole("link").waitFor();
        await capture(page, "schedule-embed", scheme);
      });

      /**
       * The embed catalogue's framed widgets, at their own routes, with the demo shop's brand. The departure
       * card takes the next public departure off the grid, so a re-seed does not break it.
       */
      test(`the embed grid renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/embed/grid");
        await page.getByRole("link", { name: "Book", exact: true }).first().waitFor();
        await capture(page, "embed-grid", scheme);
      });

      test(`the embed departure card renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/embed/grid");
        const href = await page
          .getByRole("link", { name: "Book", exact: true })
          .first()
          .getAttribute("href");
        const tripId = /\/trips\/([^/#?]+)/.exec(href ?? "")?.[1];
        expect(tripId).toBeTruthy();
        await page.goto(`/s/blue-mantis/embed/departure?show=${tripId}`);
        await page.getByRole("link", { name: "Book", exact: true }).waitFor();
        await capture(page, "embed-departure", scheme);
      });

      test(`the cancelled embed departure offers the schedule (${scheme})`, async ({
        page,
        browser,
        staffStorageState,
      }) => {
        const staffContext = await browser.newContext({
          storageState: await staffStorageState("owner"),
        });
        try {
          const staffPage = makeActivitySafe(await staffContext.newPage());
          await cancelEmbeddedDeparture(staffPage, page);
          await capture(page, "embed-departure-cancelled", scheme);
        } finally {
          await staffContext.close();
        }
      });

      test(`the embed course list renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/embed/courses");
        await page.getByRole("link", { name: "Enroll" }).first().waitFor();
        await capture(page, "embed-courses", scheme);
      });

      // The reviews widget: published reviews under the rating, the archive one tap away.
      test(`the embed reviews widget renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/embed/reviews");
        await page.getByRole("link", { name: diver("reviews.allTitle") }).waitFor();
        await capture(page, "embed-reviews", scheme);
      });

      /**
       * **The one place a booking does not end on `/ready`** (ADR 20260820-one-page-after-booking): `/ready/**`
       * is outside the framing allowlist, so the frame stays put and `EmbedBookedNotice` offers one
       * `target="_top"` way out.
       */
      test(`the embedded booking confirmation renders true to the design (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.goto("/s/blue-mantis/embed/calendar");
        await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        // Fixed per scheme: the name renders.
        await page.getByLabel("Name", { exact: true }).fill("Embed Regression Diver");
        await page.getByLabel("Email", { exact: true }).fill(`embed-visual-${scheme}@example.com`);
        await page.getByRole("button", { name: /^Book/ }).click();
        await page.getByRole("heading", { name: /You’ve got a seat/ }).waitFor();
        // Still framed: not a `/ready` that leaked in.
        await expect(page).toHaveURL(/\/embed\/trip\//);
        await capture(page, "booking-confirmed-embed", scheme);
      });

      test(`the embedded trip keeps booking before the full day plan (${scheme})`, async ({
        page,
      }) => {
        await page.setViewportSize(PHONE_VIEWPORT);
        await page.goto("/s/blue-mantis");
        await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
        await page
          .getByRole("heading", { name: diverTranslator("en-US")("trip.theDay") })
          .waitFor();
        await expect(page.getByTestId("trip-site-reviews")).toHaveCount(1);
        await expect(page.getByTestId("trip-site-reviews").locator("li")).toHaveCount(2);
        const embeddedTrip = new URL(page.url());
        embeddedTrip.pathname = embeddedTrip.pathname.replace("/trips/", "/embed/trip/");
        await page.goto(embeddedTrip.href);
        await expect(page).toHaveURL(embeddedTrip.href);
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        const t = diverTranslator("en-US");
        const day = page.getByRole("heading", { name: t("trip.theDay"), exact: true });
        await expect(day).toHaveCount(1);
        await expect(day).toBeVisible();
        await expect(page.locator("#book form")).toBeVisible();
        expect(
          await day.evaluate((heading) => {
            const booking = document.querySelector("#book form");
            return Boolean(
              booking &&
                booking.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
            );
          }),
        ).toBe(true);
        // Molasses and French keep one sightings beat each; the page reader excludes reviews in embeds.
        await expect(page.getByText(t("trip.seen.heading"), { exact: true })).toHaveCount(2);
        await expect(page.getByTestId("trip-site-reviews")).toHaveCount(0);
        await capture(page, "booking-trip-embed", scheme);
      });

      // The seeded reef trip's public page, the pitch's door closed, as a diver meets it (ADR
      // 20260904-reef-all-the-way-down); `booking-pitch-open` below photographs what the door holds.
      // Reached from the standalone schedule: the embed's links open the framed trip page.
      test(`the public trip briefing renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis");
        await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
        await page.getByRole("heading", { name: diver("trip.theDay") }).waitFor();
        // The form is the last section, a Client Component: wait for it to hydrate.
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        const seenLabel = diverTranslator("en-US")("trip.seen.cardLabel");
        await expect(page.getByRole("button", { name: /Southern stingray/ })).toContainText(
          seenLabel,
        );
        await expect(page.getByRole("button", { name: /Green sea turtle/ })).not.toContainText(
          seenLabel,
        );
        await capture(page, "site-briefing", scheme);
        const wildlife = page.locator("[data-pitch-tile] button").first();
        await wildlife.focus();
        await expect(wildlife).toHaveAttribute("aria-expanded", "true");
        await capture(page, "site-briefing-wildlife-open", scheme);
        await page.getByLabel("Email", { exact: true }).fill("avery@gmial.com");
        await page.getByLabel("Email", { exact: true }).press("Tab");
        await page.getByRole("button", { name: /avery@gmail\.com/ }).waitFor();
        await capture(page, "booking-email-correction", scheme);
      });

      /**
       * **A full boat, and the wait list a party joins whole**: the seeded wreck ships 10 of 10, and the
       * wait-list form asks how many divers and only the lead's details.
       */
      test(`a full boat's page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis");
        await page
          .locator("li")
          .filter({ hasText: "Wreck Trip — Spiegel Grove" })
          .getByRole("link", { name: "Wreck Trip — Spiegel Grove" })
          .click();
        await page.getByRole("heading", { name: diver("booking.waitlistHeading") }).waitFor();
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "public-trip-full", scheme);
      });

      test(`a wait-list confirmation renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis");
        await page.getByRole("link", { name: "Wreck Trip — Spiegel Grove" }).click();
        await choosePartySize(page, 2);
        await page.getByRole("textbox", { name: "Name", exact: true }).fill("Astra Waitlist");
        await page.getByRole("textbox", { name: "Email", exact: true }).fill("astra@example.com");
        await page.getByRole("button", { name: diverCopy("booking.waitlistHeading") }).click();
        await page.waitForURL(/\?interest=/);
        await expect(page.getByRole("status")).toContainText(
          diverCopy("booking.waitlistConfirmedHeading", { name: "Astra" }),
        );
        await capture(page, "public-trip-waitlist-confirmed", scheme);
      });

      /**
       * **A first-timer's course session**: the course's own "Your afternoon" under The day, and the rental
       * kit Discover Scuba includes.
       */
      test(`a course session's page carries the afternoon and the gear (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis");
        await page
          .getByRole("link", { name: /Discover Scuba — Pool & Reef/ })
          .first()
          .click();
        const coursePlan = page.getByTestId("trip-course-plan");
        await expect(coursePlan.getByText("Your afternoon")).toBeVisible();
        const copy = diverTranslator("en-US");
        const facts = page.getByRole("region", { name: copy("trip.goodToKnow") });
        for (const key of [
          "trip.providedItems.scubaUnit",
          "trip.rentalItems.mask",
          "trip.rentalItems.wetsuit",
          "trip.rentalItems.fins",
          "trip.rentalItems.diveComputer",
          "trip.personalGear.snorkel",
          "trip.personalGear.boots",
        ] as const) {
          await expect(facts.getByText(copy(key), { exact: true })).toBeVisible();
        }
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "public-trip-course-session", scheme);
      });

      test(`the pitch's door opens onto the whole briefing (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis");
        await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
        await page.getByRole("heading", { name: diver("trip.pitchDoor") }).click();
        // Wait on something only the opened door renders, never a timing guess.
        await expect(page.getByRole("heading", { name: diver("trip.lookFor") })).toBeVisible();
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "booking-pitch-open", scheme);
      });

      /**
       * The trip page on a charter that gates above the shop's default (ADR
       * 20260803-trip-admission-at-booking): the note a diver is refused against. Advanced Drift's day-31
       * departure is off the public schedule's first page, so its id comes from a disposable staff context.
       */
      test(`the public trip page's requirement note renders true to the design (${scheme})`, async ({
        page,
        browser,
        workerBaseURL,
        staffStorageState,
      }) => {
        // A board crawl on a second context, then the capture.
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await tripIdWithoutSigningIn(
          browser,
          workerBaseURL,
          await staffStorageState("owner"),
          ADVANCED_CHARTER,
        );
        await page.goto(`/s/blue-mantis/trips/${tripId}`);
        // One unboxed line, the form's first (ADR 20260827-the-divers-thread).
        await page.getByText(/^This trip is for divers with/).waitFor();
        // Wait for the booking form to hydrate.
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "site-briefing-requirements", scheme);
      });

      /**
       * **"Joining as", with a price per type** (ADR 20261007-participant-types), on today's reef boat
       * through the `mixedBoat` fact.
       */
      test(`the public trip page offers a snorkeler and a rider seat (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "mixedBoat"]);
        const mixedBoat = factValue(seeded, "mixedBoat");
        await page.goto(`/s/blue-mantis/trips/${mixedBoat.tripId}`);
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await expect(page.getByLabel(diver("participants.joiningAs"))).toBeVisible();
        await capture(page, "public-trip-participant-types", scheme);
      });

      /**
       * **A dock day the departure's own legs lay out** (ADR 20260815-per-leg-travel-minutes): the seeded
       * long-range run's second leg outlasts the surface interval, so the gap is named "Ride to the next
       * site". The rhythm lives on the diver's own thread, so the visitor holds a seat to read it; the id
       * comes from a disposable staff context.
       */
      test(`the departure's own legs lay the dock day out (${scheme})`, async ({
        page,
        browser,
        workerBaseURL,
        staffStorageState,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await tripIdWithoutSigningIn(
          browser,
          workerBaseURL,
          await staffStorageState("owner"),
          MINIMUM_SEATS_TRIP,
        );
        await page.goto(`/s/blue-mantis/trips/${tripId}`);
        // Fixed per scheme: the name renders.
        await bookASeatAndOpenThread(
          page,
          `Leg Regression ${scheme === "light" ? "Day" : "Night"}`,
        );
        await page.getByRole("heading", { name: diver("trip.dockDayRhythm") }).waitFor();
        // The beat only a stated leg produces, so the shot is never of a day that fell back to the shop figure.
        await page.getByText(diver("trip.timeline.boatRide")).waitFor();
        await capture(page, "dock-day-legs", scheme);
      });

      // "Upcoming dates" streams last: the signal the whole document has landed.
      test(`the public course page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/courses/open-water-diver");
        await page.getByRole("heading", { name: diver("course.datesHeading") }).waitFor();
        await capture(page, "course-page", scheme);
      });

      // The waiver's medical questions, read-only, linked from "Who can enroll".
      test(`the course's medical questions read before booking (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/courses/discover-scuba-diving");
        await page.getByRole("link", { name: diverCopy("course.medicalQuestionsLink") }).click();
        await expect(page).toHaveURL(
          "/s/blue-mantis/courses/discover-scuba-diving/medical-questions",
        );
        await expect(
          page.getByRole("heading", { name: diverCopy("course.medicalQuestions.title") }),
        ).toBeVisible();
        await expect(page.getByText("I am over 45 years of age.")).toBeVisible();
        await capture(page, "course-medical-questions", scheme);
      });

      test(`the course alternate-date enquiry opens beneath its dates (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis/courses/open-water-diver");
        await page.getByRole("heading", { name: diver("course.datesHeading") }).waitFor();
        const inquiry = page.locator("#get-in-touch");
        await page.locator("#get-in-touch > summary").click();
        await expect(inquiry).toHaveAttribute("open", "");
        await expect(inquiry.getByLabel(diverCopy("inquiry.yourEmail"))).toBeVisible();
        await capture(page, "course-alternate-date-enquiry-open", scheme);
      });

      /**
       * **The place page**: the shop's briefing for one dive site. Molasses Reef is the seed's fullest row;
       * "Next departures here" streams last.
       */
      test(`the public dive-site page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/sites/molasses-reef");
        await page.getByRole("heading", { name: diver("site.page.departuresHeading") }).waitFor();
        // The fleet refuses the maps host, so this is the failed state. The frame asks only once on screen, so
        // scroll it into view first, then back to the top.
        await page.locator("[data-map-state]").first().scrollIntoViewIfNeeded();
        await page.getByText("is not loading.").waitFor();
        await page.evaluate(() => window.scrollTo(0, 0));
        await capture(page, "dive-site-page", scheme);
      });

      test(`the dive-site departures distinguish courses from charters (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis/sites/uscgc-duane");
        const departures = page.locator("#departures");
        const courseTitle = "Advanced Open Water Diver — two-day course";
        await expect(departures.getByText(courseTitle, { exact: true })).toBeVisible();
        await expect(
          departures.getByText("Deep Adventure — USCGC Duane", { exact: true }),
        ).toBeVisible();
        await capture(page, "dive-site-mixed-departures", scheme);
      });

      // The diver's catalog index (ADR 20260803-public-shop-namespace).
      test(`the public course catalog renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/s/blue-mantis/courses");
        await page.getByRole("heading", { level: 1, name: "Courses" }).waitFor();
        await expect(
          page.getByRole("list", { name: diver("courses.index.doorsLabel") }),
        ).toBeVisible();
        await capture(page, "public-courses", scheme);
      });
    });
  });
}
