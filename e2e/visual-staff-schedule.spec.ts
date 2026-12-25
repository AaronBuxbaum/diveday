/** Visual captures: the schedule: the walk-in and Add-booking forms, the board, the move and add panels, blow-outs. */
import type { Page, Request, Route } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { weekStartOf } from "../src/lib/crew-and-boats/week-board";
import { mustExist } from "../src/lib/platform/must-exist";
import { manifestRow, openDeckDetails } from "./deck-helpers";
import { openIfClosed } from "./dom-helpers";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  daysFromNow,
  e2eNow,
  openCounterFor,
  openMoreSettings,
  publicTripUrl,
  selectCrewByName,
} from "./helpers";
import { guestFact, openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import {
  addDiverFormPath,
  createTrip,
  openSeriesPage,
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  seededTripId,
  tripPathByTitle,
} from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard, staffCopy } from "./visual-harness";
import { liveRosterConfirmation, openReefTrip, REEF_TRIP } from "./visual-scenes";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

/** Force the cookie-writing action refresh that previously erased Undo's result. */
async function undoWithSessionRefresh(page: Page) {
  const url = new URL(page.url());
  const heldId = url.searchParams.get("held");
  if (!heldId) throw new Error("The reschedule page has no held notice");
  const isUndo = (request: Request) =>
    request.method() === "POST" &&
    Boolean(request.headers()["next-action"]) &&
    new URL(request.url()).pathname === url.pathname &&
    Boolean(request.postData()?.includes(heldId));
  const scope = (requestUrl: URL) => requestUrl.pathname === url.pathname;
  let delivered!: (proof: { cookieRefresh: boolean; revalidated: boolean }) => void;
  let failed!: (error: unknown) => void;
  const completion = new Promise<{ cookieRefresh: boolean; revalidated: boolean }>(
    (resolve, reject) => {
      delivered = resolve;
      failed = reject;
    },
  );
  const omitCache = async (route: Route) => {
    if (!isUndo(route.request())) return route.continue();
    const headers = await route.request().allHeaders();
    // Target this action alone: concurrent preflight reads may refresh the cookie, but must not consume
    // this regression's cache miss.
    headers.cookie = (headers.cookie ?? "")
      .split(";")
      .filter((part) => part.trim().split("=")[0] !== "better-auth.session_data")
      .join(";");
    // A browser continue cannot override Cookie; the request API can. Fulfill with the real action
    // response so its cookie and RSC refresh reach React.
    try {
      const response = await route.fetch({
        headers,
        timeout: VISUAL_STEP_BOUNDS.actionTimeout,
        maxRedirects: 0,
      });
      const returned = response.headers();
      const proof = {
        cookieRefresh: Boolean(returned["set-cookie"]?.includes("session_data=")),
        revalidated: Boolean(returned["x-action-revalidated"]),
      };
      await route.fulfill({ response });
      delivered(proof);
    } catch (error) {
      failed(error);
      await route.abort();
    }
  };
  await page.route(scope, omitCache);
  try {
    await test.step(
      "Undo refreshes its session cookie",
      async () => {
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        expect(await completion).toEqual({ cookieRefresh: true, revalidated: true });
      },
      { timeout: VISUAL_STEP_BOUNDS.actionTimeout },
    );
  } finally {
    await page.unroute(scope, omitCache);
  }
}

async function expectSettledRescheduleNotice(page: Page) {
  const message = staffTranslator("en-US")("shared.rescheduleHold.notTold");
  const notice = page.getByRole("status").filter({ hasText: message });
  await expect(notice).toBeVisible();
  // The notice mounts with `rise-in`: capture only its settled opacity.
  await expect(notice).toHaveCSS("opacity", "1");
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      /**
       * **The hold a move leaves under Save**: the frame kept is the settled one after Undo, "Not told"
       * with its "Tell them" door.
       */
      test(`the trip page holds a reschedule notice under Save (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripAbout(page);
        await openTripAboutRow(page, "When");
        await page.getByLabel("Departs").fill("13:45");
        await page.getByLabel("Returns").fill("17:15");
        await page.getByRole("button", { name: "Save changes" }).click();
        await page.getByText(staffTranslator("en-US")("shared.rescheduleHold.telling")).waitFor();
        await undoWithSessionRefresh(page);
        await page.getByText(staffTranslator("en-US")("shared.rescheduleHold.notTold")).waitFor();
        await capture(page, "trip-reschedule-hold", scheme);
      });

      /** **Day N's own date and hours**: a course that skips days, as the Timing form shows it before Save. */
      test(`the trip page offers each later day its own date and hours (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await openReefTrip(page);
        await openTripAbout(page);
        await openTripAboutRow(page, "When");
        await page.locator('input[name="dayCount"]').fill("3");
        const dayThree = page.getByLabel("Day 3", { exact: true });
        await dayThree.waitFor();
        const later = new Date(`${await dayThree.inputValue()}T12:00:00Z`);
        later.setUTCDate(later.getUTCDate() + 12);
        await dayThree.fill(later.toISOString().slice(0, 10));
        await page.getByLabel("Day 3 departs").fill("18:00");
        await page.getByLabel("Day 3 returns").fill("21:00");
        await capture(page, "trip-timing-meeting-days", scheme);
      });

      /** The same hold on the schedule board, under the move's own notice. */
      test(`the board holds a reschedule notice after a move (${scheme})`, async ({ page }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        // The first booked departure that has not counted heads; the panel's refusal line says which.
        const titles = await page
          .getByRole("button", { name: /^Move, copy, or remove / })
          .evaluateAll((nodes) =>
            nodes.map(
              (node) =>
                /^Move, copy, or remove ([^,]+),/.exec(node.getAttribute("aria-label") ?? "")?.[1],
            ),
          );
        let moved = false;
        for (const title of new Set(titles.filter(Boolean))) {
          const row = page
            .getByRole("listitem")
            .filter({ hasText: mustExist(title, "a row title") })
            .first();
          const text = (await row.textContent()) ?? "";
          if (!/(?:^|\D)[1-9]\d* of \d+/.test(text) || text.includes("Sailed")) continue;
          await page
            .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
            .first()
            .click();
          await page
            .getByRole("button", { name: new RegExp(`^Move ${title},`) })
            .first()
            .click();
          await page.locator("[data-move-preflight]").waitFor({ state: "attached" });
          if ((await page.getByText("already counted heads").count()) === 0) {
            moved = true;
            break;
          }
          await page.getByRole("button", { name: staff("schedule.builder.cancel") }).click();
        }
        expect(moved).toBe(true);
        const date = page.getByLabel(staff("schedule.builder.newDate"));
        const next = new Date(`${await date.inputValue()}T12:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        await date.fill(next.toISOString().slice(0, 10));
        await page.getByRole("button", { name: staff("schedule.builder.moveIt") }).click();
        await page.getByText(staffTranslator("en-US")("shared.rescheduleHold.telling")).waitFor();
        await undoWithSessionRefresh(page);
        await expectSettledRescheduleNotice(page);
        await capture(page, "schedule-builder-reschedule-hold", scheme);
      });

      // The new-diver form for a boat's Trip page: the boat is the form's own `tripId`, so no picker.
      const openWalkInForm = async (page: Page) => {
        const tripId = await openCounterFor(page, "blue-mantis", "Priya Sharma");
        await page.goto(addDiverFormPath("blue-mantis", tripId));
        await page
          .getByRole("heading", { name: staff("divers.page.newDiverTitle"), level: 2 })
          .waitFor();
      };

      /**
       * **"Took a call"**, on its date-request branch, the one that shows the most. Opened by its `#call`
       * hash and the branch chosen from the URL, so the picture does not depend on a click.
       */
      test(`the desk phone's door renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis?call=1&outcome=date-request#call");
        await page.getByRole("heading", { name: staff("calls.title") }).waitFor();
        await page.getByLabel(staff("calls.interestLabel")).waitFor();
        await page.locator("#call").scrollIntoViewIfNeeded();
        await capture(page, "took-a-call", scheme);
      });

      test(`the walk-in diver step renders true to the design (${scheme})`, async ({ page }) => {
        await openWalkInForm(page);
        await capture(page, "trip-walk-in-diver", scheme);
      });

      // **A walk-in family on one form**: two more people, one ticked "Under 18". Pinned words.
      test(`the walk-in party rows render true to the design (${scheme})`, async ({ page }) => {
        await openWalkInForm(page);
        await page.getByLabel(staff("divers.page.fullNameLabel")).first().fill("Ana Brightwater");
        await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
        const second = page.getByRole("group", { name: "Person 2" });
        await second.getByLabel(staff("divers.page.fullNameLabel")).fill("Mia Brightwater");
        await second.getByLabel(/Under 18/).check();
        await page.getByRole("button", { name: staff("divers.page.party.add") }).click();
        await page
          .getByRole("group", { name: "Person 3" })
          .getByLabel(staff("divers.page.fullNameLabel"))
          .fill("Leo Brightwater");
        await capture(page, "trip-seat-party", scheme);
      });

      // "Add a booking" with no boat chosen: the departure picker grouped by day. A row opens that departure
      // with its add band focused, the second capture; two tests, so a broken picker keeps the band's baseline.
      test(`the Add-booking departure picker renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis?call=1");
        // The day headings are the composition; wait for the first one.
        await page
          .getByRole("region", { name: staff("bookings.new.tripHeading") })
          .getByRole("heading")
          .first()
          .waitFor();
        await capture(page, "add-booking-panel", scheme);
      });

      test(`the Add-booking diver step renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis?call=1");
        // Scoped to the picker: "Relevant requests" rows reopen this panel and never reach a departure.
        await page
          .getByRole("region", { name: staff("bookings.new.tripHeading") })
          .getByRole("listitem")
          .first()
          .getByRole("link")
          .first()
          .click();
        await page.waitForURL(/\/trips\/[^/?]+\?add=1/);
        const find = page.getByRole("searchbox", { name: staff("trips.addDiver.findLabel") });
        await expect(find).toBeFocused();
        await find.fill("Priya");
        await find.press("Enter");
        // The server's answer, a match or the hand-entry prompt, names what was typed.
        await expect(page.locator("#add-a-booking")).toContainText("Priya");
        await capture(page, "trip-add-band", scheme);
      });

      /** The board streams its departures after the shell: wait for the week's next-step link. */
      const boardListSettled = (page: Page) =>
        page.locator('[data-week-board] a[data-week-step="next"]').waitFor({ state: "attached" });

      /**
       * Wait for navigation, then the panel and its loaded course options: the detached wait alone passes
       * before the select is mounted.
       */
      const addPanelSettled = async (page: Page) => {
        await page.waitForURL(/\/schedule\/board\?(.*&)?add=/);
        const courseSelect = page.locator('select[name="courseId"]');
        // Ensure the detached wait below cannot pass before the select mounts.
        await courseSelect.waitFor({ state: "attached" });
        // The disabled placeholder leaves once options load; the dive-site select is hidden when expanded.
        await courseSelect.locator("option[disabled]").waitFor({ state: "detached" });
      };

      // The staff schedule as a builder: rows with their crew and one quiet "⋯" disclosure.
      test(`the schedule board renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await capture(page, "schedule-builder", scheme);
      });

      // One day across every boat (issue #4258): the shop's own day, boat by boat.
      test(`the boats view draws one day across every boat (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/boats");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "schedule-boats-day", scheme);
      });

      // The month: each day's departures with their seats, for planning a season.
      test(`the month view draws each day's boats (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/month");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "schedule-month", scheme);
      });

      test(`the multi-day course shows its first-session time (${scheme})`, async ({ page }) => {
        const week = weekStartOf(daysFromNow(9));
        await page.goto(`/shop/blue-mantis/schedule/board?week=${week}`);
        await boardListSettled(page);
        const course = page
          .locator("[data-week-board]")
          .getByRole("link", { name: "Open Water Diver — three-day course", exact: true })
          .locator("..");
        await expect(
          course.getByText(diver("fallback.scheduleWeek.wreckTime"), { exact: true }),
        ).toBeVisible();
        await expect(course.getByText("3 days", { exact: true })).toBeVisible();
        await capture(page, "schedule-multi-day-course-time", scheme);
      });

      /**
       * **Rostered and away, on the board**: the demo marks Marcus Webb away three and four days out, and a
       * departure on the first of those carries the warning line.
       */
      test(`the week says who is rostered while away (${scheme})`, async ({ page }) => {
        test.setTimeout(60_000);
        const title = `Away-day refresher (${scheme})`;
        const day = daysFromNow(3);
        await createTrip(page, { title, date: day, departsAt: "09:00", returnsAt: "12:00" });
        await page.goto(await tripPathByTitle(page, "blue-mantis", title));
        await openTripAbout(page);
        await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await selectCrewByName(page, "Marcus Webb");
        await page.getByRole("button", { name: "Unassign Marcus Webb" }).waitFor();
        await page.goto(`/shop/blue-mantis/schedule/board?week=${weekStartOf(day)}`);
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByText(/^Marcus Webb away /)
          .first()
          .waitFor();
        await capture(page, "schedule-builder-crew-away", scheme);
      });

      /**
       * **Asked-for days, under their week**: seeded 12 and 13 days out, reached by `?week=`.
       */
      test(`the week draws the days somebody asked for (${scheme})`, async ({ page }) => {
        // Derived from the frozen clock, Monday-first like the board.
        const day = new Date(e2eNow());
        day.setUTCDate(day.getUTCDate() + 12);
        day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
        const asked = day.toISOString().slice(0, 10);
        await page.goto(`/shop/blue-mantis/schedule/board?week=${asked}`);
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await boardListSettled(page);
        await page.getByText(staff("schedule.week.asked")).waitFor();
        await capture(page, "schedule-builder-asked", scheme);
      });

      /** **A row's "⋯" list, open under its button**, waited on by the list's own hook. */
      test(`a row's ⋯ list opens under its row (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page.locator("[data-row-menu]").waitFor();
        await capture(page, "schedule-builder-row-menu", scheme);
      });

      /**
       * **The move panel with its impact preview**, on the Spiegel Grove wreck trip, the one seeded
       * departure with confirmations and reserved gear. Gated on the block's heading, which renders only once
       * the read has landed. The panel renders once for the whole board, so both widths show it.
       */
      test(`the move panel says what a move will cost (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page
          .getByRole("button", { name: new RegExp(`^Move ${title},`) })
          .first()
          .click();
        await page.getByText(staff("schedule.builder.impactTitle")).waitFor();
        await capture(page, "schedule-builder-move-impact", scheme);
      });

      /**
       * **The same panel once a target date is typed**: the crew clash, a `role="alert"` per person above
       * the muted costs list. The seed puts the same crew on every charter, so landing the wreck charter on
       * the Christ of the Abyss window clashes. The wait is on the clash sentence: `data-move-impact` is
       * already there from the opening read. Both fields first, since `MoveImpact` re-reads on every change.
       */
      test(`the move panel says who would be on two boats (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        const host = "Two-Tank Reef — Christ of the Abyss";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page
          .getByRole("button", { name: new RegExp(`^Move ${title},`) })
          .first()
          .click();
        await page.getByLabel(staff("schedule.builder.newDate")).fill(daysFromNow(7));
        await page.getByLabel(/^New departure time/).fill("11:30");
        // One alert per clashing person, with the muted list still under them.
        await expect(
          page.getByText(new RegExp(`is already scheduled on ${host} at that time`)),
        ).toHaveCount(2);
        await expect(page.getByText(staff("schedule.builder.impactTitle"))).toBeVisible();
        await capture(page, "schedule-builder-move-clash", scheme);
      });

      /**
       * **The state the panel refuses outright**: a departure the crew have counted heads against
       * (`already_sailed`). `blockedReason` does not read the clock, so the seed records one boarding through
       * `recordRollCall`. The wait is on the banner's own sentence, as for the clash.
       */
      test(`the move panel refuses a departure the crew has counted (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "moveBlocked"]);
        const moveBlocked = factValue(seeded, "moveBlocked");

        // Anchored: "Move <title>" is a substring of "Move, copy, or remove <title>", and re-clicking that shuts
        // the panel. The seed's title is escaped.
        const rowAction = (verb: string) =>
          new RegExp(`^${verb} ${moveBlocked.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},`);

        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: rowAction("Move, copy, or remove") })
          .first()
          .click();
        await page
          .getByRole("button", { name: rowAction("Move") })
          .first()
          .click();
        await expect(page.getByText(/The crew has already counted heads/)).toBeVisible();
        await capture(page, "schedule-builder-move-blocked", scheme);
      });

      /**
       * **A snorkeler and a rider aboard** (ADR 20261007-participant-types), seated on today's reef boat by
       * the `mixedBoat` fact unless the seed already has.
       */
      test(`a departure carrying a snorkeler and a rider (${scheme})`, async ({
        page,
        request,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const seeded = await seedFacts(request, ["troublePanels", "mixedBoat"]);
        const mixedBoat = factValue(seeded, "mixedBoat");

        await page.goto(`/shop/blue-mantis/trips/${mixedBoat.tripId}`);
        const rider = await rosterRow(page, mixedBoat.rider);
        await expect(rider.getByText("Rider", { exact: true }).first()).toBeVisible();
        await capture(page, "trip-roster-participant-types", scheme);

        await openRosterDetails(rider);
        await openIfClosed(guestFact(rider, "Coming as"));
        await page.locator('select[name="participantType"]:visible').waitFor();
        await capture(page, "trip-coming-as-editor", scheme);

        await page.goto(`/shop/blue-mantis/trips/${mixedBoat.tripId}?view=edit`);
        await openMoreSettings(page);
        await expect(page.locator("details#participant-terms")).toBeVisible();
        await capture(page, "trip-details-participant-terms", scheme);

        // The "out of date" line stands until the roster confirmation returns; arm the wait first.
        const confirmed = liveRosterConfirmation(page);
        await page.goto(`/shop/blue-mantis/trips/${mixedBoat.tripId}/manifest`);
        await confirmed;
        const snorkeler = await manifestRow(page, mixedBoat.snorkeler);
        await expect(snorkeler.getByText("Snorkeler", { exact: true })).toBeVisible();
        const deckRider = await manifestRow(page, mixedBoat.rider);
        await expect(deckRider.getByText("Rider", { exact: true })).toBeVisible();
        await capture(page, "manifest-participant-types", scheme);
        await openDeckDetails(page);
        const dismiss = page.getByRole("button", {
          name: staffCopy("manifest.catchUp.dismiss"),
          exact: true,
        });
        await capture(page, "manifest-catchup-focused", scheme, {
          // Re-establish keyboard focus after every resize, so the ring is photographed at both widths.
          beforeShot: async () => {
            await dismiss.focus();
            await page.keyboard.press("Shift+Tab");
            await page.keyboard.press("Tab");
            await expect(dismiss).toBeFocused();
            expect(await dismiss.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
          },
        });
      });

      // The add-a-departure form's quick path, price included, the rest behind "More options".
      test(`the add-a-departure panel renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await page
          .getByRole("link", { name: staff("schedule.builder.addDeparture"), exact: true })
          .click();
        await addPanelSettled(page);
        await capture(page, "schedule-builder-add", scheme);
      });

      // With a stationed site chosen, the panel adds its tide line (ADR 20260907-noaa-tide-predictions),
      // from the fixture table.
      test(`the add-a-departure panel with a tide window renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: staff("schedule.boardTitle"), level: 1 }).waitFor();
        await page
          .getByRole("link", { name: staff("schedule.builder.addDeparture"), exact: true })
          .click();
        await addPanelSettled(page);
        // By control name: the quick row and dive one both carry a hidden-or-shown "Dive site" select.
        await page.locator('select[name="diveSiteId"]').selectOption({ label: "Molasses Reef" });
        await page
          .getByText(/(Next|Last) (high|low) water at .*; this departure reaches the site/)
          .waitFor();
        await capture(page, "schedule-builder-add-tide", scheme);
      });

      // The same panel at full depth (ADR 20260806-one-trip-create-form): the tall one.
      test(`the expanded add-a-departure panel renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/schedule/board?add=full");
        await page.getByLabel(staff("schedule.builder.whatIsIt")).waitFor();
        await page.getByRole("button", { name: staff("schedule.builder.fewerOptions") }).waitFor();
        await addPanelSettled(page);
        await capture(page, "schedule-builder-add-full", scheme);
      });

      // The repeating-trip panel, built through the add panel: a seeded standing charter would move a dozen
      // unrelated baselines.
      test(`the repeating-trip panel renders true to the design (${scheme})`, async ({ page }) => {
        const title = "Standing Saturday charter";
        await page.goto("/shop/blue-mantis/schedule/board?add=full");
        await page.getByLabel(staff("schedule.builder.whatIsIt")).fill(title);
        await page.getByLabel(staff("schedule.builder.date")).fill(daysFromNow(4));
        await page.getByLabel(staff("schedule.builder.departs")).fill("08:00");
        await page.getByLabel(staff("schedule.builder.returns")).fill("11:00");
        await page.getByLabel(staff("schedule.builder.howOftenLabel")).selectOption("1");
        await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
        // The write's own signal: the board's heading is already on screen, and the crawl below reads with
        // `count()`, which does not wait (`action-race`).
        await expect(page.getByRole("status")).toContainText(title);
        await openTripFromBoard(page, title);
        await openTripAbout(page);
        // Edit trip's Repeats card: the run in one line and its door to Schedule.
        await page.locator("section#series").waitFor();
        await capture(page, "trip-repeating-panel", scheme);

        // The run's page under Schedule, with its weekday chips.
        await openSeriesPage(page);
        await page.getByRole("group", { name: staff("schedule.builder.repeatsOnLabel") }).waitFor();
        await capture(page, "trip-repeating-cadence", scheme);
        await page.goBack();

        // What a diver reads on the same departure: "Runs every … · next …".
        await page.goto(publicTripUrl(page.url().split(/[?#]/)[0] ?? page.url()));
        await page.getByText(/^Runs every /).waitFor();
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "public-trip-run-line", scheme);
      });

      // The blow-out confirm (ADR 20260804-blowout-cascade). Read-only.
      test(`the blow-out confirm page renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page
          .getByRole("heading", { level: 1, name: staff("blowout.confirm.title") })
          .waitFor();
        await capture(page, "blowout-confirm", scheme);
      });

      // A past day, read-only: yesterday's boats as the evening closed them.
      test(`a past day renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto(`/shop/blue-mantis/schedule/day/${daysFromNow(-1)}`);
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "past-day", scheme);
      });

      // The day's weather call (ADR 20261009-day-weather-call): every departure of the day, then its review.
      // Read-only until the review's button.
      test(`the day's weather call renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("link", { name: /Call several departures at once/ }).click();
        await page.getByRole("heading", { level: 1, name: staff("blowout.day.title") }).waitFor();
        await page.getByRole("button", { name: staff("blowout.day.review") }).waitFor();
        await capture(page, "blowout-day", scheme);
        await page.getByRole("link", { name: staff("blowout.day.pickAll") }).click();
        await page.waitForURL(/pick=all/);
        await page.getByRole("button", { name: staff("blowout.day.review") }).click();
        await page
          .getByRole("heading", { level: 1, name: staff("blowout.day.confirmTitle") })
          .waitFor();
        await capture(page, "blowout-day-review", scheme, {
          beforeScreenshot: async () => {
            await expect(page.locator("[data-staff-session-lock]")).toHaveCount(0);
            await expect(
              page.getByRole("heading", { level: 1, name: staff("blowout.day.confirmTitle") }),
            ).toBeVisible();
          },
        });
      });

      // The cascade record: the frozen clock pins calledAt, and with no email provider every row is "Not sent".
      test(`the blow-out cascade record renders true to the design (${scheme})`, async ({
        page,
      }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("button", { name: staff("blowout.confirm.button") }).click();
        await page
          .getByRole("heading", { level: 1, name: staff("blowout.record.title") })
          .waitFor();
        await page
          .getByRole("region", { name: /^Needs follow-up/ })
          .getByRole("columnheader", { name: staff("blowout.record.table.diver") })
          .waitFor();
        // The call's toast leaves on a real 4-second timer: photograph the record once it has gone.
        const called = page
          .getByRole("status")
          .filter({ hasText: staffCopy("blowout.notices.called") });
        await expect(called).toBeVisible();
        await expect(called).toBeHidden();
        await capture(page, "blowout-cascade", scheme);
      });
    });
  });
}
