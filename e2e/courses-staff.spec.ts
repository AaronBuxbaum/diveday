import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  choosePartySize,
  createTrip,
  daysFromNow,
  e2eNow,
  findTripOnBoard,
  openIfClosed,
  openTripAbout,
  publicTripUrl,
} from "./helpers";

const courseNeedsInstructorCopy = staffTranslator("en-US")("trips.crew.courseNeedsInstructor");
const courseRatioFullCopy = diverTranslator("en-US")("booking.errors.courseRatioFull");

/**
 * Open one of the course editor's closed sections (visual review 2026-10-24,
 * A11): pitch, pricing, at a glance and the day-by-day stand open; the rest are
 * closed rows whose controls still post with the one Save.
 */
const openCourseSection = (page: Page, id: string) =>
  openIfClosed(page.locator(`details#${id}`).filter({ visible: true }));

/**
 * **The course editor's own hydration flag**, not "whatever carries
 * `data-hydrated`". The staff header's Search button publishes the same flag
 * (#2366), so a bare `[data-hydrated]` matches two elements and fails strict
 * mode. The guard's wrapper is the one that holds the editor's fields.
 */
const editorHydrated = (page: Page) => page.locator('[data-hydrated="true"]:has([name="summary"])');

test.describe("staff", () => {
  signedInAsOwner();

  /**
   * **A course is sessions on days** (ADR 20260919-one-idea, decision I · Tide,
   * slice 23g). Until this, the staff roster was a catalog with no time in it:
   * a diver reading `/s/<shop>/courses/<slug>` could see when a course next ran
   * and the shop teaching it could not.
   *
   * Both halves are asserted on one page because they are one reading — a
   * scannable column of dates is only useful if the gaps in it are legible, and
   * "Not scheduled" is the state the row's own Schedule act answers.
   */
  test("the course roster says when each course next runs, and where it does not", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");
    await page.getByRole("heading", { level: 1, name: "Courses" }).waitFor();

    // The seed seats this one on the board, so its row carries a date.
    const scheduled = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await expect(scheduled).toContainText(/Next /);

    // And at least one course in the catalog has no session ahead of it, which
    // is the row state the Schedule act exists for. Paired with the positive
    // above so neither passes on a string the page stopped rendering
    // (`.claude/rules/e2e.md`).
    await expect(page.getByText("Not scheduled").first()).toBeVisible();
  });

  test("staff set course pricing on the page and hide the course from scheduling", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");
    const row = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\/edit/);

    // Pricing now lives on the course page, beside the copy it prices.
    await page.getByLabel("Instruction fee").fill("149.00");
    await page.getByLabel("e-Learning fee").fill("100.00");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Course page saved");

    // The two items are billed separately, so the public page states the single
    // payment the diver makes for both.
    await page.goto("/s/blue-mantis/courses/discover-scuba-diving");
    await expect(page.getByText("$249")).toBeVisible();

    // Taking the course off the diver's catalog is the editor's own rare act,
    // below the save bar — not a standing button on all 55 roster rows. No
    // banner and no navigation: the button's own word and the header's
    // "Hidden from divers" line both flip in place.
    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await page.getByRole("button", { name: "Hide from the catalog" }).click();
    await expect(page.getByText("Hidden from divers")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show in the catalog" })).toBeVisible();

    // And the roster says so, where the badge is the one exceptional state it
    // marks. The per-row Preview icon is gone too: the roster's one door to
    // the diver's catalog is the header action, and a single course's live
    // page is named on its own editor ("Live at …").
    await page.goto("/shop/blue-mantis/courses");
    const row2 = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await expect(row2.getByText("Hidden")).toBeVisible();
    await expect(row.getByRole("link", { name: "Preview Discover Scuba Diving" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "View public page" })).toHaveAttribute(
      "href",
      "/s/blue-mantis/courses",
    );
    // Nothing on the row changes visibility any more — the row carries no
    // standing control at all.
    await expect(row2.getByRole("button")).toHaveCount(0);
  });

  test("the roster reads as one ledger, agency by agency, in progression order", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");

    // The order a counter conversation walks, not the alphabet: a first taste,
    // then the entry card, then what it opens. Alphabetical would have opened
    // on "Advanced Open Water Diver" — the one course a beginner cannot take.
    // Rows, not title spans: the "Hidden" badge is its own element too, and a
    // sibling test in this file hides a course — matching on the row that
    // *starts* with the title keeps the order readable either way.
    // Issue 623 expanded the published catalog beyond one screenful. Walk the
    // real pager so this assertion covers the whole PADI ladder while keeping
    // the roster's deliberate 20-row page size.
    const rows: string[] = [];
    const headings: string[] = [];
    let visited = 0;
    let pageCount = 0;
    for (;;) {
      // **Wait for the pager before reading anything off the page.** This route
      // is `instant = true`, so a navigation paints the segment's `loading.tsx`
      // first and the roster streams in behind it; `count()` and
      // `allInnerTexts()` are the two locator calls that do *not* retry, so
      // reading either against that skeleton answers 0 and `[]` truthfully
      // about a page that simply has not arrived. The pager is the right anchor
      // because it renders on every page of a multi-page list, last one
      // included (`Pager` returns null only when `pageCount <= 1`), so its
      // presence means the streamed body is here — after which the reads below
      // are answers about the roster rather than about the skeleton.
      //
      // That is not hypothetical. On 2026-09-04 this walk broke one page early
      // on CI and the suite reported a *missing agency* — `["PADI", "SDI"]`
      // against an expected `["PADI", "SDI", "SSI"]` — because SSI sorts last
      // and therefore lives on the last page. The same non-retrying `count()`
      // had already been root-caused in `openTripTab` two days before.
      const pager = page.getByRole("navigation", { name: "Pages" });
      await expect(pager).toBeVisible();
      const position = (await pager.getByText(/^Page \d+ of \d+/).innerText()).match(
        /^Page (\d+) of (\d+)/,
      );
      expect(position, "the pager did not state its position").not.toBeNull();
      pageCount = Number(position?.[2]);
      visited += 1;

      // The roster's own agency groups only: the follow-ups below it ("Cards to
      // process", "Next steps") are h2s and lists too, and the demo seeds both.
      rows.push(
        ...(await page.locator('main ul[aria-labelledby^="agency-"] > li').allInnerTexts()),
      );
      headings.push(...(await page.locator('main h2[id^="agency-"]').allInnerTexts()));

      const next = pager.getByRole("link", { name: "Next" });
      if ((await next.count()) === 0) break;
      // Read the server-rendered destination before navigating. A client-side
      // click can leave the old pager in the DOM during the RSC transition,
      // making the next iteration race a disappearing link on a long catalog.
      const href = await next.getAttribute("href");
      if (!href) break;
      await page.goto(href);
    }
    // The guard that makes a truncated walk say so. Without it, stopping early
    // is indistinguishable from a group that genuinely is not there, and the
    // failure lands on an assertion two screens further down.
    expect(visited, `the pager walk stopped after ${visited} of ${pageCount} pages`).toBe(
      pageCount,
    );
    const at = (title: string) => rows.findIndex((row) => row.trimStart().startsWith(title));
    expect(at("Discover Scuba Diving")).toBeGreaterThanOrEqual(0);
    expect(at("Discover Scuba Diving")).toBeLessThan(at("Open Water Diver"));
    expect(at("Open Water Diver")).toBeLessThan(at("Advanced Open Water Diver"));
    expect(at("Advanced Open Water Diver")).toBeLessThan(at("Rescue Diver"));
    expect(at("Rescue Diver")).toBeLessThan(at("Divemaster"));

    // Slice 9g of ADR 20260827-the-shops-shelves: agency is a group heading,
    // never a tab and never a pill down every row. The whole catalog is on one
    // Pager, so a shop teaching two ladders reads both — which the tab strip
    // made impossible — and the query sorts agency-major, so each agency is
    // named once across the whole walk rather than resuming below the next.
    // A group that spans a page boundary re-renders its heading on the next
    // page — that is the grouping composing with the Pager rather than
    // replacing it. What must never happen is a group *resuming* after
    // another one, so consecutive repeats collapse and the runs are compared.
    const runs = headings
      .map((heading) => heading.trim())
      .filter((heading, index, all) => heading !== all[index - 1]);
    expect(runs).toEqual(["PADI", "SDI", "SSI"]);
    // Matched on the row's own opening title. These were written against one
    // agency's tab, where a substring was unambiguous; on one ungrouped walk
    // "Divemaster" also catches SDI's own "SDI Divemaster" — two real courses at
    // different prices, not a duplicated row — and a prerequisite line ("Rescue
    // Diver or higher") can carry another course's title through the middle of a
    // row. The third line is new: it pins SDI's ladder into the same check
    // rather than letting it fall out of the assertion.
    const rowsTitled = (title: string) => rows.filter((row) => row.trimStart().startsWith(title));
    expect(rowsTitled("SSI Open Water Diver")).toHaveLength(1);
    expect(rowsTitled("Divemaster")).toHaveLength(1);
    expect(rowsTitled("SDI Divemaster")).toHaveLength(1);

    // No filter survives: `?agency=` was a real URL and is now an ignored one,
    // which must show the same catalog rather than an empty roster.
    await page.goto("/shop/blue-mantis/courses?agency=ssi");
    await expect(page.getByRole("navigation", { name: "Filter courses by agency" })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: "PADI" })).toBeVisible();
  });

  test("a course page schedules a session of itself, opening the board's add panel", async ({
    page,
  }) => {
    // A course the shop runs: the seed seats Discover Scuba Diving on the
    // board, so its page offers "Schedule a session" in its header (third UX
    // review, item 35; the row's own action moved there in visual review
    // 2026-10-24, A39, so a row is one link).
    await page.goto("/shop/blue-mantis/courses");
    await page.getByRole("link", { name: "Edit Discover Scuba Diving", exact: true }).click();
    await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\/edit$/);
    await page.getByRole("link", { name: "Schedule a session", exact: true }).click();
    // The one trip-creation path, not a second one (ADR
    // 20260806-one-trip-create-form) — the panel opens with the course
    // preselected and the title placeholder already shaped for it.
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/schedule\/board\?course=[0-9a-f-]{36}$/);
    await expect(page.getByLabel("What is it")).toBeVisible();
    // By name, not label: every board row carries an aria-label naming the
    // departure ("Copy Open Water Diver — …"), and a substring label match
    // sweeps those up alongside the panel's own select.
    const course = page.locator('select[name="courseId"]');
    await expect(course).toHaveValue(/[0-9a-f-]{36}/);
    // The preselected course is the one whose row was clicked, not the first
    // in the list — the whole point of arriving here from the catalog.
    await expect(course).toContainText("Discover Scuba Diving");
    await expect(page.getByLabel("What is it")).toHaveAttribute(
      "placeholder",
      /Discover Scuba Diving — Session 1/,
    );
    await expect(page.getByText(/per diver, the course’s price/)).toBeVisible();
    const tripFee = page.locator('input[name="priceDollars"]');
    await expect(tripFee).toBeHidden();
    await expect(tripFee).toBeDisabled();
  });

  /**
   * **55 courses, findable in one line** (third UX review, item 35): a title
   * search and Scheduled / Not yet / Hidden views, and "Schedule" only on a
   * course the shop runs rather than on every catalog entry.
   */
  test("the roster searches by title and narrows to a view", async ({ page }) => {
    await page.goto("/shop/blue-mantis/courses");
    const search = page.getByRole("searchbox", { name: "Search courses" });
    await search.fill("Drift");
    await search.press("Enter");
    await page.waitForURL(/[?&]q=Drift/);
    const drift = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Drift Diver", { exact: true }) });
    await expect(drift).toBeVisible();
    // Copied from the catalog and never on the board (the seed runs no Drift
    // Diver session): a door to its editor, no Schedule.
    await expect(drift.getByRole("link", { name: /^Schedule a session of/ })).toHaveCount(0);

    // The editor is the first session's door (#2561): "Schedule a session"
    // opens the board's add panel for that course.
    await drift.getByRole("link", { name: /^Edit Drift Diver/ }).click();
    await page.getByRole("link", { name: "Schedule a session", exact: true }).click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/schedule\/board\?course=[0-9a-f-]{36}$/);
    await expect(page.locator('select[name="courseId"]')).toContainText("Drift Diver");
    await page.goBack();
    await page.goBack();

    const views = page.getByRole("navigation", { name: "Course views" });
    await views.getByRole("link", { name: "Scheduled" }).click();
    await page.waitForURL(/[?&]view=scheduled/);
    await expect(page.getByText("No courses match")).toBeVisible();

    await page.getByRole("link", { name: "Clear search" }).click();
    await expect(page).not.toHaveURL(/[?&]q=/);
    const scheduled = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Discover Scuba Diving", { exact: true }) });
    await expect(scheduled).toContainText(/Next /);
    await expect(page.getByText("Not scheduled")).toHaveCount(0);
    await views.getByRole("link", { name: "All", exact: true }).click();
    await expect(page).not.toHaveURL(/[?&]view=/);
    await expect(page.getByText("Not scheduled").first()).toBeVisible();
  });

  test("staff edit a seeded course page, toggle it live, and a signed-out diver reads it", async ({
    page,
  }) => {
    // Chains several sequential navigations and status-toast waits — same
    // aggregate-cost reasoning as the visual specs' test.setTimeout:
    // legitimate per-step cost under 2-worker CI load can sum past the
    // default 15s test budget even when no individual step is stuck.
    test.setTimeout(30_000);
    await page.goto("/shop/blue-mantis/courses");
    // Every course ships pre-filled and visible — there is no catalog to import
    // from. Open Rescue Diver straight from the roster. Match the title exactly:
    // the Divemaster row names "Rescue Diver or higher" in its prerequisite line.
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Rescue Diver", { exact: true }) });
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/courses\/rescue-diver\/edit/);

    // "Live at" names the URL a diver actually has (ADR
    // 20260803-public-shop-namespace) — the shop copies this into its own
    // links and posts.
    const liveAt = page.getByRole("link", { name: "/s/blue-mantis/courses/rescue-diver" });
    await expect(liveAt).toHaveAttribute("href", "/s/blue-mantis/courses/rescue-diver");

    await page.getByRole("button", { name: "Add day" }).click();
    await page.getByLabel("Day 4 title").fill("Day 4");
    await page.getByLabel("Day 4 start time").fill("09:00");
    await page.getByLabel("Day 4 end time").fill("12:00");
    // One textarea, one item per line — the same shape as Included / Not
    // included above it, not a row of inputs with their own Add/Remove pair.
    await page.getByLabel("Day 4 — what happens").fill("Scenario retest\nDebrief and paperwork");
    // Two boxes per pair now, not one textarea carrying a blank-line format
    // (issue #815). The seeded course already has questions; this adds one.
    await openCourseSection(page, "faq");
    await page.getByRole("button", { name: "Add a question" }).click();
    await page
      .getByLabel(/^Question \d+$/)
      .last()
      .fill("Do I need my own gear?");
    await page.getByLabel("Answer").last().fill("No — we provide everything.");
    // No "this is a taster session" box to tick. Which courses are tasters is
    // DiveDay's own catalogue fact, not a shop's claim, and the flag picks the
    // tighter 2:1 in-water ratio — a checkbox on the marketing form was a way
    // to switch that cap off on a boat full of first-timers.
    await expect(page.getByRole("checkbox", { name: /taster session/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Course page saved");

    // The editor's one primary is Save; visibility is a quiet `secondary`
    // beneath it, and the "Live at" link above already opens the page the
    // removed Preview button opened. A *hidden* course is the one exception
    // and grows a Preview link of its own, because its public URL answers 404
    // to anyone carrying no signed capability (issue #1735) — Rescue Diver is
    // live here, so there is still nothing to find.
    await expect(page.getByRole("button", { name: "Hide from the catalog" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Preview" })).toHaveCount(0);

    // A diver arrives with no session at all.
    await page.context().clearCookies();
    await page.goto("/s/blue-mantis/courses/rescue-diver");
    await expect(page.getByRole("heading", { name: "Rescue Diver", level: 1 })).toBeVisible();
    // Admission is stated once, in the block that also owns the shop's own
    // prerequisite prose — labelled separately so the two can never be read as
    // one continuous claim. The spec chips carry logistics only.
    const admission = page.getByRole("region", { name: "Who can enroll" });
    await expect(admission.getByText("Advanced Open Water or higher")).toBeVisible();
    await expect(admission.getByRole("heading", { name: "From the shop" })).toBeVisible();
    await expect(page.getByLabel("At a glance")).not.toContainText("Advanced Open Water or higher");
    await expect(page.getByRole("heading", { name: "Day 4" })).toBeVisible();
    // Both typed lines survived the textarea round trip as separate items.
    await expect(page.getByText("Scenario retest")).toBeVisible();
    await expect(page.getByText("Debrief and paperwork")).toBeVisible();
    await expect(page.getByText("Do I need my own gear?")).toBeVisible();

    // The editor stays closed to that same visitor — and so does the staff
    // roster, which is now an ordinary /shop page (ADR
    // 20260803-public-shop-namespace). The diver's catalog index lives in the
    // public namespace instead, and carries no edit affordance.
    await page.goto("/shop/blue-mantis/courses/rescue-diver/edit");
    await expect(page).toHaveURL(/\/sign-in/);
    await page.goto("/shop/blue-mantis/courses/new");
    await expect(page).toHaveURL(/\/sign-in/);
    await page.goto("/shop/blue-mantis/courses");
    await expect(page).toHaveURL(/\/sign-in/);
    await page.goto("/s/blue-mantis/courses");
    await expect(page).not.toHaveURL(/\/sign-in/);
    await expect(page.getByRole("heading", { level: 1, name: "Courses" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  });

  test("oversize and over-limit course photos are rejected client-side (CR-011)", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");
    const row = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\/edit/);

    await openCourseSection(page, "photos");
    const heroInput = page.locator('input[name="heroImageFile"]').filter({ visible: true });
    await heroInput.setInputFiles({
      name: "hero.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.alloc(6 * 1024 * 1024), // over the 5 MB course-photo limit
    });
    await expect(page.getByRole("alert").filter({ hasText: "over 5 MB" })).toBeVisible();
    await expect(heroInput).toHaveValue("");

    // The gallery accepts new photos in small batches (next.config.ts's Server
    // Actions body limit is sized for that batch, not an unbounded multi-file
    // body) — picking more than the batch cap at once is rejected the same way.
    const galleryInput = page.locator('input[name="galleryImageFiles"]').filter({ visible: true });
    await galleryInput.setInputFiles([
      { name: "one.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(1024) },
      { name: "two.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(1024) },
      { name: "three.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(1024) },
    ]);
    await expect(
      page.getByRole("alert").filter({ hasText: "up to 2 photos at a time" }),
    ).toBeVisible();
    await expect(galleryInput).toHaveValue("");
  });

  test("a diver books a course session from its public page", async ({ page }) => {
    // Creates its session through the board's add panel (ADR
    // 20260806-one-trip-create-form) and then walks staff crewing, a public
    // catalog page, and a booking — aggregate per-navigation cost across a long
    // sequence, not a hang; same reasoning as the sibling tests above.
    test.setTimeout(30_000);
    // Schedule this run's own session rather than spending a seeded seat: the e2e
    // database persists across runs, so a test that books the demo session works
    // exactly six times and then fails as "full".
    const sessionTitle = `Open Water Diver — session ${e2eNow().getTime()}`;
    await createTrip(page, {
      course: "Open Water Diver",
      title: sessionTitle,
      // Keep the test-created class clear of the seeded Deep Diver session,
      // which spans into day 21 and intentionally exercises crew overlap rules.
      date: daysFromNow(24),
      departsAt: "08:00",
      returnsAt: "17:00",
    });

    // A course session refuses bookings until an instructor is on its crew — the
    // rule that makes this flow safe, and the reason the seeded session works.
    // Anchored to the full accessible name: an unpriced trip's card also
    // carries a "Set a price for {title}, ..." link whose name contains the
    // session title as a substring, so an unanchored pattern matches both.
    await (await findTripOnBoard(page, "blue-mantis", new RegExp(`^${sessionTitle}$`))).click();
    await openTripAbout(page);
    await expect(page.getByText(courseNeedsInstructorCopy)).toBeVisible();
    // Per-person assign, the same mutation Today's departure board uses
    // (Lens 17 task 139) — not a checkbox roster with a single submit.
    // The crew picker is controlled: a pick before hydration silently no-ops
    // (the DOM changes, no action fires), so wait for the marker first.
    await openTripAbout(page);
    await expect(page.getByLabel("Assign crew")).toHaveAttribute("data-hydrated", "true");
    await page.getByLabel("Assign crew").selectOption({ label: "Marcus Webb" });
    await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
    await expect(page.getByText(courseNeedsInstructorCopy)).toBeHidden();

    await page.context().clearCookies();
    await page.goto("/s/blue-mantis/courses/open-water-diver");
    await expect(page.getByRole("heading", { name: "Upcoming dates" })).toBeVisible();
    // Sessions are listed soonest first, so the one just scheduled 21 days out is
    // the last — and the only one this test may consume a seat from.
    await page.getByRole("link", { name: "Enroll on this date" }).last().click();
    await expect(page.getByText("Course session · Open Water Diver")).toBeVisible();

    // The booking form is controlled, so wait for hydration before typing.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    const diver = `Ravi ${e2eNow().getTime()}`;
    await page.getByRole("textbox", { name: "Name" }).fill(diver);
    await page
      .getByRole("textbox", { name: "Email" })
      .fill(`ravi-${e2eNow().getTime()}@example.com`);
    await acceptAgeAttestation(page);
    await page
      .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
      .click();
    await expect(page.getByRole("heading", { name: /You’ve got a seat, Ravi/ })).toBeVisible();
  });

  // PADI's published entry-level in-water ratio (H-20260724-certification-levels-agency-rules, src/lib/training/course-ratios.ts):
  // a solo instructor seats at most 8 students, independent of the trip's own
  // stated capacity. Set the trip's capacity well above 8 so the ratio — not
  // capacity — is what blocks the 9th booking.
  test("a solo-instructor course session refuses a booking past the 8-seat ratio", async ({
    page,
  }) => {
    // Two full booking rounds (6 divers, then 2 more) plus the session setup
    // and a third ratio-refused attempt: many real, sequential steps, none
    // stuck. Measured 2026-10-24: 24.0s locally at one worker (4.2s of it the
    // per-test reset, every booking round about 3s), 30.6s of 30 on CI.
    test.setTimeout(45_000);
    const sessionTitle = `Ratio test session ${e2eNow().getTime()}`;
    await createTrip(page, {
      course: "Open Water Diver",
      title: sessionTitle,
      date: daysFromNow(22),
      departsAt: "08:00",
      returnsAt: "17:00",
      capacity: 12,
    });

    // Anchored to the full accessible name: an unpriced trip's card also
    // carries a "Set a price for {title}, ..." link whose name contains the
    // session title as a substring, so an unanchored pattern matches both.
    await (await findTripOnBoard(page, "blue-mantis", new RegExp(`^${sessionTitle}$`))).click();
    // The crew picker is controlled: a pick before hydration silently no-ops
    // (the DOM changes, no action fires), so wait for the marker first.
    await openTripAbout(page);
    await expect(page.getByLabel("Assign crew")).toHaveAttribute("data-hydrated", "true");
    await page.getByLabel("Assign crew").selectOption({ label: "Marcus Webb" }); // the seeded instructor
    await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
    const tripUrl = page.url();

    await page.context().clearCookies();
    const stamp = e2eNow().getTime();
    const bookSlots = async (count: number, offset: number) => {
      await page.goto(publicTripUrl(tripUrl));
      await choosePartySize(page, count);
      for (let i = 0; i < count; i++) {
        const label = offset + i;
        const nameField =
          i === 0
            ? page.getByLabel("Name", { exact: true })
            : page.getByLabel(`Diver ${i + 1} name`);
        const emailField =
          i === 0
            ? page.getByLabel("Email", { exact: true })
            : page.getByLabel(`Diver ${i + 1} email`);
        await nameField.fill(`Ratio Diver ${label}`);
        if (i > 0) {
          await page
            .getByLabel("Use the main contact’s email for this diver")
            .nth(i - 1)
            .uncheck();
        }
        await emailField.fill(`ratio-${stamp}-${label}@example.com`);
      }
      await acceptAgeAttestation(page);
      await page
        .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
        .click();
      await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toBeVisible();
    };

    // Two party bookings fill the 8-seat ratio (6 + 2); the trip's own
    // capacity (12) still has four seats open.
    await bookSlots(6, 0);
    await bookSlots(2, 6);

    // The 9th diver hits the ratio, not capacity.
    await page.goto(publicTripUrl(tripUrl));
    // The booking form is controlled, so wait for hydration before typing.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel("Name", { exact: true }).fill(`Ratio Diver ${stamp}-9`);
    await page.getByLabel("Email", { exact: true }).fill(`ratio-${stamp}-9@example.com`);
    await acceptAgeAttestation(page);
    await page
      .getByRole("button", { name: /^(Book (this seat|\d+ seats|the last seat)|Enroll)$/ })
      .click();
    await expect(page.getByText(courseRatioFullCopy)).toBeVisible();
  });

  test("a depth marker follows the shop's unit, and a broken one is refused rather than published", async ({
    page,
  }) => {
    // Course prose is the shop's own free text, so a depth in it could never
    // follow `shops.depth_unit` — a Key Largo shop read "No deeper than 12
    // meters" on its own page. `{depth18}` resolves at render instead
    // (ADR 20260814-course-depth-markers).
    await page.goto("/shop/blue-mantis/courses/wreck-diver/edit");
    // Wait for hydration before typing, the same signal and the same reason as
    // the save-bar test below (#1717) — this one typed blind on both of its
    // visits. React re-applies a `defaultValue` while it hydrates, so a `fill`
    // that lands first is thrown away and the box goes back to the row's own
    // text. Here that is silent: the save succeeds on the text the writer did
    // not type, and the assertion that fails is the *next* one.
    await expect(editorHydrated(page)).toBeVisible();
    await page.getByLabel("Subhead").fill("Plan every dive to {depth18}");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Course page saved");

    // Resolved on the way out, in whichever unit this shop is set to — never
    // the raw marker, which is the failure a diver would actually see.
    await page.goto("/s/blue-mantis/courses/wreck-diver");
    const subhead = page.getByText(/Plan every dive to/);
    await expect(subhead).toBeVisible();
    await expect(subhead).toContainText(/Plan every dive to (18 meters|60 feet)/);
    await expect(page.getByText("{depth")).toHaveCount(0);

    // A half-edited marker is refused at save, with the offending box focused
    // — the whole point of validating here is that nothing reaches a diver
    // with its own braces showing.
    await page.goto("/shop/blue-mantis/courses/wreck-diver/edit");
    // The visit that actually failed on CI (2026-09-16, shard 1/4): the broken
    // marker was thrown away by hydration, the *valid* text from the save above
    // was posted instead, and the refusal this asserts never happened — so the
    // wait burned its eight seconds and reported the alert as simply absent.
    await expect(editorHydrated(page)).toBeVisible();
    await page.getByLabel("Subhead").fill("Plan every dive to {depth 18}");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // Filtered, not bare: Next's own route announcer is a `role="alert"` too.
    await expect(page.getByRole("alert").filter({ hasText: "depth markers" })).toContainText(
      "is broken, so nothing saved",
    );

    // Refused means refused: the previously saved sentence is still what a
    // diver reads.
    await page.goto("/s/blue-mantis/courses/wreck-diver");
    await expect(page.getByText(/Plan every dive to/)).toContainText(/(18 meters|60 feet)/);
  });

  /**
   * **On a phone the everyday sections stand open** (visual review
   * 2026-10-24, A11). The pitch, pricing, at a glance and day by day are what
   * the page is edited for, so they are open at 390 as on a desktop; the rest
   * are closed rows, and an edit in one still saves.
   */
  test("on a phone, the everyday sections stand open and a closed row's edit still saves", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await expect(editorHydrated(page)).toBeAttached();
    await expect(page.getByRole("navigation", { name: "Sections", exact: true })).toHaveCount(0);

    await page.getByLabel("Instruction fee").fill("151.00");
    await page.locator("#fee-covers > summary").click();
    await expect(page.locator("#fee-covers")).toHaveAttribute("open", "");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Course page saved");

    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await expect(page.getByLabel("Instruction fee")).toHaveValue(/151/);
  });

  /**
   * **The save bar names the section holding the edit** (ADR
   * 20260827-the-shops-shelves, decision 2): the sentence beside Save says
   * which section the writer changed rather than "Unsaved changes" about four
   * thousand pixels of form. The rail that once sat beside it is gone (visual
   * review 2026-10-24, A11).
   */
  test("the save bar names the section holding the edit", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto("/shop/blue-mantis/courses/open-water-diver/edit");
    await expect(page.getByRole("navigation", { name: "Sections", exact: true })).toHaveCount(0);

    // A clean form says nothing at all — the note is a consequence, not a label.
    await expect(page.getByText(/^Unsaved changes/)).toHaveCount(0);

    // Wait for hydration before typing. The dirty flag is the guard's
    // `onInputCapture`, so a keystroke landing before React attaches is a native
    // event nobody is listening to: the box holds the text and the bar never says
    // so, and nothing later in the test types again to recover it. The guard
    // renders `data-hydrated` for exactly this and the visual suite already waits
    // on the same signal; only this spec typed blind. Failed that way twice on CI
    // on 2026-09-11, on two different heads, passing on a re-run in between.
    await expect(editorHydrated(page)).toBeVisible();

    await page.getByLabel("Subhead").fill("Three days from pool to reef");
    await expect(page.getByText("Unsaved changes in The pitch")).toBeVisible();

    // A second section, and the note counts instead of listing: two names on
    // one line beside a button is a sentence nobody reads.
    await page.getByLabel("Duration").fill("Three days");
    await expect(page.getByText("Unsaved changes in 2 sections")).toBeVisible();
  });
});
