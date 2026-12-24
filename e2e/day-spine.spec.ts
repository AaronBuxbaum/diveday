import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openCounterFor, STAFF_DAY_HEADING } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { HELD_SEND_TIMEOUT_MS } from "./waiver-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

/**
 * The shop home as one chronological spine (ADR
 * 20260827-clearwater-surface-language, decision 4): the redirect contract
 * every old link depends on, and the invariant that a diver blocked on Today
 * is the same diver waiting at the counter.
 */

test("the home is one spine with no view to choose between", async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
  // The control that chose between the urgency and by-departure renderings is
  // gone with them — there is nothing on this page asking the shop which part
  // of its own day it is looking at.
  await expect(page.getByRole("navigation", { name: "How to read the queue" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Not ready", level: 2 })).toHaveCount(0);

  // Stations, in clock order, each linking to its own departure.
  const stamps = await page
    .locator("ol > li time")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime") ?? ""));
  expect(stamps.length).toBeGreaterThan(0);
  expect(stamps).toEqual([...stamps].sort());
  await expect(page.locator("ol > li h3 a").first()).toHaveAttribute(
    "href",
    /\/shop\/blue-mantis\/trips\/[a-f0-9-]+$/,
  );
});

/**
 * **Today opens on the work** — ADR 20261001-logbook, decision 4. The date is
 * the page's name, the day is said in one line under it, and then come the
 * departures and one "Needs you" list. The sky band, its sun-arc picture and
 * the sunrise line that stood above them were cut.
 */
test("the day is named, said once, and followed by its departures and what needs you", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis");

  await expect(page.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
  await expect(page.getByText(/^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day$/)).toBeVisible();
  await expect(page.getByRole("img", { name: /The day at a glance/ })).toHaveCount(0);

  // The day in one line, said once.
  await expect(page.getByText(/boats? today[.,]/)).toHaveCount(1);

  // A departure still ahead says how ready its divers are and wears no stage
  // word until a crew tap says one (UX review 2026-10-10, item 4; the chip is
  // `boat-stage.spec.ts`'s). The seeded morning boat is home, and reads as settled.
  const live = page
    .locator("ol > li")
    .filter({ hasText: /\d+ of \d+ ready/ })
    .first();
  await expect(live.getByText(/^\d+ of \d+ ready$/)).toBeVisible();
  await expect(live.getByText(/^(Boarding|Underway|Surface|Heading in|Home)$/)).toHaveCount(0);
  await expect(page.locator("ol > li").filter({ hasText: /All home/ })).toHaveCount(1);

  // The demo's straggler is a job, and jobs are one list under the departures.
  const needsYou = page.getByRole("heading", { level: 2, name: "Needs you" });
  await expect(needsYou).toBeVisible();
  await expect(page.getByText("First thing", { exact: false })).toHaveCount(0);
});

/**
 * **Needs you names each diver once under each boat** (UX delight sheet
 * 2026-10-22, item 4): a diver's gaps are one row, "Priya Sharma · waiver,
 * emergency contact", never a boat's count the desk taps through. A help
 * request and a bounced email stay rows of their own: each carries its own
 * control.
 */
test("Needs you names each diver once under each boat", async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  const needsYou = page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 2, name: "Needs you" }) })
    .filter({ has: page.locator("ul") })
    .last();
  await expect(needsYou).toBeVisible();
  const boats = needsYou.getByRole("heading", { level: 3 });
  const count = await boats.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const group = needsYou
      .locator("div")
      .filter({ has: boats.nth(index) })
      .filter({ has: page.locator("ul") })
      .last();
    // Folded rows are in the page too, inside "and N more".
    const names = await group
      .locator("li")
      .filter({ hasNotText: staff("today.actionKind.help_request") })
      .filter({ hasNotText: staff("today.actionKind.email_delivery") })
      .locator("span.font-medium")
      .allTextContents();
    expect(new Set(names).size).toBe(names.length);
  }
});

test("a departure's title is said once — the station owns it, no row repeats it", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis");
  const first = page.locator("ol > li").first();
  const title = await first.locator("h3 a").innerText();
  expect(title.trim().length).toBeGreaterThan(0);
  // Principle 9 at page scale, and the reason the spine exists: the board this
  // replaced repeated one boat's title down every queue row hanging off it.
  await expect(first.getByText(title.trim(), { exact: true })).toHaveCount(1);
});

/**
 * **One window, proved by the rows rather than by a sentence.**
 *
 * Task 141: the readiness surfaces used to disclose three different, unrelated
 * horizons, so a diver cleared on one still appeared on another. They read one
 * window now (`src/lib/day/operational-window.ts`), and the arrivals lens never
 * reaches past the shared horizon — so somebody at the counter is always
 * somebody the spine also shows.
 */
test("a diver blocked on the spine is the same diver waiting at the counter", async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await expect(page.getByText("Priya Sharma").first()).toBeVisible();

  // The counter is each departure's Check-in once its arrivals open, and
  // the way to it from Today is the arrival lookup — the desk types the name it
  // was given.
  await openCounterFor(page, "blue-mantis", "Priya Sharma");
  // The match lands with her opened in place, under the desk's count.
  await expect(
    page.getByRole("button", { name: "Priya Sharma", exact: true, expanded: true }),
  ).toBeVisible();
  await expect(page.getByText(/^\d+ of \d+ here\b/)).toBeVisible();
  await expect(await rosterRow(page, "Priya Sharma")).toBeVisible();
  await expect(page.getByText("Priya Sharma").first()).toBeVisible();

  // The counter explains neither its own lens nor the shared horizon — the
  // list is the answer — and nothing links back to a tab.
  await expect(page.getByText(/Counter mode shows arrivals from the last/)).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "The same list, seen another way" }),
  ).toHaveCount(0);
});

/**
 * **J1, the morning sweep** (SPEC 6c): the whole point of the recomposition is
 * that the sweep happens *here*. Dana verifies a certification and sends a
 * waiver from the station rows without visiting a second destination for the
 * sweep itself.
 */
test("the one-tap waiver send works from a station row, without leaving the home", async ({
  page,
}) => {
  // A held send counts eight seconds down before it leaves (ADR
  // 20260906-before-you-ask, decision 2); this test sends one, so it takes
  // the slow budget rather than racing the hold against the default.
  test.slow();
  await page.goto("/shop/blue-mantis");

  // **`ul > li`, not `li`**: a station is itself an `<li>` containing the row,
  // so a bare `li` search would take the station. Filtered by the diver's name
  // and the row's kind word, never by the send button's label, which changes
  // ("Send waiver" -> "Nudge waiver") exactly when the click lands. Priya is
  // blocked on two departures (one tap clears both), so take the first row.
  const row = page
    .locator("ul > li")
    .filter({ hasText: "Priya Sharma" })
    .filter({ has: page.getByText("Waiver", { exact: true }) })
    .first();
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();

  // The tap posts the shared server action in place and the outcome renders
  // inline. The demo shop has no email provider, so the undelivered path
  // renders. It must survive the
  // revalidation the send triggers, which re-renders this row with a *later*
  // blocker code; that is what `rowKey` in `DaySpine.tsx` is for. The eight-second
  // hold (ADR 20260906-before-you-ask, decision 2) stands where the button was,
  // so the outcome is allowed the hold plus the send.
  const outcome = row.getByRole("status");
  await expect(outcome).toBeVisible();
  await expect(outcome).toContainText(staff("shared.waiverSend.reasonUnconfigured"), {
    timeout: HELD_SEND_TIMEOUT_MS,
  });
  // A booked seat has no link to copy (ADR 20261105-waiver-folds-into-the-thread).
  // It offers a text only where the shop can text (its own WhatsApp or platform
  // SMS) and the number is not on the STOP list (#4039); this harness sends no
  // text, so the outcome points to the counter. The text branch is held by
  // WaiverSendControl.test.tsx and waiver-textable.test.ts.
  await expect(
    outcome.getByRole("link", { name: staff("trips.partyWaiverQueue.counter") }),
  ).toBeVisible();
  await expect(
    outcome.getByRole("button", { name: staff("shared.waiverSend.sendByText") }),
  ).toHaveCount(0);
  await expect(
    outcome.getByRole("button", { name: staff("shared.waiverSend.copyLink") }),
  ).toHaveCount(0);

  // Still on the home: the sweep never left it.
  await expect(page).toHaveURL(/\/shop\/blue-mantis$/);
});

test("arrival lookup takes initial focus after client navigation", async ({ page }) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/shop/blue-mantis/divers");
    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(nav).toHaveAttribute("data-hydrated", "true");
    await nav.getByRole("link", { name: /^Today/ }).click();
    await expect(page.locator("#arrival-search:visible")).toHaveAttribute("data-hydrated", "true");
    await expect(page.locator("#arrival-search:visible")).toBeFocused();
  }
});

test("the open booking panel keeps focus away from the background arrival lookup", async ({
  page,
}, testInfo) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/shop/blue-mantis?call=1");
    const panel = page.locator("#call-panel");
    await expect(panel).toBeVisible();
    const arrival = page.locator("#arrival-search:visible");
    await expect(arrival).toHaveAttribute("data-hydrated", "true");
    await expect(arrival).not.toBeFocused();
    const close = panel.getByRole("link", { name: "Close", exact: true });
    await close.focus();
    await expect(close).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`booking-panel-${width}.png`),
      fullPage: true,
    });
  }
});
