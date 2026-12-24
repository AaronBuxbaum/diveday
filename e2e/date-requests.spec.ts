import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { expect, test } from "./fixtures";
import { signInAsOwner } from "./helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const FLEXIBLE_TIMING = "Some week in October, flights not booked";

const interestRequiredCopy = diverTranslator("en-US")("inquiry.errors.interestRequired");

/**
 * **The three rarely-answered asks sit behind "More details"** (2026-09-17):
 * an alternative date, their diving experience, and anything else. Closed at
 * rest and still part of the form — a `<details>` hides its content without
 * taking it out of the submission — so a spec that fills one opens it first.
 *
 * `page.locator("summary")` rather than a role query: Playwright gives
 * `<summary>` no implicit role, and the schedule page carries several of them.
 */
const openMoreDetails = (page: Page) =>
  page
    .locator("summary")
    .filter({ hasText: diver("inquiry.moreDetails") })
    .click();

/** The request row's own disclosure, never the "More details" one inside it. */
const requestRow = (page: Page) => page.locator("details#request-a-date > summary");

/**
 * Asking for a day that is not on the board, end to end: a diver sends the
 * request from the shop's own schedule page, and staff read it on
 * /shop/<shop>/requests grouped under the date they named.
 *
 * The dates are the point of the flow. A request that names one lands in that
 * day's group; the second diver here names the same day as their *alternate*,
 * which keeps both requests in the group's count — but the record is printed
 * whole only under the day the diver named first, and the other group holds a
 * one-line reference linking up to it.
 *
 * The day group owns the count and the act (ADR 20260827-people-not-lists,
 * decision 5), so "how many groups could make the 6th?" is read off that
 * group's own heading rather than off a line repeated inside it.
 */

/** Two dates well clear of the frozen clock, so the grouping is only ours. */
const PREFERRED = "2027-03-06";
const ALTERNATE = "2027-03-13";

test("a diver asks for a date from the schedule page and staff read it grouped by day", async ({
  page,
}) => {
  // A public submit, a staff sign-in, and a second public submit in one flow —
  // the suite's default timeout is sized for a single flow, not three.
  test.setTimeout(45_000);

  await page.goto("/s/blue-mantis");
  const dateRequest = page.locator("#request-a-date");
  await expect(
    dateRequest.getByRole("heading", { name: diver("inquiry.requestDateHeading") }),
  ).toBeVisible();
  await requestRow(page).click();
  await openMoreDetails(page);

  // The request is about *something*: with no course in the URL, the form asks,
  // and refuses to send until it is answered.
  await page.getByLabel(diver("inquiry.yourEmail")).fill("wreck.fan.e2e@example.com");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("certified");
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(interestRequiredCopy)).toBeVisible();

  await page.getByLabel(diver("inquiry.whatToDive")).fill("Two dives on the Duane");
  await page.getByLabel(diver("inquiry.preferredDate")).fill(PREFERRED);
  await page.getByLabel(diver("inquiry.alternateDate")).fill(ALTERNATE);
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  // A second diver whose *first* choice is the later day — so the earlier
  // group holds them only as a fallback, and the later one as a firm ask.
  await page.goto("/s/blue-mantis");
  await requestRow(page).click();
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.whatToDive")).fill("A shallow reef morning");
  await page.getByLabel(diver("inquiry.yourEmail")).fill("reef.fan.e2e@example.com");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("lapsed");
  await page.getByLabel(diver("inquiry.preferredDate")).fill(ALTERNATE);
  await page.getByLabel(diver("inquiry.alternateDate")).fill(PREFERRED);
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  await expect(
    page.getByRole("heading", { name: staff("shared.shopSections.inbox") }),
  ).toBeVisible();

  // Both date groups carry both requests, while each row retains the
  // preferred/alternate detail that explains why it is present. Scoped by each
  // group's own accessible name, never by the date *text*: a fallback inside
  // one group names the other group's date, so a hasText filter matches both
  // sections. Case-insensitive because the group label is set in small caps.
  const dayGroup = (date: string) =>
    page.getByRole("region", { name: new RegExp(`^${date} —`, "i") });
  const firstDay = dayGroup("Mar 6, 2027");
  // The group header owns the shared facts: how many groups could make the day
  // and roughly how many divers that is. No row repeats them.
  await expect(firstDay.getByRole("heading", { level: 2 })).toHaveText(/2 groups · 2 divers/i);
  await expect(firstDay.getByText("Wants to dive: Two dives on the Duane")).toBeVisible();

  // The diver who named the 13th first is in this day's count, but their record
  // is not printed here a second time: the group holds one line pointing at the
  // day they did name. Printing it whole under both is how five divers came to
  // appear twice each on one screen, identical down to the phone number.
  await expect(firstDay.getByText("Wants to dive: A shallow reef morning")).toHaveCount(0);
  // Named in words, a label rather than a link (visual review 2026-10-24, A23).
  // `\s`: the date keeps its month and day together with a no-break space.
  await expect(firstDay.getByText(/First choice Mar\s13, 2027/)).toBeVisible();
  await expect(firstDay.getByRole("link", { name: /First choice/ })).toHaveCount(0);

  const secondDay = dayGroup("Mar 13, 2027");
  await expect(secondDay.getByRole("heading", { level: 2 })).toHaveText(/2 groups · 2 divers/i);
  await expect(
    firstDay.getByRole("heading", { name: staff("requests.plan.interestHeading") }),
  ).toBeVisible();
  await expect(
    page.getByText(staffTranslator("en-US")("requests.plan.review"), { exact: true }),
  ).toHaveCount(1);
  // Both public forms default to one diver, so these are known party sizes.
  await expect(firstDay.getByText("2 divers in stated party sizes")).toBeVisible();
  await expect(
    firstDay.getByRole("link", { name: staff("requests.plan.reviewCrew") }),
  ).toHaveAttribute("href", "/shop/blue-mantis/staffing?week=2027-03-01");
  // And that is where it is printed whole.
  await expect(secondDay.getByText("Wants to dive: A shallow reef morning")).toBeVisible();
  await expect(secondDay.getByText("reef.fan.e2e@example.com")).toBeVisible();

  // The act the count exists for: the schedule builder, opened on that day.
  await expect(
    firstDay.getByRole("link", { name: staff("requests.openDeparture") }).first(),
  ).toHaveAttribute(
    "href",
    new RegExp(`/shop/blue-mantis/schedule/board\\?add=full&date=${PREFERRED}(?:&|$)`),
  );
});

test("a request with no date at all sits in its own group at the foot", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await requestRow(page).click();
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.whatToDive")).fill("Whatever runs in October");
  await page.getByLabel(diver("inquiry.yourPhone")).fill("+1 305 555 0777");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("never");
  await page.getByLabel(diver("inquiry.whenSuits")).fill(FLEXIBLE_TIMING);
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  const noDate = page.getByRole("region", { name: /^No date named/i });
  await expect(noDate.getByText("Wants to dive: Whatever runs in October")).toBeVisible();
  // A tail with a count and no act: there is no day here to put a boat on.
  await expect(noDate.getByRole("link", { name: staff("requests.openDeparture") })).toHaveCount(0);
  await expect(
    noDate.getByText(staffTranslator("en-US")("requests.whenSuits", { timing: FLEXIBLE_TIMING })),
  ).toBeVisible();
});

test("a course page's request names the course, and reaches the same list", async ({ page }) => {
  await page.goto("/s/blue-mantis/courses/open-water-diver");
  await openIfClosed(page.locator("#get-in-touch"));
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.yourEmail")).fill("course.date.e2e@example.com");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("never");
  await page.getByLabel(diver("inquiry.preferredDate")).fill(PREFERRED);
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  await expect(page.getByText("About Open Water Diver").first()).toBeVisible();
});

/**
 * The board's request-plan panel is the one surface where staff copy is
 * composed on the *client* from a template the server handed over unformatted,
 * and until issue #606 nothing anywhere rendered it: the crew line carried an
 * ICU plural fetched with a formatting translator, which threw on every board
 * render outside production and printed its own source in production. Both
 * failures are invisible to a spec that only checks the link's href, so this
 * one follows the link and reads the paragraph.
 */
test("the builder opened from a day's requests reads as finished sentences", async ({ page }) => {
  test.setTimeout(45_000);

  await page.goto("/s/blue-mantis");
  await requestRow(page).click();
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.whatToDive")).fill("A drift along the wall");
  await page.getByLabel(diver("inquiry.yourName")).fill("Nadia Okonkwo");
  await page.getByLabel(diver("inquiry.yourEmail")).fill("drift.fan.e2e@example.com");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("certified");
  await page.getByLabel(diver("inquiry.preferredDate")).fill(PREFERRED);
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  const day = page.getByRole("region", { name: /^Mar 6, 2027 —/i });
  await day
    .getByRole("link", { name: staff("requests.openDeparture") })
    .first()
    .click();

  const plan = page.getByRole("group", { name: staff("schedule.builder.requestPlanHeading") });
  await expect(plan).toBeVisible();

  // The interest is named and counted, and the crew line is a sentence rather than
  // the ICU template that used to survive to the screen.
  await expect(plan.getByText("Nadia Okonkwo (1 diver)")).toBeVisible();
  await expect(plan.getByText(/^Bring 1 divemaster for your \d+:1 target\.$/)).toBeVisible();
  expect(await plan.innerText()).not.toContain("{");
});

/**
 * **A request closes** (third UX review, item 13): "Mark done" takes it off the
 * open list into a short Done list under it, where "Reopen" puts it back. The
 * open list is what staff plan from; the Done list is only there to undo a
 * mistaken tick.
 */
test("staff mark a request done, and reopen it", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await requestRow(page).click();
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.whatToDive")).fill("A night dive, any week");
  await page.getByLabel(diver("inquiry.yourPhone")).fill("+1 305 555 0788");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("certified");
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  const open = page.getByRole("region", { name: /^No date named/i });
  const row = open.locator("li").filter({ hasText: "Wants to dive: A night dive, any week" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /^Actions for/ }).click();
  // A request with only a phone is answered by calling it.
  await expect(row.getByRole("link", { name: staff("requests.reply") })).toHaveAttribute(
    "href",
    /^tel:\+13055550788$/,
  );
  await row.getByRole("button", { name: staff("requests.markDone") }).click();

  const done = page.getByRole("region", { name: /^Done:/i });
  await expect(done.getByText(/A night dive, any week/)).toBeVisible();
  await expect(open.getByText("Wants to dive: A night dive, any week")).toHaveCount(0);

  await done
    .locator("li")
    .filter({ hasText: "A night dive, any week" })
    .getByRole("button", { name: staff("requests.reopen") })
    .click();
  await expect(
    page
      .getByRole("region", { name: /^No date named/i })
      .getByText("Wants to dive: A night dive, any week"),
  ).toBeVisible();
});

/**
 * **Answering from DiveDay** (issue #2555): each open lead with a way back
 * carries a short reply form naming where the reply goes; the mailto/tel door
 * stays in the row menu. The e2e server has no SES or SMS credentials, so a
 * send here records the attempt and comes back as not sent, with the reason
 * under that row's own box and the request still open: the honest answer when
 * a channel is not switched on, and the path a staffer must be able to read.
 */
test("staff write a reply on a request, and are told under it when it does not go", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  await requestRow(page).click();
  await openMoreDetails(page);
  await page.getByLabel(diver("inquiry.whatToDive")).fill("A sunrise reef, any weekend");
  await page.getByLabel(diver("inquiry.yourEmail")).fill("sun.e2e@example.com");
  await page.getByLabel(diver("inquiry.whereYouAreUpTo")).selectOption("certified");
  await page.getByRole("button", { name: diver("inquiry.send"), exact: true }).click();
  await expect(page.getByText(diver("inquiry.sentHeading"), { exact: true })).toBeVisible();

  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  const open = page.getByRole("region", { name: /^No date named/i });
  const row = open.locator("li").filter({ hasText: "Wants to dive: A sunrise reef, any weekend" });
  await row
    .locator("summary")
    .filter({ hasText: staff("requests.replyForm.open") })
    .click();
  await expect(row.getByText("Goes to sun.e2e@example.com by email.")).toBeVisible();
  await row.getByLabel(/Your reply/).fill("We run sunrise reefs most Saturdays. Want the 6th?");
  await row.getByRole("button", { name: staff("requests.replyForm.send") }).click();

  await page.waitForURL(/notice=reply-failed/);
  const after = page
    .getByRole("region", { name: /^No date named/i })
    .locator("li")
    .filter({ hasText: "Wants to dive: A sunrise reef, any weekend" });
  await expect(after.getByRole("alert")).toContainText("That reply didn’t send.");
  // Still open, and the menu's own door to the diver is still there.
  await after.getByRole("button", { name: /^Actions for/ }).click();
  await expect(after.getByRole("link", { name: staff("requests.reply") })).toHaveAttribute(
    "href",
    /^mailto:sun\.e2e@example\.com\?subject=/,
  );
});

test("request actions stay in the row menu until opened", async ({ page }) => {
  await signInAsOwner(page);
  await page.goto("/shop/blue-mantis/requests");
  const menu = page.getByRole("button", { name: /^Actions for/ }).first();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: staff("requests.markDone") })).toHaveCount(0);
  await menu.click();
  await expect(page.getByRole("button", { name: staff("requests.markDone") })).toBeVisible();
  await expect(
    page.getByRole("link", { name: staff("requests.createBooking"), exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
});
