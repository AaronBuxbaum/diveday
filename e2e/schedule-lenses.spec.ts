import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { expect, READ_ONLY, test } from "./fixtures";

const diver = diverTranslator("en-US");

/**
 * **The storefront's lens rail** — ADR 20260904-reef-all-the-way-down,
 * decision 2 (issue #1162): the shop's own trip tags, as a row
 * of views onto the departures below.
 *
 * READ_ONLY holds throughout: this opens the public schedule and follows links.
 * Nothing here fills a field or submits a form except the shipped filter row,
 * which is a GET.
 */

/** The rail, by its accessible name. `FilterChips` renders it as a `<nav>`. */
const rail = (page: Page) => page.getByRole("navigation", { name: "Trip tags" });

/**
 * The storefront's one card. `getByRole` matches an accessible name by
 * substring, so this finds the card under either eyebrow and the assertions
 * below name the one they expect.
 */
const nextBoat = (page: Page) =>
  page.getByRole("region", { name: diver("schedule.nextWithSpace.eyebrow") });

/**
 * The departures, addressed the way the rest of this suite addresses them — the
 * `ul` immediately after the filter form. The rail sits *above* the form
 * precisely so this locator keeps working.
 */
const list = (page: Page) => page.locator("form + ul");

/**
 * **The filters live behind one quiet "Filter trips" disclosure** (2026-09-17;
 * one row with the chips and the month link since 2026-10-24). The rail at
 * rest is the shop's own lens chips; the trip-type select, the "what can you
 * dive?" select and the two checkboxes are the advanced ask and sit in the
 * form's own panel. A URL that already carries one of
 * those four parameters paints it open, so this opens it only when it is shut.
 *
 * Addressed by `page.locator`, not `getByLabel`/`getByRole`: `e2e/fixtures.ts`
 * filters those three to visible elements, and the point here is the control
 * that is not visible yet.
 */
async function openFilters(page: Page) {
  const tripType = page.locator('select[name="tripType"]');
  // The deterministic signal that change-to-submit is live, waited on before
  // the panel is opened rather than after — it is an attribute, so it does not
  // need the control on screen.
  await expect(tripType).toHaveAttribute("data-hydrated", "true");
  if (!(await tripType.isVisible())) {
    await page.locator('form:has(select[name="tripType"]) button[aria-expanded]').click();
  }
  await expect(page.getByLabel(diver("schedule.filters.tripType"))).toBeVisible();
}

test("a lens narrows the board, and every row left wears its word", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/s/blue-mantis");

  await expect(
    rail(page).getByRole("link", { name: diver("schedule.lenses.all") }),
  ).toHaveAttribute("aria-current", "true");
  // The unfiltered board mixes kinds: the reef charter is what "After dark"
  // must remove.
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).not.toHaveCount(0);
  // Nothing is narrowed yet, and the board's first row is the shop's next boat
  // with space, so no card repeats it above the list (visual review
  // 2026-10-24, B17).
  await expect(nextBoat(page)).toHaveCount(0);

  await rail(page).getByRole("link", { name: "After dark", exact: true }).click();

  await expect(page).toHaveURL(/[?&]lens=after-dark/);
  await expect(rail(page).getByRole("link", { name: "After dark", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    rail(page).getByRole("link", { name: diver("schedule.lenses.all") }),
  ).not.toHaveAttribute("aria-current", "true");

  const rows = list(page).getByRole("listitem");
  await expect(rows).not.toHaveCount(0);
  // Every row left names the word the reader asked for, on its one meta line.
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    await expect(rows.nth(i).getByText("After dark")).toBeVisible();
  }
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).toHaveCount(0);
  // The narrowed board's first row has space too, so no card repeats it
  // (B17). The card's narrowed name, "in this view" (issue #1391), is pinned
  // where a full boat leads a filtered board: next-departure.spec.ts.
  await expect(nextBoat(page)).toHaveCount(0);
});

test("'Every departure' puts the whole board back", { tag: READ_ONLY }, async ({ page }) => {
  await page.goto("/s/blue-mantis?lens=after-dark");
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).toHaveCount(0);

  await rail(page)
    .getByRole("link", { name: diver("schedule.lenses.all") })
    .click();

  await expect(page).not.toHaveURL(/lens=/);
  await expect(
    rail(page).getByRole("link", { name: diver("schedule.lenses.all") }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).not.toHaveCount(0);
});

test("an unknown lens shows the whole board rather than an error", {
  tag: READ_ONLY,
}, async ({ page }) => {
  // A link shared before the shop deleted or renamed a word. Showing everything
  // is the honest answer; falling back to the first lens would narrow the list
  // under a word the diver never asked for.
  await page.goto("/s/blue-mantis?lens=nope");

  await expect(
    rail(page).getByRole("link", { name: diver("schedule.lenses.all") }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }),
  ).not.toHaveCount(0);
});

test("the lens survives a month step and a 'Has space' tap", { tag: READ_ONLY }, async ({
  page,
}) => {
  await page.goto("/s/blue-mantis?lens=after-dark");

  // The filter row is a GET form: without the hidden `lens` input, one tap of
  // "Has space" erases the reader's view with nothing saying why.
  await openFilters(page);
  await page.getByLabel(diver("schedule.filters.partySize")).selectOption("2");
  await expect(page).toHaveURL(/partySize=2/);
  await expect(page).toHaveURL(/[?&]lens=after-dark/);
  await expect(rail(page).getByRole("link", { name: "After dark", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );

  // And the month arrows carry it the same way they carry the filters.
  await page.getByRole("link", { name: diver("schedule.nextMonth") }).click();
  await expect(page).toHaveURL(/month=/);
  await expect(page).toHaveURL(/[?&]lens=after-dark/);
  await expect(rail(page).getByRole("link", { name: "After dark", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

// #4380: the tags remain available while the less common controls are closed.
test("phone lenses stay in one scrolling row with the filters closed", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/s/blue-mantis");
  const toggle = page.getByRole("button", { name: diver("schedule.filters.disclosure") });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(rail(page)).toBeVisible();
  await expect(page.locator('select[name="tripType"]')).toBeHidden();
  const chips = rail(page).getByRole("link");
  const geometry = await chips.evaluateAll((links) => {
    const row = links[0].parentElement;
    const bodyWidth = Math.max(document.body.scrollWidth, document.documentElement.scrollWidth);
    return {
      tops: links.map((link) => link.getBoundingClientRect().top),
      scrollWidth: row?.scrollWidth ?? 0,
      clientWidth: row?.clientWidth ?? 0,
      bodyWidth,
    };
  });
  expect(new Set(geometry.tops).size).toBe(1);
  expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
  expect(geometry.bodyWidth).toBeLessThanOrEqual(390);
  await expect(page.locator('select[name="tripType"]')).toHaveAttribute("data-hydrated", "true");
  const afterDark = rail(page).getByRole("link", { name: "After dark" });
  await afterDark.scrollIntoViewIfNeeded();
  await expect(afterDark).toBeInViewport();
  await afterDark.click();
  await expect(page).toHaveURL(/[?&]lens=after-dark/);
  await expect(afterDark).toHaveAttribute("aria-current", "true");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});
