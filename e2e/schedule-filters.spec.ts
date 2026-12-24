import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { expect, READ_ONLY, test } from "./fixtures";
import { findNamedScheduleTrip } from "./helpers";

const diver = diverTranslator("en-US");

declare global {
  interface Window {
    __filterSamples: Array<[number, boolean]>;
  }
}

/**
 * Opens the "More filters" disclosure only when shut (a URL carrying a filter paints it open).
 * `page.locator`, not `getByLabel`: the fixtures filter those to visible elements.
 */
async function openFilters(page: Page) {
  const tripType = page.locator('select[name="tripType"]');
  // An attribute, so it needs no control on screen: wait before opening the panel.
  await expect(tripType).toHaveAttribute("data-hydrated", "true");
  if (!(await tripType.isVisible())) {
    await page.locator('form:has(select[name="tripType"]) button[aria-expanded]').click();
  }
  await expect(page.getByLabel(diver("schedule.filters.tripType"))).toBeVisible();
}

test("the schedule's trip-type and has-space filters narrow the list, server-rendered", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/s/blue-mantis");
  // `form + ul` keeps the locator off the calendar's per-day lists.
  const list = page.locator("form + ul");
  await expect(list.getByRole("listitem")).not.toHaveCount(0);
  // Not a count comparison: both views can fill a whole keyset page.
  await expect(
    list.getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).toHaveCount(1);

  // A filter applies itself once hydrated; there is no Apply button (20260812-javascript-is-required).
  await openFilters(page);
  await page.getByLabel(diver("schedule.filters.tripType")).selectOption("course");
  await expect(page).toHaveURL(/tripType=course/);
  const courseRows = list.getByRole("listitem");
  await expect(courseRows).not.toHaveCount(0);
  await expect(
    list.getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).toHaveCount(0);
  const courseCount = await courseRows.count();
  for (let i = 0; i < courseCount; i++) {
    await expect(courseRows.nth(i).getByText("Course session ·")).toBeVisible();
  }

  await page.reload();
  await expect(page.getByLabel(diver("schedule.filters.tripType"))).toHaveValue("course");

  await openFilters(page);
  await page.getByLabel(diver("schedule.filters.partySize")).selectOption("2");
  await expect(page).toHaveURL(/tripType=course/);
  await expect(page).toHaveURL(/partySize=2/);
});

test("no control comes or goes from the filter row while it hydrates", { tag: READ_ONLY }, async ({
  page,
}) => {
  // The filter row painted is the row that goes live: no control appears or disappears.
  // The row's control inventory is counted, not measured: until an inline script relocates it the
  // form sits in `<div hidden id="S:…">` and measures 0x0 (20260812-javascript-is-required), and a
  // scrollbar changes its width. Sampled every frame from before hydration, and only while visible:
  // the parser builds the hidden form left to right, so half-built states are never seen.
  await page.addInitScript(() => {
    window.__filterSamples = [];
    const sample = () => {
      // Via its own `<select>`: the page has several forms, streamed in no fixed order.
      const form = document.querySelector('select[name="tripType"]')?.closest("form");
      if (form && !form.closest("[hidden]")) {
        const count = form.querySelectorAll("button, input, select, textarea").length;
        // Recorded so the assertions can prove the sampler ran across the hydration window.
        const live = form.querySelector("[data-hydrated]") !== null;
        const last = window.__filterSamples.at(-1);
        if (!last || last[0] !== count || last[1] !== live)
          window.__filterSamples.push([count, live]);
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.goto("/s/blue-mantis");

  // `page.locator`: the row is inside its closed disclosure, which the visible-only wrapper would miss.
  await expect(page.locator('select[name="tripType"]')).toHaveAttribute("data-hydrated", "true");
  const samples = await page.evaluate(() => window.__filterSamples);
  // Without this the rest passes vacuously where the first visible frame is already hydrated.
  expect(samples[0]?.[1]).toBe(false);

  // The sampler records changes only, so a stable row is one entry; the value stops a never-found form passing.
  expect([...new Set(samples.map(([count]) => count))]).toEqual([4]);
  const form = page.locator('form:has(select[name="tripType"])');
  const partySize = form.locator('select[name="partySize"]');
  await expect(partySize).toHaveCount(1);
  await expect(partySize).toHaveValue("");

  await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
});

test("paging and month arrows keep the filters a diver applied", { tag: READ_ONLY }, async ({
  page,
}) => {
  await page.goto("/s/blue-mantis?hasSpace=1");
  const later = page.getByRole("link", { name: diver("schedule.showLater") });
  await expect(later).toHaveAttribute("href", /hasSpace=1/);

  await later.click();
  await expect(page).toHaveURL(/after=/);
  await expect(page.getByRole("link", { name: diver("schedule.showEarlier") })).toHaveAttribute(
    "href",
    /hasSpace=1/,
  );
  await expect(page.getByRole("link", { name: diver("schedule.backToNext") })).toHaveAttribute(
    "href",
    /hasSpace=1/,
  );

  await page.getByRole("link", { name: diver("schedule.showEarlier") }).click();
  await expect(page).toHaveURL(/before=/);
  await expect(page).not.toHaveURL(/back=/);
  await expect(page.getByRole("link", { name: diver("schedule.showLater") })).toBeVisible();

  await page.goto("/s/blue-mantis?hasSpace=1&tripType=fun_dive");
  const nextMonth = page.getByRole("link", { name: diver("schedule.nextMonth") });
  await expect(nextMonth).toHaveAttribute("href", /hasSpace=1/);
  await expect(nextMonth).toHaveAttribute("href", /tripType=fun_dive/);
});

/**
 * A stated level marks departures above it, never hides them by default: a shop may still sell
 * the diver a guided dive or the specialty. Both departures carry their gate from a site.
 */
test("stating a certification level marks the departures above it without removing them", {
  tag: READ_ONLY,
}, async ({ page }) => {
  // Six server round trips on one page.
  test.setTimeout(45_000);
  await page.goto("/s/blue-mantis");
  const list = page.locator("form + ul");
  const advanced = list.getByRole("listitem").filter({ hasText: "Deep Wreck Charter — the Duane" });
  const reef = list.getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" });
  await expect(advanced).toHaveCount(1);
  await expect(reef).toHaveCount(1);
  await expect(page.getByText(diver("schedule.filters.aboveLevelChip"))).toHaveCount(0);

  await openFilters(page);
  await page.getByLabel(diver("schedule.filters.canDive")).selectOption("open_water");
  await expect(page).toHaveURL(/canDive=open_water/);

  await expect(advanced).toHaveCount(1);
  await expect(advanced.getByText(diver("schedule.filters.aboveLevelChip"))).toBeVisible();
  await expect(reef.getByText(diver("schedule.filters.aboveLevelChip"))).toHaveCount(0);
  await expect(page.getByText(/asks? for more than Open Water/)).toHaveCount(0);

  await page.getByLabel(diver("schedule.filters.canDive")).selectOption("advanced_open_water");
  await expect(page).toHaveURL(/canDive=advanced_open_water/);
  await expect(advanced).toHaveCount(1);
  await expect(page.getByText(diver("schedule.filters.aboveLevelChip"))).toHaveCount(0);

  await page.getByLabel(diver("schedule.filters.canDive")).selectOption("open_water");
  await expect(page).toHaveURL(/canDive=open_water/);
  await page.getByLabel(diver("schedule.filters.hideAboveLevel")).check();
  await expect(page).toHaveURL(/hideAbove=1/);
  await expect(advanced).toHaveCount(0);
  await expect(reef).toHaveCount(1);

  await page.reload();
  await expect(page.getByLabel(diver("schedule.filters.canDive"))).toHaveValue("open_water");
  await expect(page.getByLabel(diver("schedule.filters.hideAboveLevel"))).toBeChecked();
});

/**
 * The filter is a stated preference, never a gate (20260814-self-declared-cards): the anonymous
 * form has no certification control for it to reach. The submit is asserted first so the absence
 * is not a page that never rendered.
 */
test("the stated level never reaches the booking form", { tag: READ_ONLY }, async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await openFilters(page);
  await page.getByLabel(diver("schedule.filters.canDive")).selectOption("rescue");
  await expect(page).toHaveURL(/canDive=rescue/);

  await page
    .locator("form + ul")
    .getByRole("listitem")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link")
    .first()
    .click();
  await expect(page).toHaveURL(/\/trips\//);

  const booking = page.getByRole("region", { name: diver("booking.heading") });
  await expect(booking.getByRole("button", { name: "Book this seat" })).toBeVisible();
  await expect(booking.getByLabel(/Certification level/)).toHaveCount(0);
});

test("phone schedule filters reveal the trip tags and summarize a closed selection", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/s/blue-mantis");
  const copy = diverTranslator("en-US");
  await expect(page.getByRole("heading", { level: 1, name: copy("schedule.title") })).toBeVisible();
  const tags = page.getByRole("navigation", { name: copy("schedule.lenses.railLabel") });
  await expect(tags).toBeVisible();
  await openFilters(page);
  await expect(tags).toBeVisible();
  await page.getByLabel(copy("schedule.filters.tripType")).selectOption("course");
  await expect(page).toHaveURL(/tripType=course/);
  const toggle = page.locator('form:has(select[name="tripType"]) button[aria-expanded]');
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(tags).toBeVisible();
  await expect(
    page
      .locator('form:has(select[name="tripType"])')
      .getByText(copy("schedule.filters.course"), { exact: true }),
  ).toBeVisible();
  await openFilters(page);
  await expect(page.getByLabel(copy("schedule.filters.tripType"))).toHaveValue("course");
});

test("a party preference filters short boats and preserves the direct booking limit", {
  tag: READ_ONLY,
}, async ({ page }) => {
  const t = diverTranslator("en-US");
  await page.goto("/s/blue-mantis");
  const list = page.locator("form + ul");
  const shortTrip = await findNamedScheduleTrip(page, "Two-Tank Reef — Molasses & French");
  await expect(shortTrip).toBeVisible();
  const shortHref = await shortTrip.getAttribute("href");
  expect(shortHref).toBeTruthy();

  await page.goto("/s/blue-mantis?partySize=4");
  await expect(page.getByRole("combobox", { name: t("schedule.filters.partySize") })).toHaveValue(
    "4",
  );
  await expect(list.getByRole("link", { name: /Two-Tank Reef — Molasses & French/ })).toHaveCount(
    0,
  );
  await expect(
    list.getByRole("link", { name: /Two-Tank Reef — Benwood & Elbow/ }).first(),
  ).toBeVisible();

  await page.goto(`${shortHref}?partySize=4`);
  const count = page.getByRole("group", { name: t("party.numberOfDivers") });
  await expect(count).toHaveAttribute("data-hydrated", "true");
  await expect(count.getByRole("status")).toHaveText(t("party.diverCountOption", { count: 3 }));
  await expect(
    page.getByText(t("booking.partyExceedsSeats", { requested: 4, remaining: 3 })),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Diver 4 name" })).toHaveCount(0);
});

test("a party preference pre-fills four people on a boat with room", {
  tag: READ_ONLY,
}, async ({ page }) => {
  const t = diverTranslator("en-US");
  await page.goto("/s/blue-mantis?partySize=4");
  const trip = page
    .locator("form + ul")
    .getByRole("link", { name: /Two-Tank Reef — Benwood & Elbow/ })
    .first();
  await expect(trip).toHaveAttribute("href", /partySize=4/);
  await trip.click();
  const count = page.getByRole("group", { name: t("party.numberOfDivers") });
  await expect(count).toHaveAttribute("data-hydrated", "true");
  await expect(count.getByRole("status")).toHaveText(t("party.diverCountOption", { count: 4 }));
  await expect(page.getByRole("textbox", { name: "Diver 4 name" })).toBeVisible();
});

test("the first schedule control changes only the URL party preference", {
  tag: READ_ONLY,
}, async ({ page }) => {
  const t = diverTranslator("en-US");
  await page.goto("/s/blue-mantis?partySize=3&tripType=fun_dive");
  await expect(page.locator('select[name="tripType"]')).toHaveAttribute("data-hydrated", "true");
  await page.getByRole("combobox", { name: t("schedule.filters.partySize") }).selectOption("4");
  await expect(page).toHaveURL(/partySize=4/);
  await expect(page).toHaveURL(/tripType=fun_dive/);
  await page.reload();
  await expect(page.getByRole("combobox", { name: t("schedule.filters.partySize") })).toHaveValue(
    "4",
  );
});

test("a public schedule row adds its site photo and one fact without another tap target", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/s/blue-mantis");
  const reef = page
    .locator("form + ul")
    .getByRole("listitem")
    .filter({
      has: page.getByRole("heading", { name: "Two-Tank Reef — Molasses & French", exact: true }),
    })
    .first();
  await expect(reef.locator('img[alt=""]')).toHaveCount(1);
  await expect(reef.locator("[data-schedule-fact]")).toHaveCount(1);
  await expect(reef.locator("[data-schedule-fact]")).not.toBeEmpty();
  await expect(reef.getByRole("link")).toHaveCount(1);
});
