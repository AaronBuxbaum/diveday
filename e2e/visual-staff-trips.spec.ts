/** Visual captures: a departure: the Trip surface, the deal panel, the manifest, the departure log, incidents and the prep list. */
import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  addGuestForm,
  counterPath,
  createTrip,
  daysFromNow,
  guestAction,
  manifestRow,
  offlineCopySaved,
  openBoatCheck,
  openDeckPerson,
  openPaperWaiverForm,
  openRosterDetails,
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  openTripPhase,
  openTripTab,
  reportTripIncident,
  rosterRow,
  seatFromRoster,
  seededTripId,
} from "./helpers";
import { seedFacts } from "./shop-facts";
import {
  capture,
  deepDiverLogPath,
  FLOW_TIMEOUT_MS,
  installVisualBuildGuard,
  liveRosterConfirmation,
  MINIMUM_SEATS_TRIP,
  openReefTrip,
  REEF_TRIP,
  SURFACE_TIMEOUT_MS,
  staffCopy,
  VISUAL_STEP_BOUNDS,
  waitForHashLanding,
} from "./visual-harness";

const openWaterBelowMinimumCopy = staffTranslator("en-US")(
  "shared.certificationSummary.belowRequirement",
  { value: "Open Water" },
);

/** The "Guest list may be out of date" line is gone, read right before the screenshot. */
async function rosterConfirmedOnScreen(page: Page) {
  await expect(
    page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
  ).toHaveCount(0);
}

/** The real grouping pill replaces the server-rendered selected fill after measurement. */
async function expectPrepGroupingReady(page: Page, label: string) {
  const grouping = page.getByRole("navigation", {
    name: staffCopy("tripPrep.groupLabel"),
    exact: true,
  });
  const current = grouping.getByRole("link", { name: label, exact: true });
  await expect(current).toHaveAttribute("aria-current", "true");
  await expect
    .poll(() =>
      grouping.evaluate((nav) => {
        const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
        return Boolean(
          pill && getComputedStyle(pill).opacity === "1" && pill.getBoundingClientRect().width > 0,
        );
      }),
    )
    .toBe(true);
  let alignmentFailed = false;
  let alignmentError: unknown;
  try {
    await expect
      .poll(() =>
        grouping.evaluate((nav) => {
          const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
          const selected = nav.querySelector<HTMLElement>('[aria-current="true"]');
          if (!pill || !selected) return false;
          const box = selected.getBoundingClientRect();
          const raised = pill.getBoundingClientRect();
          const snap = (value: number) => Math.round(value * devicePixelRatio) / devicePixelRatio;
          return (
            Math.abs(raised.top - snap(box.top)) < 0.05 &&
            Math.abs(raised.bottom - snap(box.bottom)) < 0.05
          );
        }),
      )
      .toBe(true);
  } catch (error) {
    alignmentFailed = true;
    alignmentError = error;
  }
  try {
    // Record only control geometry, to diagnose a future comparison without altering the screenshot.
    const geometry = await grouping.evaluate((nav) => {
      const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
      const selected = nav.querySelector<HTMLElement>('[aria-current="true"]');
      if (!pill || !selected) throw new Error("Prep grouping disappeared before capture");
      const rect = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const style = getComputedStyle(pill);
      return {
        viewport: {
          width: innerWidth,
          height: innerHeight,
          scrollX,
          scrollY,
          dpr: devicePixelRatio,
        },
        nav: rect(nav),
        selected: rect(selected),
        pill: rect(pill),
        pillTop: pill.style.top,
        pillHeight: pill.style.height,
        opacity: style.opacity,
        transform: style.transform,
        animations: pill.getAnimations().map((animation) => animation.playState),
        selectedTransform: getComputedStyle(selected).transform,
        selectedAnimations: selected.getAnimations().map((animation) => animation.playState),
      };
    });
    console.log("diveday-prep-grouping-geometry", JSON.stringify({ label, ...geometry }));
  } catch (error) {
    // A detached page must not replace the original assertion failure.
    if (!alignmentFailed) throw error;
    console.log("diveday-prep-grouping-geometry unavailable");
  }
  if (alignmentFailed) throw alignmentError;
}

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      // The seeded reef trip's surfaces stream a skeleton while their data loads, so every capture waits
      // for real content first.
      test(`a trip's Trip surface renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await page.getByRole("heading", { level: 1, name: /Two-Tank Reef/ }).waitFor();
        await capture(page, "trip-manage", scheme);
      });

      test(`departure Details keeps category labels and actions aligned (${scheme})`, async ({
        page,
      }) => {
        await openReefTrip(page);
        await openTripAbout(page);
        await capture(page, "departure-details-panel", scheme);
      });

      test(`the plan editor stays with the dive plan (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const plan = await openTripAboutRow(page, "Plan");
        await expect(plan.getByLabel("Number of dives")).toBeVisible();
        await capture(page, "departure-plan-editor", scheme);
      });

      test(`meeting point keeps optional arrival guidance disclosed (${scheme})`, async ({
        page,
      }) => {
        await openReefTrip(page);
        const meeting = await openTripAboutRow(page, "Meet");
        await expect(meeting.locator('[name="meetingPointLabel"]')).toBeVisible();
        await capture(page, "departure-meeting-editor", scheme);
      });

      test(`timing has its own explicit save (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const timing = await openTripAboutRow(page, "When");
        await expect(timing.getByLabel("Departs")).toBeVisible();
        await capture(page, "departure-timing-editor", scheme);
      });

      test(`booking and payment has its own explicit save (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const booking = await openTripAboutRow(page, "Price");
        await expect(booking.locator('[name="capacity"]')).toBeVisible();
        await capture(page, "departure-booking-editor", scheme);
      });

      test(`departure details keeps title description and tag together (${scheme})`, async ({
        page,
      }) => {
        await openReefTrip(page);
        const details = await openTripAboutRow(page, "Name and description");
        await expect(details.getByLabel("Title", { exact: true })).toBeVisible();
        await capture(page, "departure-details-editor", scheme);
      });

      test(`boat assignment edits in its own row (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const boat = await openTripAboutRow(page, "Boat");
        await expect(boat.locator('[name="boatId"]')).toBeVisible();
        await capture(page, "departure-boat-editor", scheme);
      });

      /**
       * **The Crew panel with a clash on one of its rows**: a warning line under a name that must not push
       * the row's controls off. Through `crewClash`: the roster refuses to write an overlap.
       */
      test(`a departure's crew panel carries a standing clash (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "crewClash"]);
        const { crewClash } = seeded as {
          crewClash?: { tripId: string; otherTitle: string; date: string };
        };
        if (!crewClash) throw new Error("the fact found no two departures to clash");

        await page.goto(`/shop/blue-mantis/trips/${crewClash.tripId}`);
        await openTripAbout(page);
        await page
          .locator("#crew")
          .getByText(/^Also scheduled on /)
          .first()
          .waitFor();
        await capture(page, "trip-crew-clash", scheme);
      });

      /**
       * A departure that only runs with enough people and has not got them yet (ADR
       * 20260813-minimum-head-count-departures). Seeded four days out with a 48-hour window, so the frozen
       * clock photographs the short state staff can act on, not the about-to-cancel one.
       */
      test(`a short departure shows its minimum head count (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, MINIMUM_SEATS_TRIP);
        await page.getByRole("heading", { name: /divers short of the/ }).waitFor();
        await capture(page, "trip-minimum-seats", scheme);
      });

      /**
       * **A cancelled departure, from the staff side**: the band offering Reinstate and the cascade. No
       * seeded departure is cancelled, so this calls a blow-out on the reef trip (the reset restores it).
       */
      test(`a canceled departure shows its reinstate band (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("button", { name: "Call the blow-out" }).click();
        await page.getByRole("heading", { level: 1, name: "Cancellation record" }).waitFor();
        await page.goto(`/shop/blue-mantis/trips/${tripId}`);
        await page.getByRole("button", { name: "Reinstate trip" }).waitFor();
        await page
          .getByRole("link", {
            name: staffTranslator("en-US")("trips.detail.viewBlowout", { cause: "weather" }),
            exact: true,
          })
          .waitFor();
        // Nobody can be offered a seat on a cancelled departure.
        await expect(page.getByRole("button", { name: /^Offer .* a seat$/ })).toHaveCount(0);
        await capture(page, "trip-cancelled", scheme);
      });

      test(`a trip's Trip roster renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripTab(page, "Trip");
        await page.locator("#roster").waitFor();
        await capture(page, "trip-guests", scheme);
      });

      // Getting ready: each cleared guest's paper pass door, under the fix list with open orders.
      test(`Getting ready offers each cleared guest's paper pass (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripPhase(page, "ready");
        const row = (await rosterRow(page, "Diego Alvarez")).filter({ visible: true }).first();
        await openRosterDetails(row);
        await row
          .getByRole("link", { name: staffTranslator("en-US")("print.counter.passDoor") })
          .waitFor();
        await capture(page, "trip-ready-passes", scheme);
      });

      /**
       * **Filling on a departure sold elsewhere, with its guests**: the sentence counts who is ready beside
       * "Add a guest", and with nobody waiting no fill card is drawn. No seeded departure is unpriced, so
       * the trip and its pasted list are made here.
       */
      test(`filling on a trip sold elsewhere leads with its guests (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const title = "Saturday Reef Charter";
        await createTrip(page, {
          title,
          date: daysFromNow(10),
          departsAt: "09:00",
          returnsAt: "12:00",
          capacity: 6,
        });
        await openTripFromBoard(page, title);
        const band = await addGuestForm(page);
        await band.getByText(staffCopy("trips.pasteList.heading"), { exact: true }).click();
        await band
          .getByLabel(staffCopy("trips.pasteList.listLabel"))
          .fill(
            [
              "Pia Castell,pia.castell@example.com,",
              "Omar Haddad,,+1 305 555 0102",
              "Lu Nakamura,,",
            ].join("\n"),
          );
        await band.getByRole("button", { name: staffCopy("trips.pasteList.read") }).click();
        await band
          .getByTestId("paste-list-preview")
          .getByRole("button", { name: staffCopy("trips.pasteList.seatOther", { count: 3 }) })
          .click();
        await band
          .getByTestId("paste-list-result")
          .getByRole("button", { name: staffCopy("trips.pasteList.done") })
          .click();
        await expect(page.locator("[data-trip-sentence]")).toContainText(
          staffCopy("trips.clock.sentence.readyOf", { ready: 0, total: 3 }),
        );
        await expect(page.locator("[data-filling-primary]")).toBeVisible();
        await expect(page.locator('[data-fix-group="booked"]')).toBeVisible();
        await capture(page, "trip-filling-sold-elsewhere", scheme);
      });

      /**
       * **The list, before the send** (ADR 20260814-self-declared-cards): the recipient's level, marked
       * self-declared, in the row above the send button; this baseline catches that mark stopping to read
       * weaker than a certified card. Seeded through the real public form, since the claim's journey is
       * under test.
       */
      test(`the deal panel shows who it would reach (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.goto("/s/blue-mantis");
        const dealList = page.locator("#last-minute-list");
        await dealList.locator("summary").click();
        await dealList.getByLabel("Name").fill("Tess Alvarez");
        await dealList.getByLabel("Email").fill("tess.visual@example.com");
        await dealList.getByLabel("Certification level").selectOption("open_water");
        await expect(dealList.getByLabel("I’m certified for nitrox (enriched air)")).toHaveCount(0);
        await page
          .locator('input[name="availableFrom"]')
          .filter({ visible: true })
          .fill("2020-01-01");
        await page.getByRole("button", { name: "Notify me" }).click();
        await page.getByRole("heading", { name: "You’re on the list" }).waitFor();

        // `signedInAsOwner()` is describe-scoped, which is also why the public form renders the staff
        // preview bar; neither affects the surface.
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        // The Trip page's "Who wants in" panel is where the list is offered a seat.
        await page.goto(`/shop/blue-mantis/trips/${tripId}?phase=filling#who-wants-in`);
        await page.getByText("Open Water — unverified").waitFor();
        await waitForHashLanding(page);
        await capture(page, "trip-guests-deal-recipients", scheme);
      });

      /**
       * **The same panel when nobody is eligible**: the reef departure is raised to Rescue, and the
       * no-certification and Open Water joiners are filtered out of the send list.
       */
      test(`the deal panel weighs the list against the bar (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const join = async (name: string, email: string, level?: string) => {
          await page.goto("/s/blue-mantis");
          const dealList = page.locator("#last-minute-list");
          await dealList.locator("summary").click();
          await dealList.getByLabel("Name").fill(name);
          await dealList.getByLabel("Email").fill(email);
          if (level) await dealList.getByLabel("Certification level").selectOption(level);
          await page
            .locator('input[name="availableFrom"]')
            .filter({ visible: true })
            .fill("2020-01-01");
          await page.getByRole("button", { name: "Notify me" }).click();
          await page.getByRole("heading", { name: "You’re on the list" }).waitFor();
        };
        // The optional question, skipped: the common answer, and the one a shop can weigh least.
        await join("Wes Toledo", "wes.visual@example.com");
        await join("Tess Alvarez", "tess.visual@example.com", "open_water");

        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}`);
        await openTripAbout(page);
        await openTripAboutRow(page, "Who can book");
        await page.getByLabel("Minimum certification").selectOption("rescue");
        await page.getByRole("button", { name: "Save requirements" }).click();
        // Raising the bar answers with the warning variant ("8 booked divers no longer meet them"); matching
        // the stem keeps this test about the deal panel.
        await expect(
          page.getByRole("alert").filter({ hasText: "Requirements updated." }),
        ).toContainText("Requirements updated.");

        await page.goto(`/shop/blue-mantis/trips/${tripId}`);
        // Nobody on the list clears the Rescue bar, so the panel is not drawn at all.
        await page.locator("#roster").waitFor();
        await expect(page.locator("#who-wants-in")).toHaveCount(0);
        await capture(page, "trip-guests-deal-below-requirement", scheme);
      });

      /**
       * **The same panel with the demo shop exactly as seeded**: `src/db/seed/self-declared.ts` gives Rowan
       * Feld level and enriched-air claims, each with its unconfirmed mark; Selah Mbeki, with no
       * certification declaration, is absent from the send list. Pinned to the Christ of the Abyss reef a
       * week out: an Open Water bar inside Rowan's window. The night charter asks for a Night card nobody holds.
       */
      test(`the deal panel carries the demo's own declarations (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await seededTripId(
          page,
          "blue-mantis",
          "Two-Tank Reef — Christ of the Abyss",
        );
        await page.goto(`/shop/blue-mantis/trips/${tripId}?phase=filling#who-wants-in`);
        // Both seeded joiners read unverified: a staff-typed card nobody checked is not vouched for.
        await page
          .getByText(/Open Water — unverified/)
          .first()
          .waitFor();
        await waitForHashLanding(page);
        await capture(page, "trip-guests-deal-seeded", scheme);
      });

      /**
       * **The wait list weighed against the bar** (ADR 20260814-self-declared-cards). The seeded wait-lister
       * on the Pickles Reef charter holds a verified Open Water card, below the raised Advanced Open Water
       * bar: calm and muted, nobody's claim in doubt. The mark filters and reorders nothing (ADR
       * 20260813-wait-list-is-a-lead-list).
       */
      test(`the wait list weighs a lead against the bar (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const tripId = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Pickles Reef");
        await page.goto(`/shop/blue-mantis/trips/${tripId}`);
        await openTripAbout(page);
        await openTripAboutRow(page, "Who can book");
        await page.getByLabel("Minimum certification").selectOption("advanced_open_water");
        await page.getByRole("button", { name: "Save requirements" }).click();
        // Matching the warning variant's stem keeps this test about the wait list.
        await expect(
          page.getByRole("alert").filter({ hasText: "Requirements updated." }),
        ).toContainText("Requirements updated.");

        await page.goto(`/shop/blue-mantis/trips/${tripId}?phase=filling#who-wants-in`);
        // Scoped to the wait list: the deal panel renders the identical phrase.
        await page.locator("#who-wants-in").getByText(openWaterBelowMinimumCopy).waitFor();
        await waitForHashLanding(page);
        await capture(page, "trip-guests-waitlist", scheme);
      });

      test(`a trip's manifest renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)/)?.[1];
        if (!tripId) throw new Error("The manifest capture must identify its trip");
        const confirmed = liveRosterConfirmation(page, { tripId, checkpoint: "departure" });
        await openTripTab(page, "Manifest");
        await expect(
          page.getByRole("heading", { level: 1, name: "Roll call", exact: true }),
        ).toBeVisible();
        // The offline copy saves itself in the background on mount; don't race that write.
        await offlineCopySaved(page);
        // The push opt-in and boat-mode controls render after mount, inside the collapsed "On this phone"
        // group, so they cannot change this picture. Live roster trust is a separate completed read.
        await confirmed;
        await capture(page, "manifest", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
      });

      /** **A snag carried to the boat's next crew**: the hull's next departure opens with it above the boat check. */
      test(`a manifest carries an earlier crew's snag (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripTab(page, "Manifest");
        await openBoatCheck(page);
        const radio = page
          .getByRole("listitem")
          .filter({ has: page.getByRole("button", { name: "VHF radio checked" }) });
        // One "Note a problem" for the list, with an item picker (B07).
        await page.getByText("Note a problem").click();
        await page.getByLabel("Which item?").selectOption({ label: "VHF radio checked" });
        await page.getByLabel("What’s wrong?").fill("VHF crackles on 16");
        await page.getByRole("button", { name: "Save note" }).click();
        await radio.getByText("VHF crackles on 16").waitFor();
        await page.goto("/shop/blue-mantis/schedule/board");
        await openTripFromBoard(page, "Night Dive — City of Washington");
        await openTripTab(page, "Manifest");
        await openBoatCheck(page);
        await page.getByRole("region", { name: "Open on this boat" }).waitFor();
        await offlineCopySaved(page);
        await capture(page, "manifest-snag-carried", scheme);
      });

      /** **A rehearsal says so above the departure** (ADR 20261012-rehearsal-departures), through the opt-in `rehearsal` state. */
      test(`a rehearsal's trip page carries its banner (${scheme})`, async ({ page, request }) => {
        const seeded = await seedFacts(request, ["troublePanels", "rehearsal"]);
        const { rehearsal } = seeded as { rehearsal?: { tripId: string } };
        if (!rehearsal) throw new Error("the fact could not put a rehearsal on");
        await page.goto(`/shop/blue-mantis/trips/${rehearsal.tripId}`);
        await page.locator("[data-rehearsal-banner]").waitFor();
        await page.locator("[data-trip-phases]").waitFor();
        await capture(page, "trip-rehearsal", scheme);
      });

      /** **A rehearsal on the week board and on Today**, wearing its badge. Today keeps tomorrow behind a fold, opened first. */
      test(`the week board carries a rehearsal's badge (${scheme})`, async ({ page, request }) => {
        await seedFacts(request, ["troublePanels", "rehearsal"]);
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await page.getByText("Training day drill").filter({ visible: true }).first().waitFor();
        await page
          .getByText("Rehearsal", { exact: true })
          .filter({ visible: true })
          .first()
          .waitFor();
        await capture(page, "schedule-builder-rehearsal", scheme);
      });

      test(`Today lists a rehearsal tomorrow with its badge (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "rehearsal"]);
        await page.goto("/shop/blue-mantis");
        await page
          .locator("summary")
          .filter({ hasText: /^Tomorrow · / })
          .first()
          .click();
        await page.getByText("Training day drill").filter({ visible: true }).first().waitFor();
        await page
          .getByText("Rehearsal", { exact: true })
          .filter({ visible: true })
          .first()
          .waitFor();
        await capture(page, "today-rehearsal", scheme);
      });

      /**
       * **A crew member another boat also claims, said once**: the instruction above the crew list, and each
       * clashing row reads only "Also scheduled on … at these hours." Through `crewClash`.
       */
      test(`a manifest names a crew member rostered on another boat (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "crewClash"]);
        const { crewClash } = seeded as { crewClash?: { tripId: string } };
        if (!crewClash) throw new Error("the fact found no two departures to clash");
        await page.goto(`/shop/blue-mantis/trips/${crewClash.tripId}?view=edit`);
        const crew = await openTripAboutRow(page, "Crew");
        const clashingName = await crew
          .locator("#crew li")
          .filter({ has: page.getByText(/^Also scheduled on /) })
          .first()
          .locator("span.font-medium")
          .first()
          .innerText();
        const confirmed = liveRosterConfirmation(page, {
          tripId: crewClash.tripId,
          checkpoint: "departure",
        });
        await openTripTab(page, "Manifest");
        await openDeckPerson(page, clashingName);
        await page
          .getByRole("button", {
            name: staffTranslator("en-US")("manifest.deck.exception"),
            exact: true,
          })
          .click();
        // The destination's own words, not a timing guess.
        await page
          .getByText(/^Also scheduled on /)
          .first()
          .waitFor();
        await offlineCopySaved(page);
        await confirmed;
        await capture(page, "manifest-crew-clash", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
      });

      /**
       * **A blocked diver the crew marked aboard**: the fact boards a diver, then supersedes their release,
       * the order it happens in a shop, since the boarding gate refuses the other.
       */
      test(`a manifest counts a blocked diver aboard (${scheme})`, async ({ page, request }) => {
        const seeded = await seedFacts(request, ["troublePanels", "blockedAboard"]);
        const { blockedAboard } = seeded as { blockedAboard?: { tripId: string } };
        if (!blockedAboard) throw new Error("the fact boarded nobody to block");
        const confirmed = liveRosterConfirmation(page);
        await page.goto(`/shop/blue-mantis/trips/${blockedAboard.tripId}/manifest`);
        await page.getByRole("button", { name: "Review reports", exact: true }).click();
        await page.getByText("1 blocked person aboard").first().waitFor();
        await offlineCopySaved(page);
        await confirmed;
        await capture(page, "manifest-blocked-aboard", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
      });

      /**
       * **The same manifest with one seat released.** The counter's door opens only once a boat has left
       * without the diver, so the flow makes a departure that has just passed: seat, clear the release,
       * tap the door on the Trip page, then walk to the rail.
       *
       * The frame photographs the restraint: a released row wears a plain neutral chip and keeps its
       * boarding tap, and the head count's denominator drops the seat.
       */
      test(`a manifest with a released seat renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // A departure, a sale and a release recorded before anything is shot.
        test.setTimeout(FLOW_TIMEOUT_MS);
        const title = "Dock Call Reef Manifest";
        await createTrip(page, {
          title,
          date: daysFromNow(0),
          // 09:00 against the frozen 09:30: inside the window the door opens in and the hour a late boat is
          // allowed. Two seats, because the frame is about the contrast.
          departsAt: "09:00",
          returnsAt: "12:00",
          capacity: 2,
        });
        const tripId = await seededTripId(page, "blue-mantis", title);

        // Both are seeded booked on nothing, so seating them changes no other departure.
        const seat = async (name: string) => {
          await seatFromRoster(page, tripId, name);
        };
        await seat("Odile Marchand");
        await seat("Hana Kobayashi");

        // Both cleared as a staffer does, so neither row wears a competing blocker.
        await page.goto(counterPath("blue-mantis", tripId));
        // The empty roster shell precedes the guest masthead, and `rosterRow`'s `count()` does not wait.
        await expect(page.locator("[data-guest-folios]").filter({ visible: true })).toBeVisible();
        for (const name of ["Odile Marchand", "Hana Kobayashi"]) {
          const row = await rosterRow(page, name);
          await openRosterDetails(row);
          await openPaperWaiverForm(row);
          await row
            .getByLabel("I have this diver’s signed release on file", { exact: false })
            .filter({ visible: true })
            .check();
          await row.getByRole("button", { name: "Record paper signature" }).click();
          await expect(row.getByRole("button", { name: `Check in ${name}` })).toBeVisible();
        }

        const odile = await rosterRow(page, "Odile Marchand");
        await openRosterDetails(odile);
        await guestAction(odile, "Not here");
        await expect(odile.getByText(staffCopy("checkIn.noShow.consequence"))).toBeVisible();
        await odile.getByRole("button", { name: "Mark Odile Marchand as not here" }).click();
        await expect(
          odile.getByRole("button", {
            name: staffCopy("checkIn.noShow.undoAriaLabel", { name: "Odile Marchand" }),
            exact: true,
          }),
        ).toBeVisible();

        const confirmed = liveRosterConfirmation(page, { tripId, checkpoint: "departure" });
        await page.goto(`/shop/blue-mantis/trips/${tripId}/manifest`);
        await expect(
          page.getByRole("heading", { level: 1, name: "Roll call", exact: true }),
        ).toBeVisible();
        // The chip itself: a manifest a moment before the row says anything is worthless.
        await expect(
          (await manifestRow(page, "Odile Marchand")).getByText("Not here", { exact: true }),
        ).toBeVisible();
        // The same background save the capture above waits out.
        await offlineCopySaved(page);
        await confirmed;
        await capture(page, "manifest-not-here", scheme, {
          beforeScreenshot: () => rosterConfirmedOnScreen(page),
        });
      });

      // The departure log, before any roll call: the stated-absence rendering ("Awaiting" cells, an
      // explicitly empty timeline), which must never read as a blank.
      test(`a trip's departure log renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const tripPath = new URL(page.url()).pathname;
        await page.goto(`${tripPath}/log`);
        await page.getByRole("heading", { name: "Roll-call timeline" }).waitFor();
        await capture(page, "departure-log", scheme);
      });

      // A fresh incident report (ADR 20261012-incident-reports): every yes/no unanswered rather than
      // defaulted to "no", and the filing card naming what is still needed.
      test(`a new incident report renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripPhase(page, "water");
        await reportTripIncident(page);
        await page.getByRole("region", { name: "File the report" }).waitFor();
        await capture(page, "incident-report-draft", scheme);
      });

      // The one Today line an unfiled report leaves for owners and managers; started here, so the seed
      // stays clean.
      test(`an unfiled incident report is one line on Today (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripPhase(page, "water");
        await reportTripIncident(page);
        await page.goto("/shop/blue-mantis");
        await page.getByText(/1 incident report not filed, started today by /).waitFor();
        await capture(page, "today-incident-unfiled", scheme);
      });

      // An unfiled draft on the log says so and who started it, and links to it.
      test(`the departure log lists its incident reports (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        const tripPath = new URL(page.url()).pathname;
        await openTripPhase(page, "water");
        await reportTripIncident(page);
        await page.goto(`${tripPath}/log`);
        const section = page.locator('section[aria-labelledby="incident-reports-heading"]');
        await section.getByText(/^Draft not filed, started by /).waitFor();
        await section.scrollIntoViewIfNeeded();
        await capture(page, "departure-log-incident-reports", scheme);
      });

      // The month's Safety page, read from what the shop already records.
      test(`the Safety tab renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/safety");
        await page.getByRole("heading", { level: 1, name: "Safety" }).waitFor();
        await page.getByRole("region", { name: "This month’s safety record" }).waitFor();
        await capture(page, "reports-safety", scheme);
      });

      // The same figures over the insurer's renewal year, one printable page.
      test(`the Safety year renders true to the design (${scheme})`, async ({ page }) => {
        // Reached by its own link, so the year is the server clock's, not the runner's.
        await page.goto("/shop/blue-mantis/safety");
        await page.getByRole("link", { name: "Year", exact: true }).click();
        await page.waitForURL(/\?year=\d{4}$/);
        await page.getByRole("link", { name: "Print", exact: true }).waitFor();
        await capture(page, "reports-safety-year", scheme);
      });

      // The same document at its widest: four dives, the ceiling `trips_planned_dives_range` enforces, is
      // eight columns. Also at the portrait tablet (`TABLET_SURFACES`).
      test(`a departure log at every checkpoint renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto(await deepDiverLogPath(page));
        await page.getByRole("heading", { name: "Roll-call timeline" }).waitFor();
        await capture(page, "departure-log-every-checkpoint", scheme);
      });

      // Blue Mantis fills nitrox, so the Tanks grid is at full width; a shop that doesn't is its own test.
      test(`a trip's prep list renders true to the design (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripTab(page, "Prep");
        await page.getByRole("heading", { name: "Tanks" }).waitFor();
        await capture(page, "prep", scheme);
      });

      // The packing list by diver, reached through the switch itself, so the capture proves where the
      // control sits and that the flip keeps the page in place.
      test(`a trip's prep list groups by diver (${scheme})`, async ({ page }) => {
        await openReefTrip(page);
        await openTripTab(page, "Prep");
        await page.getByRole("link", { name: "By diver" }).click();
        // The by-item grouping has no Diver column.
        await page.getByRole("columnheader", { name: "Diver" }).waitFor();
        await capture(page, "prep-by-diver", scheme, {
          beforeScreenshot: () => expectPrepGroupingReady(page, staffCopy("tripPrep.groupByDiver")),
        });
      });

      /**
       * **A piece the diver's stored fit asks for that the shop no longer rents** is kept and marked, never
       * dropped: a silent drop would hide a fit nobody can fill. Opt-in, not seeded: `rentalFitLine` feeds
       * the roll call and offline manifest too, so the demo would print an oddity nobody can clear.
       */
      test(`a trip's prep list marks a piece the shop stopped renting (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "droppedRental"]);
        const { droppedRental } = seeded as { droppedRental?: { fullName: string } };
        if (!droppedRental) throw new Error("the fact found no fit to contradict");

        await openReefTrip(page);
        await openTripTab(page, "Prep");
        await page.getByRole("link", { name: "By diver" }).click();
        await page.getByRole("columnheader", { name: "Diver" }).waitFor();
        // The marker itself: the right route in the wrong state catches nothing.
        await expect(page.getByText("You no longer rent this")).toBeVisible();
        await capture(page, "prep-dropped-rental", scheme);
      });

      // The wreck trip ships with seeded units assigned, so the frame holds assigned chips beside open
      // pickers (ADR 20260815-minimal-gear-register).
      test(`the prep page's rental assignments render true to the design (${scheme})`, async ({
        page,
      }) => {
        const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
        await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
        await page.getByRole("heading", { name: "Rental assignments" }).waitFor();
        await capture(page, "prep-assignments", scheme, {
          beforeScreenshot: () => expectPrepGroupingReady(page, staffCopy("tripPrep.groupByItem")),
        });
      });

      /**
       * **Each reason an assigned unit needs a look**, one unit each on today's reef boat, through the
       * opt-in `unitsNeedingCare` state: the calm capture above is what the demo shows.
       */
      test(`the prep page says why an assigned unit needs a look (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "unitsNeedingCare"]);
        const { unitsNeedingCare } = seeded as {
          unitsNeedingCare?: { tripId: string };
        };
        if (!unitsNeedingCare) throw new Error("the fact assigned no units to flag");
        await page.goto(`/shop/blue-mantis/trips/${unitsNeedingCare.tripId}/prep`);
        await page.getByRole("heading", { name: "Rental assignments" }).waitFor();
        // The labels themselves: the right route in the calm state catches nothing.
        await expect(
          page
            .getByText(/Inflator sticks/)
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
        await expect(
          page
            .getByText(/service overdue/)
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
        await capture(page, "prep-assignments-need-care", scheme, {
          beforeScreenshot: async () => {
            // The server-raised option and the hydrated sliding pill paint differently: capture the measured one.
            const grouping = page.getByRole("navigation", {
              name: staffCopy("tripPrep.groupLabel"),
              exact: true,
            });
            await expect(
              grouping.getByRole("link", { name: staffCopy("tripPrep.groupByItem"), exact: true }),
            ).toHaveAttribute("aria-current", "true");
            await expect
              .poll(() =>
                grouping.evaluate((nav) => {
                  const pill = nav.querySelector<HTMLElement>(":scope > span[aria-hidden='true']");
                  return Boolean(
                    pill &&
                      getComputedStyle(pill).opacity === "1" &&
                      pill.getBoundingClientRect().width > 0,
                  );
                }),
              )
              .toBe(true);
          },
        });
      });

      /**
       * **The load-out, after one diver's set has been handed across**: Hand over gone, the return pane in
       * its place. Named for the departure because the Gear tab's forms redirect there.
       */
      test(`the load-out reads as handed over on the departure (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
        await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
        const assignments = page.locator('section[aria-labelledby="assignments-heading"]');
        await assignments.getByRole("heading", { name: "Rental assignments" }).waitFor();
        const diverRow = assignments.locator("li").filter({ hasText: "Priya Sharma" });
        await expect(diverRow.getByRole("button", { name: "All good" })).toHaveCount(0);
        await diverRow.getByRole("button", { name: "Hand over" }).click();
        const acknowledgement = page
          .getByRole("status")
          .filter({ hasText: staffCopy("gear.prep.notice.handedOver") });
        await expect(acknowledgement).toBeVisible();
        // Photograph the saved state after the acknowledgement leaves, not racing its four-second life.
        await expect(diverRow.getByRole("button", { name: "All good" })).toBeVisible();
        await expect(diverRow.getByRole("button", { name: "Hand over" })).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(acknowledgement).toBeHidden();
        await expect(diverRow.getByRole("button", { name: "All good" })).toBeVisible();
        await capture(page, "departure-load-out-handed-over", scheme);
      });

      // The slip the counter prints, reached through the assignment row's own door, so the capture proves
      // the door appears for a diver with units.
      test(`a diver's rental ticket renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
        await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
        await page.getByRole("link", { name: "Rental ticket" }).first().click();
        await page.getByRole("heading", { name: "What you have" }).waitFor();
        await capture(page, "rental-ticket", scheme);
      });
    });
  });
}
