import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  choosePartySize,
  daysFromNow,
  e2eNow,
  publicTripUrl,
} from "./helpers";
import { createTrip, findTripOnBoard, openTripAbout } from "./trip-page-helpers";

const diverCopy = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const courseNeedsInstructorCopy = staffTranslator("en-US")("trips.crew.courseNeedsInstructor");
const courseRatioFullCopy = diverTranslator("en-US")("booking.errors.courseRatioFull");

/** Open one of the course editor's closed sections; closed rows still post with the one Save. */
const openCourseSection = (page: Page, id: string) =>
  openIfClosed(page.locator(`details#${id}`).filter({ visible: true }));

/** **The course editor's own hydration flag**: the header's Search button publishes the same flag. */
const editorHydrated = (page: Page) => page.locator('[data-hydrated="true"]:has([name="summary"])');

test.describe("staff", () => {
  signedInAsOwner();

  /**
   * The roster says when each course next runs; a row's Schedule act answers "Not scheduled".
   */
  test("the course roster says when each course next runs, and where it does not", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");
    await page.getByRole("heading", { level: 1, name: "Courses" }).waitFor();

    // The seed seats this one on the board, so its row carries a date.
    const scheduled = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await expect(scheduled).toContainText(/Next /);

    // Paired with the positive above, so neither passes on a string the page stopped rendering.
    await expect(page.getByText(staff("courses.list.notScheduled")).first()).toBeVisible();
  });

  test("staff set course pricing on the page and hide the course from scheduling", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");
    const row = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\/edit/);

    // Pricing now lives on the course page, beside the copy it prices.
    await page.getByLabel(staff("courses.edit.instructionFeeLabel")).fill("149.00");
    await page.getByLabel(staff("courses.edit.eLearningFeeLabel")).fill("100.00");
    await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

    // The two items are billed separately, so the public page states the single payment for both.
    await page.goto("/s/blue-mantis/courses/discover-scuba-diving");
    await expect(page.getByText("$249")).toBeVisible();

    // Hiding is the editor's own rare act below the save bar; the button's word and the header line flip
    // in place.
    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await page.getByRole("button", { name: staff("courses.edit.hideFromCatalog") }).click();
    await expect(page.getByText("Hidden from divers")).toBeVisible();
    await expect(
      page.getByRole("button", { name: staff("courses.edit.showInCatalog") }),
    ).toBeVisible();

    // The roster badges the one exceptional state.
    await page.goto("/shop/blue-mantis/courses");
    const row2 = page.getByRole("listitem").filter({ hasText: "Discover Scuba Diving" });
    await expect(row2.getByText(staff("courses.list.hidden"))).toBeVisible();
    await expect(row.getByRole("link", { name: "Preview Discover Scuba Diving" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: staff("trips.about.viewPublic") })).toHaveAttribute(
      "href",
      "/s/blue-mantis/courses",
    );
    // The row carries no standing control at all.
    await expect(row2.getByRole("button")).toHaveCount(0);
  });

  test("the roster reads as one ledger, agency by agency, in progression order", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/courses");

    // The order a counter conversation walks, not the alphabet, which would open on a course a beginner
    // cannot take. Rows that start with the title, since a sibling test adds a "Hidden" badge. Walk the
    // real pager: the catalog runs past one 20-row page.
    const rows: string[] = [];
    const headings: string[] = [];
    let visited = 0;
    let pageCount = 0;
    for (;;) {
      // Wait for the pager before reading: `count()` and `allInnerTexts()` do not retry, and against the
      // `loading.tsx` skeleton they answer 0 and `[]`. The pager renders on every page of a multi-page list,
      // so it means the body is here.
      const pager = page.getByRole("navigation", { name: staff("shared.pager.label") });
      await expect(pager).toBeVisible();
      const position = (await pager.getByText(/^Page \d+ of \d+/).innerText()).match(
        /^Page (\d+) of (\d+)/,
      );
      expect(position, "the pager did not state its position").not.toBeNull();
      pageCount = Number(position?.[2]);
      visited += 1;

      // The roster's agency groups only: the follow-ups below are h2s and lists too.
      rows.push(
        ...(await page.locator('main ul[aria-labelledby^="agency-"] > li').allInnerTexts()),
      );
      headings.push(...(await page.locator('main h2[id^="agency-"]').allInnerTexts()));

      const next = pager.getByRole("link", { name: "Next" });
      if ((await next.count()) === 0) break;
      // Read the href before navigating: a client click can leave the old pager in the DOM mid-transition.
      const href = await next.getAttribute("href");
      if (!href) break;
      await page.goto(href);
    }
    // A truncated walk says so here, not as a missing group further down.
    expect(visited, `the pager walk stopped after ${visited} of ${pageCount} pages`).toBe(
      pageCount,
    );
    const at = (title: string) => rows.findIndex((row) => row.trimStart().startsWith(title));
    expect(at("Discover Scuba Diving")).toBeGreaterThanOrEqual(0);
    expect(at("Discover Scuba Diving")).toBeLessThan(at("Open Water Diver"));
    expect(at("Open Water Diver")).toBeLessThan(at("Advanced Open Water Diver"));
    expect(at("Advanced Open Water Diver")).toBeLessThan(at("Rescue Diver"));
    expect(at("Rescue Diver")).toBeLessThan(at("Divemaster"));

    // Agency is a group heading (ADR 20260827-the-shops-shelves), sorted agency-major. A group spanning a
    // page boundary repeats its heading on the next page; what must never happen is a group resuming after
    // another, so consecutive repeats collapse before the runs are compared.
    const runs = headings
      .map((heading) => heading.trim())
      .filter((heading, index, all) => heading !== all[index - 1]);
    expect(runs).toEqual(["PADI", "SDI", "SSI"]);
    // Matched on the row's opening title: "Divemaster" also catches "SDI Divemaster", and a prerequisite
    // line can carry another course's title.
    const rowsTitled = (title: string) => rows.filter((row) => row.trimStart().startsWith(title));
    expect(rowsTitled("SSI Open Water Diver")).toHaveLength(1);
    expect(rowsTitled("Divemaster")).toHaveLength(1);
    expect(rowsTitled("SDI Divemaster")).toHaveLength(1);

    // `?agency=` is ignored now, and must show the same catalog rather than an empty roster.
    await page.goto("/shop/blue-mantis/courses?agency=ssi");
    await expect(page.getByRole("navigation", { name: "Filter courses by agency" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { level: 2, name: staff("schedule.builder.courseAgencies.padi") }),
    ).toBeVisible();
  });

  test("a course page schedules a session of itself, opening the board's add panel", async ({
    page,
  }) => {
    // The seed runs Discover Scuba Diving, so its page offers "Schedule a session" in its header.
    await page.goto("/shop/blue-mantis/courses");
    await page.getByRole("link", { name: "Edit Discover Scuba Diving", exact: true }).click();
    await expect(page).toHaveURL(/\/courses\/discover-scuba-diving\/edit$/);
    await page
      .getByRole("link", { name: staff("courses.edit.scheduleSession"), exact: true })
      .click();
    // The one trip-creation path (ADR 20260806-one-trip-create-form), with the course preselected.
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/schedule\/board\?course=[0-9a-f-]{36}$/);
    await expect(page.getByLabel(staff("schedule.builder.whatIsIt"))).toBeVisible();
    // By name, not label: board rows carry aria-labels naming their departure.
    const course = page.locator('select[name="courseId"]');
    await expect(course).toHaveValue(/[0-9a-f-]{36}/);
    // The preselected course is the one clicked, not the first in the list.
    await expect(course).toContainText("Discover Scuba Diving");
    await expect(page.getByLabel(staff("schedule.builder.whatIsIt"))).toHaveAttribute(
      "placeholder",
      /Discover Scuba Diving — Session 1/,
    );
    await expect(page.getByText(/per diver, the course’s price/)).toBeVisible();
    const tripFee = page.locator('input[name="priceDollars"]');
    await expect(tripFee).toBeHidden();
    await expect(tripFee).toBeDisabled();
  });

  /** **55 courses, findable in one line**: a title search and Scheduled / Not yet / Hidden views. */
  test("the roster searches by title and narrows to a view", async ({ page }) => {
    await page.goto("/shop/blue-mantis/courses");
    const search = page.getByRole("searchbox", { name: staff("courses.list.searchLabel") });
    await search.fill("Drift");
    await search.press("Enter");
    await page.waitForURL(/[?&]q=Drift/);
    const drift = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Drift Diver", { exact: true }) });
    await expect(drift).toBeVisible();
    // Never on the board, so a door to its editor and no Schedule.
    await expect(drift.getByRole("link", { name: /^Schedule a session of/ })).toHaveCount(0);

    // The editor is the first session's door: "Schedule a session" opens the board's add panel.
    await drift.getByRole("link", { name: /^Edit Drift Diver/ }).click();
    await page
      .getByRole("link", { name: staff("courses.edit.scheduleSession"), exact: true })
      .click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/schedule\/board\?course=[0-9a-f-]{36}$/);
    await expect(page.locator('select[name="courseId"]')).toContainText("Drift Diver");
    await page.goBack();
    await page.goBack();

    const views = page.getByRole("navigation", { name: staff("courses.list.views.label") });
    await views.getByRole("link", { name: staff("courses.list.views.scheduled") }).click();
    await page.waitForURL(/[?&]view=scheduled/);
    await expect(page.getByText(staff("courses.list.noMatch"))).toBeVisible();

    await page.getByRole("link", { name: staff("courses.list.searchClear") }).click();
    await expect(page).not.toHaveURL(/[?&]q=/);
    const scheduled = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Discover Scuba Diving", { exact: true }) });
    await expect(scheduled).toContainText(/Next /);
    await expect(page.getByText(staff("courses.list.notScheduled"))).toHaveCount(0);
    await views.getByRole("link", { name: staff("courses.list.views.all"), exact: true }).click();
    await expect(page).not.toHaveURL(/[?&]view=/);
    await expect(page.getByText(staff("courses.list.notScheduled")).first()).toBeVisible();
  });

  test("staff edit a seeded course page, toggle it live, and a signed-out diver reads it", async ({
    page,
  }) => {
    // Several sequential navigations and status waits.
    test.setTimeout(30_000);
    await page.goto("/shop/blue-mantis/courses");
    // Match the title exactly: the Divemaster row names "Rescue Diver or higher".
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByText("Rescue Diver", { exact: true }) });
    await row.getByRole("link", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/courses\/rescue-diver\/edit/);

    // "Live at" names the URL a diver has (ADR 20260803-public-shop-namespace).
    const liveAt = page.getByRole("link", { name: "/s/blue-mantis/courses/rescue-diver" });
    await expect(liveAt).toHaveAttribute("href", "/s/blue-mantis/courses/rescue-diver");

    await page.getByRole("button", { name: staff("courses.dayByDay.addDay") }).click();
    await page.getByLabel("Day 4 title").fill("Day 4");
    await page.getByLabel("Day 4 start time").fill("09:00");
    await page.getByLabel("Day 4 end time").fill("12:00");
    // One textarea, one item per line.
    await page.getByLabel("Day 4 — what happens").fill("Scenario retest\nDebrief and paperwork");
    // Two boxes per question-and-answer pair; the seeded course already has some.
    await openCourseSection(page, "faq");
    await page.getByRole("button", { name: staff("courses.faq.addFaq") }).click();
    await page
      .getByLabel(/^Question \d+$/)
      .last()
      .fill("Do I need my own gear?");
    await page
      .getByLabel(staff("courses.faq.answerLabel"))
      .last()
      .fill("No — we provide everything.");
    // No "taster session" box: which courses are tasters is DiveDay's catalogue fact, and the flag sets the
    // tighter 2:1 in-water ratio a shop must not switch off.
    await expect(page.getByRole("checkbox", { name: /taster session/ })).toHaveCount(0);
    await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

    // The editor's one primary is Save; visibility is a quiet secondary. A hidden course grows its own
    // Preview link, since its public URL answers 404 to anyone without a signed capability.
    await expect(
      page.getByRole("button", { name: staff("courses.edit.hideFromCatalog") }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: staff("courses.edit.previewHidden") })).toHaveCount(
      0,
    );

    // A diver arrives with no session at all.
    await page.context().clearCookies();
    await page.goto("/s/blue-mantis/courses/rescue-diver");
    await expect(page.getByRole("heading", { name: "Rescue Diver", level: 1 })).toBeVisible();
    // Admission is stated once, labelled apart from the shop's prerequisite prose.
    const admission = page.getByRole("region", { name: staff("courses.edit.enrollLegend") });
    await expect(admission.getByText("Advanced Open Water or higher")).toBeVisible();
    await expect(
      admission.getByRole("heading", { name: diverCopy("course.fromTheShop") }),
    ).toBeVisible();
    await expect(page.getByLabel(staff("courses.edit.glanceLegend"))).not.toContainText(
      "Advanced Open Water or higher",
    );
    await expect(page.getByRole("heading", { name: "Day 4" })).toBeVisible();
    // Both typed lines survived the textarea round trip as separate items.
    await expect(page.getByText("Scenario retest")).toBeVisible();
    await expect(page.getByText("Debrief and paperwork")).toBeVisible();
    await expect(page.getByText("Do I need my own gear?")).toBeVisible();

    // The editor and the staff roster stay closed to a visitor; the diver's catalog is public and has no
    // edit affordance.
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

    // The gallery takes photos in small batches, sized to the Server Actions body limit; more is rejected.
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
    // Session creation, crewing, a catalog page and a booking.
    test.setTimeout(30_000);
    // Its own session, so the test never consumes a seeded seat.
    const sessionTitle = `Open Water Diver — session ${e2eNow().getTime()}`;
    await createTrip(page, {
      course: "Open Water Diver",
      title: sessionTitle,
      // Clear of the seeded Deep Diver session, which spans into day 21 for crew overlap rules.
      date: daysFromNow(24),
      departsAt: "08:00",
      returnsAt: "17:00",
    });

    // A course session refuses bookings until an instructor is on its crew. Anchored: an unpriced trip's
    // card also carries a "Set a price for {title}" link.
    await (await findTripOnBoard(page, "blue-mantis", new RegExp(`^${sessionTitle}$`))).click();
    await openTripAbout(page);
    await expect(page.getByText(courseNeedsInstructorCopy)).toBeVisible();
    // Per-person assign, the same mutation Today uses. The picker is controlled: a pick before hydration
    // no-ops.
    await openTripAbout(page);
    await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" });
    await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
    await expect(page.getByText(courseNeedsInstructorCopy)).toBeHidden();

    await page.context().clearCookies();
    await page.goto("/s/blue-mantis/courses/open-water-diver");
    await expect(
      page.getByRole("heading", { name: diverCopy("course.datesHeading") }),
    ).toBeVisible();
    // Sessions list soonest first, so the one just scheduled is the last.
    await page
      .getByRole("link", { name: diverCopy("course.enrollOnThisDate") })
      .last()
      .click();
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

  // A solo instructor seats at most 8 entry-level students (H-20260724-certification-levels-agency-rules),
  // whatever the trip's capacity; capacity is set above 8 so the ratio is what blocks the 9th.
  test("a solo-instructor course session refuses a booking past the 8-seat ratio", async ({
    page,
  }) => {
    // Two booking rounds, the session setup and a refused third attempt, each about 3s.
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

    // Anchored: an unpriced trip's card also carries a "Set a price for {title}" link.
    await (await findTripOnBoard(page, "blue-mantis", new RegExp(`^${sessionTitle}$`))).click();
    // The picker is controlled: a pick before hydration no-ops.
    await openTripAbout(page);
    await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" }); // the seeded instructor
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
            .getByLabel(diverCopy("party.useMainContactEmail"))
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

    // Two party bookings fill the ratio's 8 seats; the trip's capacity of 12 still has four.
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
    // `{depth18}` in the shop's prose resolves at render in the shop's unit (ADR 20260814-course-depth-markers).
    await page.goto("/shop/blue-mantis/courses/wreck-diver/edit");
    // Wait for hydration before typing: React re-applies `defaultValue` while it hydrates, so an earlier
    // `fill` is thrown away and the save succeeds on text nobody typed.
    await expect(editorHydrated(page)).toBeVisible();
    await page.getByLabel("Subhead").fill("Plan every dive to {depth18}");
    await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

    // Resolved in the shop's unit, never the raw marker.
    await page.goto("/s/blue-mantis/courses/wreck-diver");
    const subhead = page.getByText(/Plan every dive to/);
    await expect(subhead).toBeVisible();
    await expect(subhead).toContainText(/Plan every dive to (18 meters|60 feet)/);
    await expect(page.getByText("{depth")).toHaveCount(0);

    // A half-edited marker is refused at save with its box focused, so no braces reach a diver.
    await page.goto("/shop/blue-mantis/courses/wreck-diver/edit");
    // Hydrated first, or the broken marker is discarded and the valid text saved instead.
    await expect(editorHydrated(page)).toBeVisible();
    await page.getByLabel("Subhead").fill("Plan every dive to {depth 18}");
    await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    // Filtered, not bare: Next's own route announcer is a `role="alert"` too.
    await expect(page.getByRole("alert").filter({ hasText: "depth markers" })).toContainText(
      "is broken, so nothing saved",
    );

    // The saved sentence is still what a diver reads.
    await page.goto("/s/blue-mantis/courses/wreck-diver");
    await expect(page.getByText(/Plan every dive to/)).toContainText(/(18 meters|60 feet)/);
  });

  /** **On a phone the everyday sections stand open**; the rest are closed rows, and an edit in one still saves. */
  test("on a phone, the everyday sections stand open and a closed row's edit still saves", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await expect(editorHydrated(page)).toBeAttached();
    await expect(page.getByRole("navigation", { name: "Sections", exact: true })).toHaveCount(0);

    await page.getByLabel(staff("courses.edit.instructionFeeLabel")).fill("151.00");
    await page.locator("#fee-covers > summary").click();
    await expect(page.locator("#fee-covers")).toHaveAttribute("open", "");
    await page.getByRole("button", { name: staff("courses.edit.save"), exact: true }).click();
    await expect(page.getByRole("status")).toContainText(staff("courses.edit.noticeSaved"));

    await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
    await expect(page.getByLabel(staff("courses.edit.instructionFeeLabel"))).toHaveValue(/151/);
  });

  /**
   * **The save bar names the section holding the edit** (ADR 20260827-the-shops-shelves), not "Unsaved
   * changes" about the whole form.
   */
  test("the save bar names the section holding the edit", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto("/shop/blue-mantis/courses/open-water-diver/edit");
    await expect(page.getByRole("navigation", { name: "Sections", exact: true })).toHaveCount(0);

    // A clean form says nothing at all — the note is a consequence, not a label.
    await expect(page.getByText(/^Unsaved changes/)).toHaveCount(0);

    // Wait for hydration before typing: the dirty flag is the guard's `onInputCapture`, so an earlier
    // keystroke fills the box and the bar never says so.
    await expect(editorHydrated(page)).toBeVisible();

    await page.getByLabel("Subhead").fill("Three days from pool to reef");
    await expect(page.getByText("Unsaved changes in The pitch")).toBeVisible();

    // A second section, and the note counts instead of listing.
    await page.getByLabel("Duration").fill("Three days");
    await expect(page.getByText("Unsaved changes in 2 sections")).toBeVisible();
  });
});
