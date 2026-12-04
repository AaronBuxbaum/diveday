/**
 * Visual captures: the schedule: the walk-in and Add-booking forms, the board, the move and add panels, blow-outs.
 *
 * One of the per-feature `e2e/visual-*.spec.ts` files; the capture mechanics are
 * `e2e/visual-harness.ts`, and the procedure is the e2e-and-visual skill.
 */
import type { Page, Request, Route } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { weekStartOf } from "../src/lib/crew-and-boats/week-board";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  addDiverFormPath,
  createTrip,
  daysFromNow,
  e2eNow,
  guestFact,
  manifestRow,
  openCounterFor,
  openDeckDetails,
  openIfClosed,
  openMoreSettings,
  openRosterDetails,
  openSeriesPage,
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  publicTripUrl,
  rosterRow,
  seededTripId,
  selectCrewByName,
  tripPathByTitle,
} from "./helpers";
import { seedFacts } from "./shop-facts";
import {
  capture,
  FLOW_TIMEOUT_MS,
  installVisualBuildGuard,
  liveRosterConfirmation,
  openReefTrip,
  REEF_TRIP,
  SURFACE_TIMEOUT_MS,
  staffCopy,
  VISUAL_STEP_BOUNDS,
} from "./visual-harness";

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
    // Target this action alone: concurrent preflight reads may refresh the
    // browser cookie, but must not consume this regression's cache miss.
    headers.cookie = (headers.cookie ?? "")
      .split(";")
      .filter((part) => part.trim().split("=")[0] !== "better-auth.session_data")
      .join(";");
    // Browser continue cannot override Cookie; the request API can. Fulfill
    // with the real action response so its cookie and RSC refresh reach React.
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
  // The notice is mounted with `rise-in`; visible copy alone can match while
  // its opacity animation is still in flight. Capture only its settled state.
  await expect(notice).toHaveCSS("opacity", "1");
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation and clicks; `capture` resizes to each entry
    // in VIEWPORTS for the screenshots and restores this afterward.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      /**
       * **The hold a move leaves under Save** (issue #2513, UX review
       * 2026-10-11 item 1): "Telling … the new time…" counts down and then
       * speaks, so the frame kept is the settled one after Undo, "Not told"
       * with its "Tell them" door. On the trip page, from the Details form.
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

      /**
       * **Day N's own date and hours** (#2557, #2558): a course that skips
       * days and meets at other hours on a later day, as the Timing form
       * shows it before Save. Nothing is saved.
       */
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
        // The first departure with divers booked that has not counted heads;
        // the panel's own refusal line says which (schedule-builder.spec.ts).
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
            .filter({ hasText: title as string })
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
          await page.getByRole("button", { name: "Cancel" }).click();
        }
        expect(moved).toBe(true);
        const date = page.getByLabel("New date");
        const next = new Date(`${await date.inputValue()}T12:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        await date.fill(next.toISOString().slice(0, 10));
        await page.getByRole("button", { name: "Move it" }).click();
        await page.getByText(staffTranslator("en-US")("shared.rescheduleHold.telling")).waitFor();
        await undoWithSessionRefresh(page);
        await expectSettledRescheduleNotice(page);
        await capture(page, "schedule-builder-reschedule-hold", scheme);
      });

      // The new-diver form for a boat's Trip page, no required email. The boat
      // is the form's own `tripId`, so there is no picker. The boat's Trip page
      // (its search and "Add diver") is the departure capture's.
      const openWalkInForm = async (page: Page) => {
        const tripId = await openCounterFor(page, "blue-mantis", "Priya Sharma");
        await page.goto(addDiverFormPath("blue-mantis", tripId));
        await page.getByRole("heading", { name: "Add a diver", level: 2 }).waitFor();
      };

      /**
       * **"Took a call"** (N-22), the last disclosure of the shop home's Add a
       * booking panel (`?call=1`, #2737), on the branch that shows the most:
       * the date request, whose extra block is the only part of this form that
       * is not the caller's own three boxes. Opened by its `#call` hash and the
       * branch chosen from the URL rather than by clicking, so the picture
       * cannot depend on a click landing before the shot.
       */
      test(`the desk phone's door renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis?call=1&outcome=date-request#call");
        await page.getByRole("heading", { name: "Log a call" }).waitFor();
        await page.getByLabel("What they asked about").waitFor();
        await page.locator("#call").scrollIntoViewIfNeeded();
        await capture(page, "took-a-call", scheme);
      });

      test(`the walk-in diver step renders true to the design (${scheme})`, async ({ page }) => {
        await openWalkInForm(page);
        await capture(page, "trip-walk-in-diver", scheme);
      });

      // **A walk-in family on one form** (fifth loop, item 9): the same diver
      // step with two more people added, one of them ticked "Under 18". Pinned
      // words so the picture is the same on every run.
      test(`the walk-in party rows render true to the design (${scheme})`, async ({ page }) => {
        await openWalkInForm(page);
        await page.getByLabel("Full name").first().fill("Ana Brightwater");
        await page.getByRole("button", { name: "Add another person" }).click();
        const second = page.getByRole("group", { name: "Person 2" });
        await second.getByLabel("Full name").fill("Mia Brightwater");
        await second.getByLabel(/Under 18/).check();
        await page.getByRole("button", { name: "Add another person" }).click();
        await page
          .getByRole("group", { name: "Person 3" })
          .getByLabel("Full name")
          .fill("Leo Brightwater");
        await capture(page, "trip-seat-party", scheme);
      });

      // "Add a booking" with no boat chosen (#2737): the shop home's panel,
      // its departure picker one ledger grouped by day (slice 9g of ADR
      // 20260827-the-shops-shelves), seats-left on every row. A row opens that
      // departure's own Trip page with the add band focused (`?add=1`), the
      // one place a diver is seated; that band is the second capture. Two
      // tests, so a broken picker cannot take the band's baseline with it.
      test(`the Add-booking departure picker renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis?call=1");
        // The day headings are the composition; wait for the first one.
        await page
          .getByRole("region", { name: "Which departure?" })
          .getByRole("heading")
          .first()
          .waitFor();
        await capture(page, "add-booking-panel", scheme);
      });

      test(`the Add-booking diver step renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis?call=1");
        // **Scoped to the picker**: "Relevant requests" above it are list rows
        // too, whose links reopen this panel and never reach a departure.
        await page
          .getByRole("region", { name: "Which departure?" })
          .getByRole("listitem")
          .first()
          .getByRole("link")
          .first()
          .click();
        await page.waitForURL(/\/trips\/[^/?]+\?add=1/);
        const find = page.getByRole("searchbox", { name: "Find a returning diver" });
        await expect(find).toBeFocused();
        await find.fill("Priya");
        await find.press("Enter");
        // The answer is drawn by the server: a match, or the hand-entry prompt
        // naming what was typed. Either says the name inside the band.
        await expect(page.locator("#add-a-booking")).toContainText("Priya");
        await capture(page, "trip-add-band", scheme);
      });

      /**
       * The board streams its departures after the shell renders. Wait for the
       * week's stable next-step link to attach before capturing the list.
       */
      const boardListSettled = (page: Page) =>
        page.locator('[data-week-board] a[data-week-step="next"]').waitFor({ state: "attached" });

      /**
       * Wait for navigation, then for the panel and its loaded course options.
       * The detached wait alone is insufficient: it passes immediately while
       * the select is not mounted, before the panel has opened.
       */
      const addPanelSettled = async (page: Page) => {
        // Confirms the click navigated to the panel; direct panel captures
        // already start at this URL.
        await page.waitForURL(/\/schedule\/board\?(.*&)?add=/);
        const courseSelect = page.locator('select[name="courseId"]');
        // Ensure the detached wait below cannot pass before the select mounts.
        await courseSelect.waitFor({ state: "attached" });
        // The disabled placeholder disappears when builder options load. Use
        // the course select because the dive-site select is hidden when expanded.
        await courseSelect.locator("option[disabled]").waitFor({ state: "detached" });
      };

      // The staff schedule as a builder: departures grouped by day, each row
      // carrying its crew and one quiet "⋯" disclosure for move/copy/remove.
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
        await expect(course.getByText("8:00 AM", { exact: true })).toBeVisible();
        await expect(course.getByText("3 days", { exact: true })).toBeVisible();
        await capture(page, "schedule-multi-day-course-time", scheme);
      });

      /**
       * **Rostered and away, on the board** (fourth review, item 12). The demo
       * marks Marcus Webb away three and four days out; a departure of the
       * capture's own on the first of those days, with him rostered, carries
       * the warning line under its facts.
       */
      test(`the week says who is rostered while away (${scheme})`, async ({ page }) => {
        test.setTimeout(60_000);
        const title = `Away-day refresher (${scheme})`;
        const day = daysFromNow(3);
        await createTrip(page, { title, date: day, departsAt: "09:00", returnsAt: "12:00" });
        await page.goto(await tripPathByTitle(page, "blue-mantis", title));
        await openTripAbout(page);
        await expect(page.getByLabel("Assign crew")).toHaveAttribute("data-hydrated", "true");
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
       * **The days somebody asked for, under the week they belong to** (ADR
       * 20260919-one-idea, slice 23f).
       *
       * A week off the current one, because that is where the seeded interests
       * are: `seed/date-requests.ts` places them twelve and thirteen days out,
       * and the week board is seven days wide. Addressed by `?week=` rather
       * than by clicking the pager twice — the pager has its own coverage, and
       * a capture that has to navigate first is a capture that can fail for a
       * reason that is not about pixels.
       */
      test(`the week draws the days somebody asked for (${scheme})`, async ({ page }) => {
        // Derived from the fleet's frozen clock rather than written down: the
        // seed places these interests twelve days out, so a literal date here
        // would rot the moment either moves. Monday-first, like the board.
        const day = new Date(e2eNow());
        day.setUTCDate(day.getUTCDate() + 12);
        day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
        const asked = day.toISOString().slice(0, 10);
        await page.goto(`/shop/blue-mantis/schedule/board?week=${asked}`);
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await page.getByText("Asked for").waitFor();
        await capture(page, "schedule-builder-asked", scheme);
      });

      /**
       * **A row's "⋯" list, open under the button that opened it** (the "..."
       * bugs, 2026-10). It used to render as a strip at the foot of the whole
       * week, so no capture of the board ever showed it beside its row. The
       * wait is on the list's own hook, which exists only while it is open.
       */
      test(`a row's ⋯ list opens under its row (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page.locator("[data-row-menu]").waitFor();
        await capture(page, "schedule-builder-row-menu", scheme);
      });

      /**
       * **The move panel with its impact preview** (issue #1203, D43).
       *
       * The one seeded departure that has consequences worth stating: the
       * Spiegel Grove wreck trip carries the demo's only booking confirmations
       * and its reserved gear, so this photographs the block populated rather
       * than the empty case every other row shows. That every other row shows
       * nothing is the point of the feature and is covered by unit tests; a
       * capture of an absent block would be a capture of the board.
       *
       * Gated on the block's own heading, which only renders once the panel's
       * read has landed — the preview is fetched when the panel opens, so the
       * `Board` heading and the pager are both true before it exists.
       *
       * **Both widths show the panel** as of issue #1309. This used to force
       * the phone viewport before opening, because the board's two
       * compositions — the vertical day stream below `xl`, the week grid at and
       * above it — keyed their panels separately (`move:` against a `w:move:` twin),
       * so whichever was open closed the moment `capture()` resized through the
       * other and the 1280 sibling was a duplicate of the plain week grid: two
       * baseline names for one image, and a reviewer triaging the same board
       * change twice. The panel now renders once for the whole board, outside
       * both compositions, so it survives the resize and each width photographs
       * what it says it does — the narrow column where a block of prose stacked
       * above a two-field form would crowd, and the wide one where it runs full
       * width beneath the grid.
       */
      test(`the move panel says what a move will cost (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page
          .getByRole("button", { name: new RegExp(`^Move ${title},`) })
          .first()
          .click();
        await page.getByText("If you move it").waitFor();
        await capture(page, "schedule-builder-move-impact", scheme);
      });

      /**
       * **The same panel once a target date is typed** (issue #1688).
       *
       * The capture above opens the panel and never touches the fields, and
       * `getMovePreflight` only asks `crewMoveConflicts` when it is given a
       * target — so the baseline holds the muted costs list alone and the crew
       * clash, the loudest line the block can draw, is in no baseline at all.
       * It is the only state where two warning weights stack: a
       * `role="alert"` line per clashing person above the muted "If you move
       * it" list.
       *
       * No seeding. `seed/trips.ts` puts the same captain and divemaster on
       * every seeded charter, so landing one charter on another's hours is the
       * whole of it — the target below is the Christ of the Abyss window
       * (`at(7, 11, 30)` in the seed), and the wreck charter is the mover
       * because it is the one departure carrying paid seats, reserved gear and
       * told divers, which is what keeps the muted list in the frame too.
       *
       * **The wait is on the clash sentence, not on `data-move-impact`.** That
       * attribute is already on the page from the target-null read the panel
       * opened with, so waiting on it resolves instantly against the *old*
       * preview and shoots the panel without the clash. And the sentence names
       * the other departure, which is what makes a mistyped date fail loudly
       * here rather than silently photograph the calm state.
       *
       * Both fields are filled before anything is waited on: `MoveImpact`
       * re-reads on every change to either string and discards stale answers
       * with its own `live` flag, so a wait between the two would be a wait on
       * a read that is about to be replaced.
       */
      test(`the move panel says who would be on two boats (${scheme})`, async ({ page }) => {
        const title = "Wreck Trip — Spiegel Grove";
        const host = "Two-Tank Reef — Christ of the Abyss";
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await boardListSettled(page);
        await page
          .getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) })
          .first()
          .click();
        await page
          .getByRole("button", { name: new RegExp(`^Move ${title},`) })
          .first()
          .click();
        await page.getByLabel("New date").fill(daysFromNow(7));
        await page.getByLabel(/^New departure time/).fill("11:30");
        // One alert per person, because two clashing crew are two facts — and
        // the muted list is still under them, which is the stack worth a
        // baseline.
        await expect(
          page.getByText(new RegExp(`is already scheduled on ${host} at that time`)),
        ).toHaveCount(2);
        await expect(page.getByText("If you move it")).toBeVisible();
        await capture(page, "schedule-builder-move-clash", scheme);
      });

      /**
       * **The state the panel refuses outright** (issue #1786) — the third and
       * last thing `MoveImpact` can draw, and the one with no baseline: a
       * warning-toned `role="alert"` above the muted costs list, saying the
       * move will not happen at all.
       *
       * The issue proposed a charter whose window had already passed.
       * `blockedReason` (`src/features/bookings/move-preflight/rules.ts`) does not read the clock:
       * it refuses a cancelled departure as `not_scheduled` and one the crew
       * have counted heads against as `already_sailed`. So the seed records a
       * single boarding through `recordRollCall`, which is cheaper, is the
       * product's own door, and leaves the departure on the board the panel is
       * opened from — a row dragged into the past would not be on it.
       *
       * `not_scheduled` is deliberately not photographed beside it. The board's
       * stream carries upcoming departures, a cancelled one is not among them,
       * and the two refusals draw the same element with different words — a
       * second capture would buy one message bundle string.
       *
       * **The wait is on the banner's own sentence**, for the reason the clash
       * capture states about `data-move-impact`: that attribute is on the page
       * from the read the panel opens with, so waiting on it proves nothing
       * about which preview is drawn.
       */
      test(`the move panel refuses a departure the crew has counted (${scheme})`, async ({
        page,
        request,
      }) => {
        const seeded = await seedFacts(request, ["troublePanels", "moveBlocked"]);
        const { moveBlocked } = seeded as {
          moveBlocked?: { tripId: string; title: string };
        };
        if (!moveBlocked) {
          throw new Error("the fact found no upcoming departure to count heads on");
        }

        // **Anchored, not a substring.** "Move <title>" *is* a substring of the
        // row's own "Move, copy, or remove <title>" — `remove` ends in `move`
        // — so a substring match re-clicks the control that disclosed the
        // panel and shuts it again, which is what the first run of this
        // capture photographed. The title comes back from the seed rather
        // than being spelled here, so it is escaped before it becomes a
        // pattern.
        const rowAction = (verb: string) =>
          new RegExp(`^${verb} ${moveBlocked.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},`);

        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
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
       * **A snorkeler and a rider aboard** (ADR 20261007-participant-types):
       * the roster's type badge, the Details row that sets their prices, the
       * manifest head count's split and the roll-call badge, on today's reef
       * boat. `the `mixedBoat` fact (`/api/test/shop`)` seats Mara and Owen
       * Quint there through `seatDiver` unless the demo seed already has, so
       * the capture reads the same on every layer of the stack.
       */
      test(`a departure carrying a snorkeler and a rider (${scheme})`, async ({
        page,
        request,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const seeded = await seedFacts(request, ["troublePanels", "mixedBoat"]);
        const { mixedBoat } = seeded as {
          mixedBoat?: { tripId: string; snorkeler: string; rider: string };
        };
        if (!mixedBoat) throw new Error("the fact found no departure to mix");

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

        // The "guest list may be out of date" line stands until the page's own
        // roster confirmation returns; arm the wait before the page can ask.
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
          // Re-establish real keyboard focus after every resize/probe so the
          // full target's ring is photographed at both light widths.
          beforeShot: async () => {
            await dismiss.focus();
            await page.keyboard.press("Shift+Tab");
            await page.keyboard.press("Tab");
            await expect(dismiss).toBeFocused();
            expect(await dismiss.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
          },
        });
      });

      // The add-a-departure form as a shop meets it all week: the quick path,
      // which the board only ever shows as a button — every field a departure
      // is born with, price included, with the rare half collapsed behind
      // "More options".
      test(`the add-a-departure panel renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await page.getByRole("link", { name: "Add a departure", exact: true }).click();
        await addPanelSettled(page);
        await capture(page, "schedule-builder-add", scheme);
      });

      // The same quick panel once a stationed site is chosen: the one line the
      // panel adds when it knows where the boat is going (ADR
      // 20260907-noaa-tide-predictions), read off the fixture table the fleet
      // serves in place of NOAA. Its own capture rather than a change to the
      // one above, which is the baseline for the panel with nothing chosen.
      test(`the add-a-departure panel with a tide window renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/schedule/board");
        await page.getByRole("heading", { name: "Schedule", level: 1 }).waitFor();
        await page.getByRole("link", { name: "Add a departure", exact: true }).click();
        await addPanelSettled(page);
        // By control name, not by label: the quick row and dive one both carry
        // a "Dive site" select, and the expanded one stays mounted-but-hidden
        // so nothing typed is lost on a collapse (e2e/dive-sites.spec.ts says
        // the same thing at its own two call sites).
        await page.locator('select[name="diveSiteId"]').selectOption({ label: "Molasses Reef" });
        await page
          .getByText(/(Next|Last) (high|low) water at .*; this departure reaches the site/)
          .waitFor();
        await capture(page, "schedule-builder-add-tide", scheme);
      });

      // The same panel at full depth — everything `/trips/new` used to be, now
      // disclosed inline (ADR 20260806-one-trip-create-form). This is the tall
      // one, and the only baseline that can catch the expanded form's own
      // rhythm: the dive-plan block, the two bordered fieldsets, and the single
      // submit that still ends it.
      test(`the expanded add-a-departure panel renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/schedule/board?add=full");
        await page.getByLabel("What is it").waitFor();
        await page.getByRole("button", { name: "Fewer options" }).waitFor();
        await addPanelSettled(page);
        await capture(page, "schedule-builder-add-full", scheme);
      });

      // The repeating-trip panel on a trip's own page. Built through the add
      // panel rather than seeded, because putting a standing charter into the
      // demo seed would move a dozen unrelated baselines (the board, the public
      // schedule, Today, the monthly report) for one section's sake. Per-test
      // reset makes the write safe, and the frozen clock makes the dates it
      // generates stable.
      test(`the repeating-trip panel renders true to the design (${scheme})`, async ({ page }) => {
        const title = "Standing Saturday charter";
        await page.goto("/shop/blue-mantis/schedule/board?add=full");
        await page.getByLabel("What is it").fill(title);
        await page.getByLabel("Date").fill(daysFromNow(4));
        await page.getByLabel("Departs").fill("08:00");
        await page.getByLabel("Returns").fill("11:00");
        await page.getByLabel("How often").selectOption("1");
        await page.getByRole("button", { name: "Put it on the board" }).click();
        // **The write's own signal, not the page's heading.** `?add=full` is
        // the board with the panel open, so the "Schedule" heading is already on
        // screen and waiting for it waits for nothing — and the crawl below
        // reads the week with `count()`, which does not auto-wait, so it
        // walked past a departure still being written and hunted it to the
        // end of the horizon (`.claude/rules/e2e.md`'s `action-race`).
        await expect(page.getByRole("status")).toContainText(title);
        await openTripFromBoard(page, title);
        await openTripAbout(page);
        // Edit trip's Repeats card: the run in one line and its door to Schedule.
        await page.locator("section#series").waitFor();
        await capture(page, "trip-repeating-panel", scheme);

        // And the run's page under Schedule, the weekday chips carrying the
        // run's real answer. One click, so it costs a click rather than a build.
        await openSeriesPage(page);
        await page.getByRole("group", { name: "Repeats on" }).waitFor();
        await capture(page, "trip-repeating-cadence", scheme);
        await page.goBack();

        // And what a diver reads on the same departure: the header's run line,
        // "Runs every … · next …" (fourth UX review, item 35).
        await page.goto(publicTripUrl(page.url().split(/[?#]/)[0] ?? page.url()));
        await page.getByText(/^Runs every /).waitFor();
        await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await capture(page, "public-trip-run-line", scheme);
      });

      // The blow-out confirm — the one deliberate step between the captain's
      // word and cancelling live bookings (ADR 20260804-blowout-cascade).
      // Read-only: nothing is cancelled by rendering it.
      test(`the blow-out confirm page renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("heading", { level: 1, name: "Call a blow-out?" }).waitFor();
        await capture(page, "blowout-confirm", scheme);
      });

      // A past day, read-only (issue #2662): yesterday's boats as the evening
      // closed them, under Schedule. Read-only by construction.
      test(`a past day renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto(`/shop/blue-mantis/schedule/day/${daysFromNow(-1)}`);
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "past-day", scheme);
      });

      // The day's weather call (ADR 20261009-day-weather-call), reached from
      // the single-trip confirm: every departure of the reef charter's day,
      // none selected, with who is booked on and crewing each; then its review,
      // every departure selected. Read-only until the review's button.
      test(`the day's weather call renders true to the design (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("link", { name: /Call several departures at once/ }).click();
        await page
          .getByRole("heading", { level: 1, name: "Call a blow-out for the day?" })
          .waitFor();
        await page.getByRole("button", { name: "Review the call" }).waitFor();
        await capture(page, "blowout-day", scheme);
        await page.getByRole("link", { name: "All departures" }).click();
        await page.waitForURL(/pick=all/);
        await page.getByRole("button", { name: "Review the call" }).click();
        await page.getByRole("heading", { level: 1, name: "Cancel these departures?" }).waitFor();
        await capture(page, "blowout-day-review", scheme, {
          beforeScreenshot: async () => {
            await expect(page.locator("[data-staff-session-lock]")).toHaveCount(0);
            await expect(
              page.getByRole("heading", { level: 1, name: "Cancel these departures?" }),
            ).toBeVisible();
          },
        });
      });

      // The cascade record — the surface a blow-out morning is worked from.
      // Calling the blow-out inside the test is safe (per-test reset) and
      // deterministic: the frozen clock pins calledAt, and with no email
      // provider in the fleet every row lands in the same "Not sent" state —
      // the honest fallback surface an unconfigured shop would really see.
      test(`the blow-out cascade record renders true to the design (${scheme})`, async ({
        page,
      }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}?blowout=1`);
        await page.getByRole("button", { name: "Call the blow-out" }).click();
        await page.getByRole("heading", { level: 1, name: "Cancellation record" }).waitFor();
        await page
          .getByRole("region", { name: /^Needs follow-up/ })
          .getByRole("columnheader", { name: "Diver" })
          .waitFor();
        // The call's toast leaves on a real 4-second timer, so whether the
        // first width caught it depended on how long the capture took: two
        // one-worker runs of one tree disagreed at vw-390. The record is the
        // subject; photograph it once the toast has gone.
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
