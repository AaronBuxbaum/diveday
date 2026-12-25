/** Visual captures: courses, reports, the waiver surface, reviews, date requests, the inbox and discount codes. */

import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { monthLabel } from "../src/lib/time/calendar";
import { expect, signedInAsOwner, test } from "./fixtures";
import { e2eNow } from "./helpers";
import { PAYMENT_HISTORY_CSV } from "./payment-history-fixture";
import { guestAction, openBookingActions, openRosterDetails, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";
import { seededTripId } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import {
  capture,
  capturePrint,
  captureStickyFoot,
  diverCopy,
  installVisualBuildGuard,
  SPANISH,
  staffCopy,
} from "./visual-harness";
import { REEF_TRIP } from "./visual-scenes";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("staff", () => {
      signedInAsOwner();

      // The courses catalog as one ledger (ADR 20260827-the-shops-shelves): agency group headings, progression
      // order, the row's tap opening its editor with Schedule as its one quiet act.
      test(`the staff course catalog renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/courses");
        await page.getByRole("heading", { level: 1, name: "Courses" }).waitFor();
        await page.getByRole("heading", { level: 2, name: "PADI" }).waitFor();
        await capture(page, "courses-list", scheme);
      });

      test(`course follow-up disclosures share the compact row grammar (${scheme})`, async ({
        page,
        request,
      }) => {
        // The recap fixture issues a shop AOW card, so the ladder's follow-up is populated.
        await seedFacts(request, ["certifiedRecap"]);
        await page.goto("/shop/blue-mantis/courses/follow-up");
        // The demo seeds shop-certified cards of its own (H-20261022-demo-seeds-six-hidden), so "See who" repeats.
        const people = page.getByText(staff("courses.ladder.seeWho"), { exact: true }).first();
        await people.waitFor();
        await expect(page.locator("#cards-to-process-earlier")).toHaveCount(0);
        await capture(page, "course-follow-ups-closed", scheme);
        await people.click();
        await capture(page, "course-follow-ups-open", scheme);
      });

      // A later page: the group heading re-renders on the page its rows landed on.
      test(`a later page of the staff course catalog renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/courses?page=2");
        await page.getByRole("heading", { level: 1, name: "Courses" }).waitFor();
        await page.getByRole("heading", { level: 2 }).first().waitFor();
        await capture(page, "courses-list-page-two", scheme);
      });

      // A course's edit page (ADR 20260827-the-shops-shelves): unboxed sections, the depth marker hint beside
      // its prose, the single Save, and "Hide from the catalog" below it as the one rare act.
      test(`the course editor renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/courses/open-water-diver/edit");
        // The sections are client components; the hydration flag says they mounted.
        await page.locator('[data-hydrated="true"]:has([name="summary"])').waitFor();
        await page.getByLabel("Day 1 — what happens").waitFor();
        await capture(page, "course-edit", scheme);
      });

      // The seeded Discover Scuba includes the scuba unit, so "gear included" is ticked with its kinds open.
      test(`the course editor's included gear renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/courses/discover-scuba-diving/edit");
        await page.locator('[data-hydrated="true"]:has([name="summary"])').waitFor();
        await page.getByTestId("course-included-kinds").waitFor();
        await capture(page, "course-edit-included-gear", scheme);
      });

      /**
       * The save bar, which `capture()` cannot photograph: a full-page shot at scroll 0 does not paint a
       * stuck sticky element (`captureStickyFoot`).
       */
      test(`the course editor's save bar renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/courses/open-water-diver/edit");
        // The folded sections' preview lines fill after hydration; `captureStickyFoot` waits for them.
        await page.locator('[data-hydrated="true"]:has([name="summary"])').waitFor();
        await page.getByLabel("Day 1 — what happens").waitFor();
        await captureStickyFoot(page, "course-edit-save-bar", scheme);
      });

      // Owner reporting over the seeded back-fill (ADR 20260827-the-shops-shelves).
      test(`Safety month and year keep their view and print controls (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/safety");
        await page.getByRole("link", { name: "Print", exact: true }).waitFor();
        await capture(page, "safety-month", scheme);
        await page.getByRole("link", { name: staff("reports.year.thisYear"), exact: true }).click();
        await expect(page).toHaveURL(/\/safety\?year=\d{4}/);
        await page
          .getByRole("link", { name: staff("reports.year.thisMonth"), exact: true })
          .waitFor();
        await capture(page, "safety-year", scheme);
      });

      // The Drills tab: four tiles with the days since each drill, the drills behind one row.
      test(`Safety drills render four tiles and a closed list (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/safety/drills");
        await page.getByRole("heading", { level: 2, name: "Drills" }).waitFor();
        await capture(page, "safety-drills", scheme);
      });

      test(`bookkeeper settings keep the settings rail (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/bookkeeper");
        await page
          .getByRole("heading", { level: 1, name: staffCopy("reports.bookkeeper.label") })
          .waitFor();
        await capture(page, "settings-bookkeeper", scheme);
      });

      test(`owner reports render true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/reports");
        await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
        await capture(page, "reports", scheme);
      });

      test.describe("the year in Spanish", () => {
        test.use({ locale: SPANISH });

        test(`the year's stats read in Spanish (${scheme})`, async ({ page }) => {
          const copy = staffTranslator(SPANISH);
          await page.goto("/shop/blue-mantis/reports?range=year");
          await page.getByRole("region", { name: copy("stats.figuresLabel") }).waitFor();
          await capture(page, "owner-stats", scheme, { locale: SPANISH });
        });
      });

      test.describe("reports in Spanish", () => {
        test.use({ locale: SPANISH });

        test(`the departure ledger reads in Spanish (${scheme})`, async ({ page }) => {
          const copy = staffTranslator(SPANISH);
          await page.goto("/shop/blue-mantis/reports");
          await page.getByRole("region", { name: copy("reports.tripsThisMonth") }).waitFor();
          await capture(page, "reports", scheme, { locale: SPANISH });
        });
      });

      test(`imported payment history keeps its report review door visible (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/settings/import");
        await expect(page.locator('input[type="file"]:visible')).toHaveAttribute(
          "data-hydrated",
          "true",
        );
        await page.setInputFiles('input[type="file"]', {
          name: "payment-history.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(PAYMENT_HISTORY_CSV, "utf-8"),
        });
        await page.getByRole("button", { name: "Import 1 contact" }).click();
        await page
          .getByText(staffCopy("settings.import.wizard.result.paymentHistoryLine", { count: 2 }))
          .waitFor();
        await page.goto("/shop/blue-mantis/reports?month=2026-03");
        await page
          .getByRole("region", { name: staff("reports.importedHistory.sectionLabel") })
          .waitFor();
        await capture(page, "reports-imported-history", scheme);
      });

      /**
       * A month that has fully sailed: every comparison resolved, the waiver meters at their final ratios.
       * Walked to through the arrow: a hard-coded `?month=` would rot when the frozen clock moves.
       */
      test(`a fully-sailed month's figures render true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/reports");
        await page.getByRole("link", { name: staff("reports.previousMonth") }).click();
        // Wait for what only the destination renders: the URL updates before React commits the new report.
        const frozen = e2eNow();
        const sailedStart = new Date(
          Date.UTC(frozen.getUTCFullYear(), frozen.getUTCMonth() - 1, 1),
        );
        const sailed = {
          year: sailedStart.getUTCFullYear(),
          month: sailedStart.getUTCMonth() + 1,
        };
        await expect(
          page.getByRole("heading", { level: 2, name: monthLabel(sailed), exact: true }),
          "the capture never left the current month",
        ).toBeVisible();
        await page.getByRole("region", { name: staff("reports.tripsThisMonth") }).waitFor();
        await capture(page, "reports-figures", scheme);
      });

      /**
       * **The shop's year**: the fifty-odd week strip never scrolls sideways at 390px or 1280px.
       */
      test(`the shop's year renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/reports?range=year");
        await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
        await page.getByRole("region", { name: staff("reports.year.numbersLabel") }).waitFor();
        await capture(page, "reports-year", scheme);
      });

      /**
       * The signed waivers as a day-grouped ledger, paged (`WAIVER_INTEGRITY_PAGE_SIZE`) so the page is
       * bounded, not the photograph. Waits for the pager: the log renders below the door.
       */
      test(`the waiver surface renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers/waivers");
        await page.getByRole("heading", { level: 1, name: "Signed waivers" }).waitFor();
        await page.getByRole("navigation", { name: staff("shared.pager.label") }).waitFor();
        await capture(page, "staff-waivers", scheme);
      });

      test(`the waiver and form setup renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/waivers");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopNavLinks.waivers") })
          .waitFor();
        await page.getByRole("textbox", { name: staff("waiversStaff.fieldLabel") }).waitFor();
        await capture(page, "settings-waivers", scheme);
      });

      /** **The blank release**, as the counter prints it on Letter. Print is light only. */
      test(`the blank release renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/settings/waivers/print");
        await page.locator("[data-blank-release]").waitFor();
        await capture(page, "staff-waivers-blank", scheme);
        if (scheme === "light") {
          await page.setViewportSize({ width: 816, height: 1056 });
          await capturePrint(page, "staff-waivers-blank-print");
        }
      });

      /**
       * Materiality as a recorded choice, with Publish armed: what a material version costs is on the option.
       * The numbers come off the seeded roster. The arm has no `autoResetMs`: timers run on the real clock,
       * and a timed arm would let the desktop shot catch a settled button (`PublishRelease.tsx`).
       */
      test(`the waiver's materiality choice renders true to the design (${scheme})`, async ({
        page,
      }) => {
        // `#release` is the fragment the door answers to, on a hard load too.
        await page.goto("/shop/blue-mantis/settings/waivers#release");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopNavLinks.waivers") })
          .waitFor();
        await page.getByRole("radio", { name: /A material change/ }).check();
        await page.getByRole("button", { name: staff("reviews.publish"), exact: true }).click();
        await page.getByRole("button", { name: /Publish: \d+ signs? again/ }).waitFor();
        await capture(page, "waiver-materiality-choice", scheme);
      });

      /**
       * A signed record reached by the roster's "View signed record" deep link, which pins and opens it: the
       * only state rendering the evidence block.
       */
      test(`a pinned signed record renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/divers/waivers");
        const rows = page.locator('details[id^="waiver-record-"]');
        await rows.first().waitFor();
        const record = (await rows.first().getAttribute("id"))?.replace("waiver-record-", "");
        await page.goto(`/shop/blue-mantis/divers/waivers?record=${record}`);
        await page.locator('details[id^="waiver-record-"][open]').first().waitFor();
        await capture(page, "staff-waivers-record", scheme);
      });

      // The moderation queue as a worklist (ADR 20260827-people-not-lists). Waits on the worklist group,
      // which renders above the published run. The seed leaves one review waiting, so no clear-the-lot act.
      test(`the review moderation queue renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/shop/blue-mantis/reviews");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page.getByRole("region", { name: /^Needs you/ }).waitFor();
        await page.getByRole("region", { name: /^Published/ }).waitFor();
        await capture(page, "staff-reviews", scheme);
      });

      // Narrowed by a chip: only the reviews that carry a comment.
      test(`the review queue narrowed to reviews with a comment (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/reviews?show=comment");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page
          .locator('a[aria-current="true"]', { hasText: staff("reviews.narrow.comment") })
          .waitFor();
        await page
          .getByRole("region", { name: /^Published/ })
          .or(page.getByText(staff("reviews.narrow.none")))
          .first()
          .waitFor();
        await capture(page, "staff-reviews-narrowed", scheme);
      });

      // The row's "⋯" open, then its Hide: both in one panel under the button, the row keeping its height.
      test(`the review row menu opens beside its button (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/reviews");
        await page.getByRole("region", { name: /^Published/ }).waitFor();
        const waiting = page.getByRole("region", { name: /^Needs you/ });
        await waiting.getByRole("button", { name: /^More for/ }).click();
        await capture(page, "staff-reviews-row-menu", scheme);
        await waiting.getByRole("button", { name: staff("reviews.hide"), exact: true }).click();
        await page.getByLabel(staff("reviews.hideReasonLabel")).waitFor();
        await capture(page, "staff-reviews-row-menu-hide", scheme);
      });

      /**
       * **The panel that only exists when something has gone wrong**: the `recapPulse` fact files one open
       * pulse against the pinned recap booking. Waiting on its heading also proves the page did not shift.
       */
      test(`the reviews page shows what divers asked the shop to fix (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["recapPulse"]);
        await page.goto("/shop/blue-mantis/reviews");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page.getByRole("heading", { name: staff("reviews.pulseTitle") }).waitFor();
        await page.getByRole("region", { name: /^Published/ }).waitFor();
        await capture(page, "staff-reviews-pulse", scheme);
      });

      test(`the public reviews archive renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis/reviews");
        await page.getByRole("heading", { level: 1, name: diver("reviews.allTitle") }).waitFor();
        await capture(page, "public-reviews", scheme);
      });

      /** **The shop's reply under a review**, through the opt-in `reviewReply` state. */
      test(`a review with the shop's reply renders true to the design (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels", "reviewReply"]);
        await page.goto("/s/blue-mantis/reviews");
        await page.locator("[data-review-reply]").first().waitFor();
        await capture(page, "public-reviews-reply", scheme);
      });

      /**
       * The reply editor open on a published review: the field, its limit and
       * the two acts, where the row's own words already are.
       */
      test(`the review reply editor opens under its review (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/reviews");
        const published = page.getByRole("region", { name: /^Published/ });
        await published
          .getByRole("button", { name: staff("reviews.reply.open") })
          .first()
          .click();
        await published.getByLabel("Your reply").waitFor();
        await capture(page, "staff-reviews-reply-editor", scheme);
      });

      /**
       * A shop that has hidden past the line where DiveDay stops publishing its rating (ADR
       * 20260813-review-moderation-has-a-floor). The fixture hides enough to cross it.
       */
      test(`the reviews page says when a rating is being withheld (${scheme})`, async ({
        page,
        request,
      }) => {
        await seedFacts(request, ["troublePanels"]);
        await page.goto("/shop/blue-mantis/reviews");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page.getByText(/DiveDay has stopped publishing it/).waitFor();
        await capture(page, "staff-reviews-rating-withheld", scheme);
      });

      // Date requests grouped by day: two people on one date (one by an alternate, one flexible), so the
      // header counts and a request reached by two days is whole under one (ADR 20260827-people-not-lists).
      // Waits on the day's own act: the groups render below the heading.
      test(`the date requests list renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/requests");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page
          .getByRole("link", { name: staff("requests.openDeparture") })
          .first()
          .waitFor();
        await capture(page, "staff-date-requests", scheme);
        await page
          .getByRole("button", { name: /^Actions for/ })
          .first()
          .click();
        await page
          .getByRole("button", { name: staff("requests.markDone") })
          .first()
          .waitFor();
        await capture(page, "staff-date-requests-row-menu", scheme);
        await page.keyboard.press("Escape");
        // The reply form under a lead, open.
        await page
          .locator("summary")
          .filter({ hasText: staff("requests.replyForm.open") })
          .first()
          .click();
        await page
          .getByRole("button", { name: staff("requests.replyForm.send") })
          .first()
          .waitFor();
        await capture(page, "staff-date-requests-reply", scheme);
      });

      // A closed request sits in the Done list with Reopen; marked here, since a seeded one would move the
      // open list's baseline.
      test(`a request marked done sits under the open list (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/requests");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page
          .getByRole("button", { name: /^Actions for/ })
          .first()
          .click();
        await page
          .getByRole("button", { name: staff("requests.markDone") })
          .first()
          .click();
        await page.getByRole("region", { name: /^Done:/i }).waitFor();
        await capture(page, "staff-date-requests-done", scheme);
      });

      // "Move to another departure", open on any booked seat on the reef morning.
      test(`a seat's move to another departure, open (${scheme})`, async ({ page }) => {
        const tripId = await seededTripId(page, "blue-mantis", REEF_TRIP);
        await page.goto(`/shop/blue-mantis/trips/${tripId}`);
        // Tom is already checked in by seed-desk-handoff; Priya's seat can move.
        const row = await rosterRow(page, "Priya Sharma");
        await openRosterDetails(row);
        await openBookingActions(row);
        await guestAction(row, "Move to another trip");
        await row.getByLabel("Departure").waitFor();
        await row.getByRole("button", { name: "Move", exact: true }).scrollIntoViewIfNeeded();
        await expect(row.getByLabel("Departure")).toHaveValue("");
        await expect(row.getByRole("button", { name: "Move", exact: true })).toBeDisabled();
        await capture(page, "trip-roster-move-seat", scheme);
        const choice = row
          .getByLabel("Departure")
          .locator("option:not([disabled])")
          .filter({ hasNotText: "Choose a departure" })
          .first();
        const destination = await choice.getAttribute("value");
        if (!destination) throw new Error("move capture needs a usable destination");
        await row.getByLabel("Departure").selectOption(destination);
        await expect(row.getByRole("button", { name: "Move", exact: true })).toBeEnabled();
        await capture(page, "trip-roster-move-seat-chosen", scheme);
      });

      // The inbox as a worklist (ADR 20260907-two-way-inbox): unanswered and answered groups, and a
      // stranger's row showing its address. Waits on the second group too: a half-built list otherwise.
      test(`the shop inbox renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/inbox");
        await page
          .getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") })
          .waitFor();
        await page.getByRole("heading", { name: "Done" }).waitFor();
        await capture(page, "staff-inbox", scheme);
      });

      // The stranger's menu carries Reply, Mark done and Delete.
      test(`the inbox row menu opens beside its button (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/inbox");
        await page.getByRole("heading", { name: "Done" }).waitFor();
        await page
          .getByRole("button", { name: "More for the message from Unknown sender" })
          .click();
        await page.locator("[data-row-menu]:visible").waitFor();
        await capture(page, "staff-inbox-row-menu", scheme);
      });

      // One diver's conversation on their record, both directions with the composer; it opens itself because
      // the diver is waiting.
      test(`a diver's conversation renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/inbox");
        await page
          .getByRole("listitem")
          .filter({ hasText: "Priya Sharma" })
          .first()
          .getByRole("link", { name: "Priya Sharma" })
          .click();
        await page.getByRole("heading", { level: 1, name: "Priya Sharma" }).waitFor();
        await page
          .getByRole("region", { name: staff("inbox.thread.heading") })
          .getByText(/today.s reef boat/)
          .waitFor();
        await capture(page, "staff-diver-conversation", scheme);
      });

      // Discount codes shelved live / scheduled / ended, trip deals beneath (ADR 20260729-shop-promo-codes).
      // The seed holds a live and an expired code.
      test(`the discount codes page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/shop/blue-mantis/promos");
        await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
        // Wait for a shelf: the header paints with the static shell.
        await page.getByRole("heading", { level: 2, name: staff("promos.group.live") }).waitFor();
        await capture(page, "staff-promos", scheme);
      });
    });
  });
}

test.describe("light mode — course date requests without a shop email", () => {
  test.use({ colorScheme: "light", privateShopSlug: "course-date-requests-no-email" });

  test("a course with no sessions keeps its request form (light)", async ({
    page,
    privateShop,
  }) => {
    await page.goto(`/shop/${privateShop.slug}/settings#contact`);
    await page.getByLabel(staffCopy("settings.main.contact.emailLabel")).fill("");
    await page.getByLabel(staffCopy("settings.main.contact.phoneLabel")).fill("");
    await page.getByRole("button", { name: staffCopy("settings.main.contact.submit") }).click();
    await expect(
      page.getByText(staffCopy("settings.main.notice.contactSaved"), { exact: true }),
    ).toBeVisible();

    // PADI Rescue has a seeded session; this catalog-only course proves the empty state.
    await page.goto(`/s/${privateShop.slug}/courses/sdi-rescue-diver`);
    await expect(page.getByText(diverCopy("course.noDatesLead"), { exact: false })).toBeVisible();
    const inquiry = page.locator("#get-in-touch");
    await expect(inquiry.locator("> summary")).toHaveText(diverCopy("course.askAnotherDate"));
    await inquiry.locator("> summary").click();
    await expect(inquiry.getByLabel(diverCopy("inquiry.yourEmail"))).toBeVisible();
    await expect(inquiry.getByText(diverCopy("inquiry.contactHint"))).toBeVisible();
    await capture(page, "course-request-no-email", "light");
  });
});
