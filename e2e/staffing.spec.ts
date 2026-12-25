import type { Browser, Page } from "@playwright/test";
import { weekStartOf } from "@/lib/crew-and-boats/week-board";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, makeActivitySafe, signedInAs, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow, selectCrewByName } from "./helpers";
import { seedFacts } from "./shop-facts";
import {
  createTrip,
  openAddAGuest,
  openNewGuestForm,
  openTripAbout,
  openTripAboutRow,
  openTripFromBoard,
  seededTripId,
  tripPathByTitle,
} from "./trip-page-helpers";

const requestWontCloseCopy = staffTranslator("en-US")("staffing.week.requestWontClose");
const requestApprovedRatioOpenCopy = staffTranslator("en-US")(
  "staffing.notice.requestApprovedRatioOpen",
);

/**
 * The staffing week (`/shop/[shopSlug]/staffing`). The grid and the day list are both in the DOM,
 * one hidden by CSS: the fleet drives at 1279px, so role queries reach the grid; a text query takes
 * the first visible match.
 *
 * - The frozen clock puts today at
 *   Tuesday 21 July 2026, 09:30 in the shop's own zone — so the default week
 *   is Mon 20 – Sun 26 July and it is never empty.
 * - Paging is `?week=<ISO Monday>`, the schedule board's own grammar
 *   (`src/lib/crew-and-boats/week-board.ts`). The window form this replaced is gone, and with
 *   it the `?from=`/`?to=` params — an old link is ignored, not refused.
 * - **The seeded week is a clean week.** The DOM-M3 charter (the divemaster
 *   driving, the captain on the lines) sails a week out, past this one
 *   (`seed/trips.ts`); today's reef boat is crewed the ordinary way.
 */

const STAFFING = "/shop/blue-mantis/staffing";
const t = staffTranslator("en-US");

/** The seeded dawn-crew shift, present this week and absent next (`seed/staff-shifts.test.ts`). */
const SEEDED_SHIFT = "5:00 AM – 9:00 AM";

/** The Shifts tab's inline add on one day, opened. */
const addShiftForm = async (page: Page, day: string) => {
  const form = page.locator("details", {
    has: page.locator(`input[name="date"][value="${day}"]`),
  });
  await form.locator("> summary").click();
  return form;
};

/** The week grid, named by its own region. */
const weekOf = (page: Page) => page.getByRole("region", { name: t("staffing.week.ariaLabel") });

/** `privateShop`: the reset keeps `staff_shifts`, so a shift added to blue-mantis would outlive a failure. */
test("an owner puts a shift in a day, steps a week off it, and takes it back off", async ({
  page,
  privateShop,
}) => {
  // The mint and live sign-in, a create, two week steps and a delete: full round trips.
  test.setTimeout(60_000);
  // The demo rota covers daytime; the early-morning gap is free.
  const shiftDay = daysFromNow(2);
  const note = `Boat 2 ${e2eNow().getTime()}`;

  await page.goto(`/shop/${privateShop.slug}/staffing`);
  await expect(
    page.getByRole("heading", { level: 1, name: t("schedule.boardTitle") }),
  ).toBeVisible();
  const week = weekOf(page);
  await expect(week.getByText(SEEDED_SHIFT).first()).toBeVisible();

  await page.getByRole("link", { name: t("schedule.views.plan"), exact: true }).click();
  await expect(page).toHaveURL(/view=plan/);
  const form = await addShiftForm(page, shiftDay);
  await form.getByLabel("Staff member").selectOption({ label: "Keiko Tanaka" });
  await form.getByLabel(t("staffing.addShift.starts")).fill("01:00");
  await form.getByLabel(t("staffing.addShift.ends")).fill("01:30");
  await form.getByLabel(t("staffing.addShift.note")).fill(note);
  await form.getByRole("button", { name: t("staffing.addShift.submit") }).click();

  await expect(page.getByText(t("staffing.notice.shiftSaved"))).toBeVisible();
  await expect(page).toHaveURL(/view=plan/);
  await page.getByRole("link", { name: t("schedule.views.crew"), exact: true }).click();
  // Read back in the shop's timezone: fails if the shift is bucketed in the host's zone.
  await expect(week.getByText("1:00 AM – 1:30 AM").first()).toBeVisible();
  await expect(week.getByText(note).first()).toBeVisible();

  await page.getByRole("link", { name: t("staffing.week.next") }).click();
  await expect(page).toHaveURL(/week=/);
  await expect(week.getByText(note)).toHaveCount(0);
  await expect(week.getByText(SEEDED_SHIFT)).toHaveCount(0);

  await page.getByRole("link", { name: t("staffing.week.thisWeek") }).click();
  const chip = week.locator("details").filter({ hasText: note }).first();
  await chip.locator("> summary").click();
  await chip.getByRole("button", { name: t("staffing.working.remove") }).click();

  // The banner is the observable: `FlashParams` strips `?notice=` before an assertion could read it.
  await expect(page.getByText(t("staffing.notice.shiftDeleted"))).toBeVisible();
  await expect(week.getByText(note)).toHaveCount(0);
  await expect(week.getByText(SEEDED_SHIFT).first()).toBeVisible();
});

test("a shift added on another week comes back to that week", async ({ page, privateShop }) => {
  test.setTimeout(60_000);
  const note = `Next week ${e2eNow().getTime()}`;

  await page.goto(`/shop/${privateShop.slug}/staffing`);
  await page.getByRole("link", { name: t("staffing.week.next") }).click();
  await expect(page).toHaveURL(/week=/);
  const nextWeekUrl = page.url();

  await page.getByRole("link", { name: t("schedule.views.plan"), exact: true }).click();
  await expect(page).toHaveURL(/view=plan/);
  await expect(page).toHaveURL(new RegExp(`week=${new URL(nextWeekUrl).searchParams.get("week")}`));
  const nextWeekMonday = new URL(nextWeekUrl).searchParams.get("week") ?? "";
  const form = await addShiftForm(page, nextWeekMonday);
  await form.getByLabel("Staff member").selectOption({ label: "Keiko Tanaka" });
  await form.getByLabel(t("staffing.addShift.starts")).fill("01:00");
  await form.getByLabel(t("staffing.addShift.ends")).fill("01:30");
  await form.getByLabel(t("staffing.addShift.note")).fill(note);
  await form.getByRole("button", { name: t("staffing.addShift.submit") }).click();

  await expect(page.getByText(t("staffing.notice.shiftSaved"))).toBeVisible();
  await expect(page).toHaveURL(/view=plan/);
  await expect(page).toHaveURL(new RegExp(`week=${new URL(nextWeekUrl).searchParams.get("week")}`));
  await page.getByRole("link", { name: t("schedule.views.crew"), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`week=${new URL(nextWeekUrl).searchParams.get("week")}`));
  await expect(weekOf(page).getByText(note).first()).toBeVisible();
});

test.describe("staffing", () => {
  signedInAsOwner();

  test("an empty departure says nothing; the same boat with a diver aboard says nobody is in the water", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const tripDay = daysFromNow(2);
    const title = `Unstaffed charter ${e2eNow().getTime()}`;

    await createTrip(page, {
      title,
      date: tripDay,
      departsAt: "08:00",
      returnsAt: "12:00",
    });

    await page.goto(STAFFING);
    const week = weekOf(page);
    await expect(
      page.getByRole("heading", { level: 1, name: t("schedule.boardTitle") }),
    ).toBeVisible();
    await expect(week.getByText(title)).toHaveCount(0);
    await expect(page.getByRole("link", { name: `Assign crew to ${title}` })).toHaveCount(0);

    const tripId = await seededTripId(page, "blue-mantis", title);
    await page.goto(`/shop/blue-mantis/trips/${tripId}?add=1`);
    await openNewGuestForm(page);
    await page.getByLabel("Full name").fill("Waiting On Crew");
    await page.getByLabel(t("today.actionKind.email_delivery")).fill("waiting-on-crew@example.com");
    await page.getByRole("button", { name: t("trips.addDiver.addToTrip") }).click();
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}`));

    await page.goto(STAFFING);
    await expect(week.getByText(title).first()).toBeVisible();
    await expect(week.getByText(t("today.actionKind.uncrewed_departure")).first()).toBeVisible();
    const assign = page.getByRole("link", { name: `Assign crew to ${title}` });
    await expect(assign).toBeVisible();

    await assign.click();
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  });

  test("an old ?from=/?to= link lands on this week rather than nowhere", async ({ page }) => {
    await page.goto(`${STAFFING}?from=${daysFromNow(30)}&to=${daysFromNow(37)}`);
    await expect(
      page.getByRole("heading", { level: 1, name: t("schedule.boardTitle") }),
    ).toBeVisible();
    await expect(weekOf(page).getByText(SEEDED_SHIFT).first()).toBeVisible();
    await expect(page.getByRole("link", { name: t("staffing.week.thisWeek") })).toHaveCount(0);
  });
});

test.describe("staffing, as the daily crew", () => {
  signedInAs("captain");

  test("a captain reads the week but gets no shift controls", async ({ page }) => {
    await page.goto(STAFFING);
    await expect(
      page.getByRole("heading", { level: 1, name: t("schedule.boardTitle") }),
    ).toBeVisible();
    await expect(weekOf(page).getByText(SEEDED_SHIFT).first()).toBeVisible();

    await expect(page.getByRole("button", { name: t("staffing.working.remove") })).toHaveCount(0);
    await expect(page.getByText(t("staffing.credentials.add"))).toHaveCount(0);
    await page.getByRole("link", { name: t("schedule.views.plan"), exact: true }).click();
    await expect(page.getByRole("heading", { name: t("staffing.mine.heading") })).toBeVisible();
    await expect(page.getByLabel("Staff member")).toHaveCount(0);
  });

  // The demo shop: these tables are reset-owned, and `privateShop` cannot join a staff session.
  test("a captain tells the shop they're away, and asks for a departure", async ({ page }) => {
    await page.goto(STAFFING);
    await page.getByRole("heading", { level: 1, name: t("schedule.boardTitle") }).waitFor();

    await page.getByRole("link", { name: t("schedule.views.plan"), exact: true }).click();
    await expect(page).toHaveURL(/view=plan/);
    await addShiftForm(page, daysFromNow(2));
    // The shift form's hidden date leaves with the tab, so hold the open day by its state.
    const away = page.locator("details[open]");
    await away.getByRole("button", { name: t("staffing.mine.tabDayOff") }).click();
    await away.getByLabel(t("staffing.away.to"), { exact: true }).fill(daysFromNow(3));
    await away.getByLabel(t("staffing.addShift.note")).fill("Family trip");
    await away.getByRole("button", { name: "Save", exact: true }).click();

    await expect(page.getByText("Family trip").first()).toBeVisible();
    await expect(page.getByText(t("staffing.notice.awayRequested"))).toBeVisible();
    await expect(page.getByText(t("staffing.mine.statusPending")).first()).toBeVisible();
    await expect(page).toHaveURL(/view=plan/);
    await page.getByRole("link", { name: t("schedule.views.crew"), exact: true }).click();
    await expect(weekOf(page).getByText("Family trip")).toHaveCount(2);
  });
});

test.describe("a crew member asks to work a short-handed departure", () => {
  // The instructor crews only course days, so the ask on an uncrewed charter is one the write accepts.
  signedInAs("instructor");

  test("the ask lands on the departure, and the owner is the one who answers", async ({
    page,
    browser,
    workerBaseURL,
    staffStorageState,
  }) => {
    test.setTimeout(60_000);
    // Every demo boat is crewed, so the owner makes the short-handed departure.
    const title = `Short-handed Charter ${e2eNow().getTime()}`;
    const ownerContext = await browser.newContext({
      baseURL: workerBaseURL,
      storageState: await staffStorageState("owner"),
    });
    try {
      const owner = makeActivitySafe(await ownerContext.newPage());
      await createTrip(owner, {
        title,
        date: daysFromNow(1),
        departsAt: "09:00",
        returnsAt: "13:00",
        capacity: 6,
      });
      await owner.goto("/shop/blue-mantis/schedule/board");
      await openTripFromBoard(owner, title);
      const find = await openAddAGuest(owner);
      await find.fill("Needs A Divemaster");
      await find.press("Enter");
      await owner
        .getByRole("link", { name: t("trips.addDiver.addDiver"), exact: true })
        .first()
        .click();
      await owner.waitForURL(/\/divers\?add=1/);
      await owner.getByLabel("Full name").fill("Needs A Divemaster");
      await owner.getByLabel("Email").fill(`short-${e2eNow().getTime()}@example.com`);
      await owner.getByRole("button", { name: t("trips.addDiver.addToTrip") }).click();
      await owner.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
    } finally {
      await ownerContext.close();
    }

    await page.goto(STAFFING);
    await page.getByRole("heading", { level: 1, name: "Schedule" }).waitFor();
    // Every gap's visible label is "Ask for this one"; the departure is in the aria-label.
    const ask = page.getByRole("button", { name: `Ask to work ${title}` }).first();
    await expect(ask).toBeVisible();
    await ask.click();
    await expect(page.getByText(t("staffing.notice.requestSent"))).toBeVisible();
    await expect(page.getByText(/asked$/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  });
});

test.describe("a rostered captain can't make it", () => {
  signedInAs("captain");

  type Crewing = {
    page: Page;
    browser: Browser;
    workerBaseURL: string;
    staffStorageState: (role: "owner" | "instructor") => Promise<string>;
  };

  async function askOffAndApprove(
    { page, browser, workerBaseURL, staffStorageState }: Crewing,
    job: "roleCrew" | "roleCaptain",
    after: (owner: Page, title: string) => Promise<void>,
  ) {
    const title = `Swap Charter ${e2eNow().getTime()}`;
    const day = daysFromNow(2);
    const signedIn = async (role: "owner" | "instructor") => {
      const context = await browser.newContext({
        baseURL: workerBaseURL,
        storageState: await staffStorageState(role),
      });
      return { context, page: makeActivitySafe(await context.newPage()) };
    };
    const owner = await signedIn("owner");
    const instructor = await signedIn("instructor");
    try {
      await createTrip(owner.page, { title, date: day, departsAt: "08:00", returnsAt: "10:00" });
      const tripPath = await tripPathByTitle(owner.page, "blue-mantis", title);
      await owner.page.goto(tripPath);
      await openTripAbout(owner.page);
      await expect(owner.page.getByLabel(t("trips.crew.assignLabel"))).toHaveAttribute(
        "data-hydrated",
        "true",
      );
      await selectCrewByName(owner.page, "Sal Moretti");
      await expect(owner.page.getByRole("button", { name: "Unassign Sal Moretti" })).toBeVisible();
      const salsJob = owner.page.getByRole("combobox", {
        name: t("trips.crew.roleAria", { name: "Sal Moretti" }),
      });
      await salsJob.selectOption({ label: t(`trips.crew.${job}`) });
      await expect(salsJob).toBeEnabled();

      await page.goto("/shop/blue-mantis");
      await page.getByRole("button", { name: `Can’t make ${title}` }).click();
      await expect(page.getByText(t("today.yourWeek.coverAsked"))).toBeVisible();
      await expect(page.getByRole("button", { name: `I can make ${title}` })).toBeVisible();

      await instructor.page.goto(`${STAFFING}?week=${weekStartOf(day)}`);
      await instructor.page
        .getByRole("button", { name: `Ask to work ${title}` })
        .first()
        .click();
      await expect(instructor.page.getByText(t("staffing.notice.requestSent"))).toBeVisible();

      await owner.page.goto("/shop/blue-mantis");
      await expect(owner.page.getByText(/1 boat needs cover$/)).toBeVisible();
      await owner.page.goto(`${STAFFING}?week=${weekStartOf(day)}`);
      await expect(owner.page.getByText("Sal Moretti can’t make it").first()).toBeVisible();
      await after(owner.page, title);
    } finally {
      await owner.context.close();
      await instructor.context.close();
    }
  }

  const takesSalsPlace = t("staffing.week.requestSwaps", { person: "Sal Moretti" });

  test("their word reaches the owner, who swaps in the instructor who asked", async ({
    page,
    browser,
    workerBaseURL,
    staffStorageState,
  }) => {
    test.setTimeout(90_000);
    const crewing = { page, browser, workerBaseURL, staffStorageState };
    await askOffAndApprove(crewing, "roleCrew", async (owner, title) => {
      await expect(owner.getByText(takesSalsPlace).first()).toBeVisible();
      await owner.getByRole("button", { name: "Approve" }).first().click();
      await expect(owner.getByText(t("staffing.notice.requestSwapped"))).toBeVisible();

      await owner.goto(await tripPathByTitle(owner, "blue-mantis", title));
      await openTripAboutRow(owner, "Crew");
      await expect(owner.getByRole("button", { name: /^Unassign / })).toHaveCount(1);
      await expect(owner.getByRole("button", { name: "Unassign Sal Moretti" })).toHaveCount(0);
      await page.goto("/shop/blue-mantis");
      await expect(page.getByRole("button", { name: `I can make ${title}` })).toHaveCount(0);
    });
  });

  test("an instructor who is no captain joins the boat, and it still needs cover", async ({
    page,
    browser,
    workerBaseURL,
    staffStorageState,
  }) => {
    test.setTimeout(90_000);
    const crewing = { page, browser, workerBaseURL, staffStorageState };
    await askOffAndApprove(crewing, "roleCaptain", async (owner, title) => {
      await expect(owner.getByText(takesSalsPlace)).toHaveCount(0);
      await owner.getByRole("button", { name: "Approve" }).first().click();
      await expect(owner.getByText(t("staffing.notice.requestApproved"))).toBeVisible();
      await expect(owner.getByText("Sal Moretti can’t make it").first()).toBeVisible();

      await owner.goto(await tripPathByTitle(owner, "blue-mantis", title));
      await openTripAboutRow(owner, "Crew");
      await expect(owner.getByRole("button", { name: /^Unassign / })).toHaveCount(2);
      await expect(owner.getByText(t("trips.crew.coverWarning"))).toBeVisible();
    });
  });
});

test.describe("schedule views", () => {
  signedInAsOwner();

  test("the week and its crew are two views of one Schedule, and the week travels between them", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/schedule/board?week=2026-08-03");
    const views = page.getByRole("navigation", { name: t("schedule.views.label") });
    await expect(views.getByRole("link", { name: t("schedule.views.week") })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await views.getByRole("link", { name: "Crew" }).click();
    await page.waitForURL(/\/staffing\?week=2026-08-03$/);
    await expect(page.getByRole("heading", { level: 1, name: "Schedule" })).toBeVisible();
    await expect(views.getByRole("link", { name: "Crew" })).toHaveAttribute("aria-current", "page");
    await views.getByRole("link", { name: t("schedule.views.week") }).click();
    await page.waitForURL(/\/schedule\/board\?week=2026-08-03$/);
  });
});

// The state is the opt-in `introOverRatio` fact, never the demo seed, which would move Today's captures.
test.describe("approving a divemaster onto an intro session over its ratio", () => {
  signedInAsOwner();

  /** The smallest visible box holding the title and `marker`: ancestors come first, so the last match. */
  function sessionCell(page: Page, title: string, marker: string) {
    return page
      .locator("div, li")
      .filter({ visible: true })
      .filter({ hasText: title })
      .filter({ hasText: marker })
      .last();
  }

  test("the approver is told it adds no seats, and so is the divemaster who asked", async ({
    page,
    request,
    browser,
    workerBaseURL,
    staffStorageState,
  }) => {
    test.setTimeout(60_000);
    const seeded = await seedFacts(request, ["troublePanels", "introOverRatio"]);
    const introOverRatio = factValue(seeded, "introOverRatio");
    const { title, asker, date } = introOverRatio;
    const sessionWeek = `${STAFFING}?week=${date}`;
    const asked = `${asker} asked`;
    const ownLineText = "You add no seats to this session. Only another instructor does.";

    const divemasterContext = await browser.newContext({
      baseURL: workerBaseURL,
      storageState: await staffStorageState("divemaster"),
    });
    try {
      const divemaster = makeActivitySafe(await divemasterContext.newPage());

      await divemaster.goto(sessionWeek);
      await divemaster.getByRole("heading", { level: 1, name: "Schedule" }).waitFor();
      const askerCell = sessionCell(divemaster, title, asked);
      await expect(askerCell.getByText(asked, { exact: true })).toBeVisible();
      await expect(askerCell.getByText(ownLineText)).toBeVisible();

      await page.goto(sessionWeek);
      await page.getByRole("heading", { level: 1, name: "Schedule" }).waitFor();
      const ownerCell = sessionCell(page, title, asked);
      await expect(ownerCell.getByText(asked, { exact: true })).toBeVisible();
      await expect(ownerCell.getByText(requestWontCloseCopy)).toBeVisible();
      // A press on the server-rendered Approve while the page is still
      // hydrating is lost (React #418 in CI 2026-10-12 and -13); the `goto`
      // above returned only once React owned the page (`settleStaffHydration`
      // in e2e/fixtures.ts).
      // Waiting on the POST names which half failed: no POST, or a different notice.
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/staffing"),
      );
      await ownerCell.getByRole("button", { name: "Approve" }).click();
      await answered;
      await expect(page.getByRole("status").filter({ hasText: "Approved" })).toContainText(
        requestApprovedRatioOpenCopy,
      );

      await divemaster.reload();
      await divemaster.getByRole("heading", { level: 1, name: "Schedule" }).waitFor();
      await expect(
        sessionCell(divemaster, title, ownLineText).getByText(ownLineText),
      ).toBeVisible();
    } finally {
      await divemasterContext.close();
    }
  });
});
