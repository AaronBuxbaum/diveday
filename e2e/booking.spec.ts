import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  acceptAgeAttestation,
  choosePartySize,
  daysFromNow,
  e2eNow,
  openFirstBookableScheduleTrip,
  openNamedScheduleTrip,
  signInAsOwner,
  signOut,
  threadStatus,
} from "./helpers";
import { guestAction, openBookingActions, openRosterDetails, rosterRow } from "./roster-helpers";
import {
  createTrip,
  findTripOnBoard,
  openTripAbout,
  openTripAboutRow,
  openTripActivity,
  openTripFromBoard,
  openTripMore,
} from "./trip-page-helpers";

// Sentences come from the bundles by key, so a rewording does not break the walk.
const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

test("thread status ignores hidden streamed and preserved copies", async ({ page }) => {
  // Main CI's failing trace contained the second hook in a hidden S:7
  // streaming container. Keep both streaming and Activity copies present.
  await page.setContent(`
    <main><div data-testid="thread-status">Current thread</div></main>
    <div hidden id="S:7"><div data-testid="thread-status">Streamed thread</div></div>
    <div style="display: none"><div data-testid="thread-status">Previous thread</div></div>
  `);
  await expect(threadStatus(page)).toHaveCount(1);
  await expect(threadStatus(page)).toHaveText("Current thread");
  // Do not hide a real duplicate by selecting .first().
  await page.locator("main").evaluate((main) => {
    const status = main.firstElementChild;
    if (!status) throw new Error("Missing visible status fixture");
    main.append(status.cloneNode(true));
  });
  await expect(threadStatus(page)).toHaveCount(2);
});

test.describe("staff", () => {
  signedInAsOwner();

  // story: BOOK-01, OWN-05
  test("full loop: staff schedules, visitor books, staff sees the roster", async ({ page }) => {
    // Chains several sequential navigations and status-toast waits — same
    // aggregate-cost reasoning as the visual specs' test.setTimeout and the
    // sibling fix on this file's identity-confirmation test: legitimate
    // per-step cost under 2-worker CI load can sum past the default 15s
    // test budget even when no individual step is stuck.
    test.setTimeout(30_000);
    const title = `Eagle Ray Run ${e2eNow().getTime()}`;

    // Staff puts a trip on the board.
    await createTrip(page, {
      title,
      date: daysFromNow(5),
      departsAt: "08:00",
      returnsAt: "11:30",
      capacity: 6,
      price: 120,
    });
    await signOut(page);

    // A visitor books it from the public schedule — no account.
    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    // Scoped to the trip list itself, the page's one stable anchor for
    // departures — day rules and other lists on the page never carry a
    // trip's title.
    await page
      .getByRole("list", { name: diver("schedule.tripListLabel") })
      .locator("li")
      .filter({ hasText: title })
      .getByRole("link")
      .click();
    // Wait for the navigation itself, not just for the title to be on screen —
    // the schedule page carries the same heading text this click came from, so
    // an assertion below could otherwise pass its *visibility* check against
    // the page we just left. The badge assertion is the one that
    // notices, as a strict-mode violation on two identical spans, and only when
    // the machine is slow enough for the assertion to win the race. Same hazard
    // the list locator above is scoped against, one step later in the flow.
    await page.waitForURL(/\/s\/blue-mantis\/trips\//);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("6 seats", { exact: true })).toBeVisible();
    // One spelling, twice (visual review 2026-10-24, B20): the hero's price
    // and the card's pay line, both `formatMoneyScanned`. A lone diver with
    // nothing added has no fare line, which would only repeat the pay line.
    await expect(page.getByText("$120", { exact: true })).toHaveCount(2);
    await expect(
      page.getByLabel(diver("booking.heading")).getByText("$120", { exact: true }),
    ).toHaveCount(1);
    await expect(page.getByText("$120.00", { exact: true })).toHaveCount(0);
    await choosePartySize(page, 2);
    await page.getByLabel("Name", { exact: true }).fill("Nora Quinn");
    await page.getByLabel("Email", { exact: true }).fill(`nora-${e2eNow().getTime()}@example.com`);
    await page.getByLabel("Diver 2 name").fill("Sam Quinn");
    await page.getByLabel(diver("party.useMainContactEmail")).uncheck();
    await page.getByLabel("Diver 2 email").fill(`sam-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: "Book 2 seats" }).click();
    // Booking lands on the diver's own readiness page, not a branch of the
    // trip page — one page after booking, and the one the confirmation email
    // links to (ADR 20260820-one-page-after-booking).
    await expect(page).toHaveURL(/\/ready\//);
    await expect(page.getByRole("heading", { name: /You’ve got a seat, Nora/ })).toBeVisible();
    // The booked card is the page's opening (UX review 2026-10-10, items 7 and
    // 34): its `<h1>`, in the Logbook register, with the next step leading the
    // thread under it and the log entry the day turns into at its foot.
    await expect(
      page.getByRole("heading", { level: 1, name: "You’ve got a seat, Nora" }),
    ).toBeVisible();
    await expect(threadStatus(page)).toContainText(diver("thread.next.signWaiver"));
    await expect(page.getByText(diver("ready.logEntryWaiting"))).toBeVisible();

    // No email provider is configured in the e2e fleet, so nothing left the
    // building — and the page must not claim two emails are coming when they
    // aren't.
    await expect(page.getByText(/Two emails are on their way/)).toHaveCount(0);

    // WP-3: the celebration takes the top — it sits above the pre-trip content
    // (pack list, briefings), not buried at the bottom of a long page. Asserted
    // before the waiver hop below, because `?booked=1` is a one-shot flash
    // param: coming back to this URL afterwards is the ordinary checklist, with
    // no earned moment to measure.
    const confirmationBox = await page
      .getByRole("heading", { name: /You’ve got a seat, Nora/ })
      .boundingBox();
    const packBox = await page
      .getByRole("heading", { name: diver("trip.packTitle") })
      .boundingBox();
    expect(confirmationBox?.y ?? 0).toBeLessThan(packBox?.y ?? Number.POSITIVE_INFINITY);

    // The waiver is the real next step, and the checklist signs it in place:
    // on the diver's own link, never a second one (issue #2743).
    await page.getByRole("button", { name: diver("waiver.independentTitle") }).click();
    await expect(page).toHaveURL(/\/ready\/[^/]+\/waiver$/);
    await expect(page.getByRole("button", { name: diver("waiver.signButton") })).toBeVisible();
    await page.getByRole("link", { name: diver("waiver.backToPrep") }).click();
    await expect(threadStatus(page)).toBeVisible();

    // Both named spots are held atomically.
    await page.goto("/s/blue-mantis");
    const card = page.locator("li").filter({ hasText: title });
    await expect(
      card.getByText("4 seats", { exact: true }).filter({ visible: true }),
    ).toBeVisible();

    // Staff sees the diver on the roster. Today is a work queue, so open the trip
    // from the schedule (staff cards link straight to the management view). This
    // leg re-walks the real sign-in form on purpose: the loop is the point.
    await signInAsOwner(page);
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, title);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    // The roster lives on the trip page.
    await expect(page.getByText("Nora Quinn").first()).toBeVisible();
    await expect(page.getByText("Sam Quinn").first()).toBeVisible();
    // Removing a booking confirms first — it can fire an automatic refund that
    // undo can't claw back, so a misclick shouldn't be one tap from done.
    // Two-tap InlineConfirm, not a native dialog: the first tap only arms it.
    const noraRow = (await rosterRow(page, "Nora Quinn")).filter({ visible: true });
    await openRosterDetails(noraRow);
    await openBookingActions(noraRow);
    await guestAction(noraRow, "Cancel booking");
    await expect(noraRow).toContainText("Remove Nora Quinn from this trip?");
    await noraRow.getByRole("button", { name: diver("words.dismiss.neverMind") }).click();
    await expect(page.getByText("Nora Quinn").first()).toBeVisible();

    await openRosterDetails(noraRow);
    await openBookingActions(noraRow);
    await guestAction(noraRow, "Cancel booking");
    await noraRow
      .getByRole("button", { name: staff("trips.roster.removeBookingConfirmButton") })
      .click();
    await expect(page.getByRole("status")).toContainText(
      staff("divers.file.sentKind.booking_cancelled"),
    );
    // Scoped to the roster: removals now also write the trip activity trail
    // ("… removed Nora Quinn from the trip"), so the name legitimately stays
    // on the page — what must be gone is her seat.
    await expect(page.locator("#roster").getByText("Nora Quinn")).toHaveCount(0);
    await expect(page.locator("#roster").getByText("Sam Quinn").first()).toBeVisible();
    await openTripActivity(page);
    await expect(page.getByText(/removed Nora Quinn from the trip/)).toBeVisible();
  });

  // story: OWN-05
  test("a crew conditions hold pauses public booking and explains the final-call state", async ({
    page,
  }) => {
    // The same aggregate-cost budget the three sibling tests in this file
    // already carry, and for the same reason: create a trip, cross to the
    // board, open the trip, open a disclosure, publish, sign out, land on the
    // public page. Seven sequential navigations, no stuck step — this was the
    // one test of that shape here that never got the raise, so it sat just
    // inside the default 15s alone and just outside it under worker load.
    test.setTimeout(30_000);
    const title = `Weather Watch ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "08:00",
      returnsAt: "11:00",
      capacity: 6,
    });
    // By the door's exact name: the row's door carries no text of its own,
    // so a `hasText` filter on the board's trip links matches nothing.
    const manageLink = await findTripOnBoard(page, "blue-mantis", title);
    const manageHref = await manageLink.getAttribute("href");
    expect(manageHref).toMatch(/^\/shop\/blue-mantis\/trips\/[0-9a-f-]+$/i);
    const tripId = manageHref?.split("/").at(-1);
    await manageLink.click();

    // The conditions form waits behind the section's disclosure (summary-first
    // Overview); no prediction is published yet, so the toggle reads "Publish".
    await openTripAbout(page);
    await openTripAboutRow(page, "Conditions");
    await page.getByRole("checkbox", { name: staff("trips.conditions.holdLabel") }).check();
    await page
      .getByLabel(staff("trips.conditions.overviewLabel"))
      .fill("The captain is watching a passing squall.");
    await page.getByRole("button", { name: staff("trips.conditions.publish") }).click();
    // Two live regions now: the toast, and the divers' notice with its Undo.
    await expect(
      page.getByRole("status").filter({ hasText: staff("trips.notices.conditions") }),
    ).toBeVisible();
    await signOut(page);

    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(
      page.getByRole("heading", { name: diver("trip.conditionsHoldHeading") }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: /Nothing to book here yet/ })).toBeVisible();
    await expect(page.getByLabel("People", { exact: true })).toHaveCount(0);
  });

  // story: OWN-05
  test("staff edits a trip and canceling removes it from the public schedule", async ({ page }) => {
    // Same aggregate sequential-navigation cost as this file's other heavy
    // tests — see the comment on "full loop" above.
    test.setTimeout(30_000);
    const title = `Drift Dive ${e2eNow().getTime()}`;
    const renamed = `${title} (PM)`;

    // Six days out, which from the frozen clock's Tuesday is the following
    // Monday — so this departure is never on the week the board opens to, and
    // every reading of it below has to name its week.
    const date = daysFromNow(6);
    const tripWeek = `/shop/blue-mantis/schedule/board?week=${date}`;

    await createTrip(page, {
      title,
      date,
      departsAt: "13:00",
      returnsAt: "16:00",
    });

    // Edit the title from the manage page (opened from the schedule). Staff are
    // routed to the editable trip view, never the public booking form.
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, title);
    await expect(page.getByRole("button", { name: "Book my seat" })).toHaveCount(0);
    // The details form waits behind its Edit disclosure (summary-first Overview).
    await openTripAbout(page);
    await openTripAboutRow(page, "Name and description");
    await page.getByLabel("Title").fill(renamed);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status")).toContainText(staff("trips.notices.saved"));
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
    const manageUrl = page.url();

    // Cancel: gone from public schedule; reinstate: back.
    // Standing a departure down is a rare act, so it lives in the About
    // panel's "More for this departure" list now (slice B).
    await openTripMore(page);
    await page.getByRole("button", { name: staff("trips.about.cancel"), exact: true }).click();
    // Standing a departure down states its cost and takes a second tap
    // (`InlineConfirm`) — no dialog, and the door is the sentence.
    await page.getByRole("button", { name: staff("trips.detail.cancelConfirm") }).click();
    // The cancellation badge is in the shared masthead and keeps the state
    // visible after the redirect; match the word rather than the lifecycle
    // notice, which is also present on this page.
    await expect(page.getByText("Canceled").filter({ visible: true }).first()).toBeVisible();
    // **On the departure's own week**, because the board is one week now
    // (#1923) and `?week=` takes any date inside the one it means
    // (src/lib/crew-and-boats/week-board.ts). A `toHaveCount(0)` on the week the board opens
    // to would pass whatever the cancel did, which is the weaker assertion
    // this used to be.
    await page.goto(tripWeek);
    await expect(
      page.locator("[data-week-board]").getByRole("link", { name: renamed, exact: true }),
    ).toHaveCount(0);

    await page.goto(manageUrl);
    await page.getByRole("button", { name: staff("trips.detail.reinstate") }).click();
    await expect(page.getByRole("status")).toContainText(staff("trips.notices.reinstated"));
    await page.goto(tripWeek);
    await expect(
      page.locator("[data-week-board]").getByRole("link", { name: renamed, exact: true }),
    ).toBeVisible();
  });
});

// story: BOOK-02
test("a full boat lets a diver join the wait list without taking a seat", async ({ page }) => {
  // Same aggregate sequential-navigation cost as this file's other heavy
  // tests — see the comment on "full loop" above.
  test.setTimeout(30_000);
  await page.goto("/s/blue-mantis");
  // Seeded wreck trip ships full (10 of 10).
  await page
    .locator("li")
    .filter({ hasText: "Wreck Trip — Spiegel Grove" })
    .getByRole("link", { name: "Wreck Trip — Spiegel Grove" })
    .click();
  await expect(page.getByRole("heading", { name: diver("booking.fullHeading") })).toBeVisible();
  await expect(page.getByRole("heading", { name: diver("booking.waitlistHeading") })).toBeVisible();
  // The panel is the fact, the alternatives and a name-and-email wait list
  // (visual review 2026-10-24, B57): the last-minute list keeps its own door
  // on the schedule, not here.
  await expect(page.getByRole("link", { name: "Join the last-minute list" })).toHaveCount(0);

  // The waitlist form is controlled, so wait for hydration before typing.
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByRole("textbox", { name: "Name" }).fill("Nora Quinn");
  await page
    .getByRole("textbox", { name: "Email" })
    .fill(`waitlist-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: diver("booking.waitlistHeading") }).click();
  await expect(page.getByRole("heading", { name: /You’re on the wait list, Nora/ })).toBeVisible();
  // A wait list is a set of leads the shop works, not a queue a diver holds a
  // place in (ADR 20260813-wait-list-is-a-lead-list). The confirmation may not
  // promise a standing the product does not implement.
  await expect(page.getByText(/The shop has your details and will get in touch/)).toBeVisible();
  await expect(page.getByText(/place in line/)).toHaveCount(0);

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Wreck Trip — Spiegel Grove");
  // Who is waiting is the guests ledger's "Who wants in" panel
  // (ADR 20261017-one-interest-with-a-scope).
  await expect(page.locator("#who-wants-in")).toBeVisible();
  await expect(page.getByText("Nora Quinn").last()).toBeVisible();
  // Staff read when each diver asked, not a rank: the list is unnumbered.
  await expect(page.getByText(/Waiting since /).last()).toBeVisible();
});

/**
 * **A family books on one form.** A parent books themselves and two children
 * under one email: the other divers' email boxes stay closed (each shares the
 * contact's address) and the booking goes through for three seats.
 */
// story: GUARD-06
test("a parent books themselves and two children with one email", async ({ page }) => {
  test.setTimeout(30_000);
  await page.goto("/s/blue-mantis");
  await openFirstBookableScheduleTrip(page);
  await choosePartySize(page, 3);
  await page.getByLabel("Name", { exact: true }).fill("Priya Rao");
  await page.getByLabel("Email", { exact: true }).fill(`priya-${e2eNow().getTime()}@example.com`);
  await page.getByLabel("Diver 2 name").fill("Asha Rao");
  await page.getByLabel("Diver 3 name").fill("Dev Rao");

  // No address is asked for, or invented, for either child.
  await expect(page.getByLabel("Diver 2 email")).toHaveCount(0);
  await expect(page.getByLabel("Diver 3 email")).toHaveCount(0);
  for (const box of await page.getByLabel(diver("party.useMainContactEmail")).all()) {
    await expect(box).toBeChecked();
  }

  await acceptAgeAttestation(page);
  await page.getByRole("button", { name: "Book 3 seats" }).click();
  await expect(page).toHaveURL(/\/ready\//);
  await expect(page.getByRole("heading", { name: /You’ve got a seat, Priya/ })).toBeVisible();
});

// Issue #4386: the booked card is a ticket. Its bubble mark rises on the first
// open and sits still after, and Save hands the diver a picture with no link.
test("the booked ticket rises once and saves as a picture", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await openNamedScheduleTrip(page, "Two-Tank Reef — Christ of the Abyss");
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Tess Ticket");
  await page.getByLabel("Email", { exact: true }).fill(`tess-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await expect(page).toHaveURL(/\/ready\//);
  await expect(
    page.getByRole("heading", { level: 1, name: /You’ve got a seat, Tess/ }),
  ).toBeVisible();

  const mark = page.locator("[data-ticket-mark]");
  await expect(mark).toHaveAttribute("data-ticket-mark", "rise");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: diver("recap.saveImage.save") }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${diver("booking.ticketFileName")}.png`);

  // `?booked=1` is flashed out of the URL, so a reload is the ordinary
  // thread. Opening the ticket again on purpose (back, or a saved tab) finds
  // the bubbles already risen.
  await page.goto(`${new URL(page.url()).pathname}?booked=1`);
  await expect(mark).toHaveAttribute("data-ticket-mark", "still");
});
