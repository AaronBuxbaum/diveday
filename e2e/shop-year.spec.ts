import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";

const staff = staffTranslator("en-US");

/**
 * **The shop's year**: Reports
 * gains a second reading of itself, and the card leaves the shop as one image.
 * Read-only, on the shared blue-mantis fixture.
 */

test.describe("the year on Reports", () => {
  signedInAsOwner();

  test("an owner reads the year beside the month", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/reports");
    await expect(page.getByRole("heading", { level: 1, name: "Money" })).toBeVisible();

    await page.getByRole("link", { name: staff("reports.year.thisYear"), exact: true }).click();
    // The destination's own render first, then the URL: a client navigation
    // resolves the two in that order, and waiting on the URL alone times out
    // on a loaded box while the page it names is already on its way.
    await expect(page.getByRole("heading", { level: 1, name: "Money" })).toBeVisible();
    await expect(page).toHaveURL(/reports\?range=year/);
    // The sentence the year says, then the four figures under the strip.
    await expect(page.getByText(/\d+ divers?, \d+ boats? out, \d+ sites?\./)).toBeVisible();
    const figures = page.getByRole("region", { name: staff("reports.year.numbersLabel") });
    await expect(
      figures.getByText(staff("reports.year.figures.diversLabel"), { exact: true }),
    ).toBeVisible();
    await expect(
      figures.getByText(staff("reports.year.figures.boatsLabel"), { exact: true }),
    ).toBeVisible();
    await expect(
      figures.getByText(staff("reports.year.figures.busiestLabel"), { exact: true }),
    ).toBeVisible();
    await expect(
      figures.getByText(staff("reports.year.figures.quietestLabel"), { exact: true }),
    ).toBeVisible();
    // **Divers are people** (issue #2663): the Divers figure and the sentence
    // read one count of different people, the count the home's season line uses.
    const sentence = await page.getByText(/[\d,]+ divers?, \d+ boats? out/).textContent();
    const sentenceDivers = (sentence?.match(/^([\d,]+) divers?/)?.[1] ?? "").replaceAll(",", "");
    expect(sentenceDivers).not.toBe("");
    const figure = await figures
      .getByRole("definition")
      .first()
      .locator("span")
      .first()
      .textContent();
    expect(figure?.replaceAll(",", "")).toBe(sentenceDivers);

    // **The year's money is its own row** (fourth UX review, item 25): net
    // revenue, tax and tips for the owner, apart from the four figures, which
    // stay the card's (divers, boats and sites, never money). The export menu downloads the year on screen.
    await expect(figures.getByText(staff("reports.metrics.revenueLabel"))).toHaveCount(0);
    const money = page.getByRole("region", { name: staff("reports.year.money.label") });
    await expect(money.getByText(staff("reports.year.money.taxLabel"))).toBeVisible();
    await page.getByRole("button", { name: staff("reports.export"), exact: true }).click();
    await expect(page.getByRole("link", { name: staff("reports.downloadCsv") })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/reports/download?year=2026",
    );
  });

  test("the month page is one tap back", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/reports?range=year&year=2025");
    const months = page.getByRole("navigation", { name: staff("reports.chooseMonth") });
    await expect(months.getByRole("link", { name: "Jan", exact: true })).toBeVisible();
    await expect(months.getByRole("link", { name: "Dec", exact: true })).toBeVisible();
    await page.getByRole("link", { name: staff("reports.year.thisMonth"), exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Money" })).toBeVisible();
    await expect(page.getByRole("region", { name: staff("reports.numbersLabel") })).toBeVisible();
    // The month's days as one strip above its figures (issue #2664).
    await expect(
      page.getByRole("region", { name: staff("reports.monthStripLabel") }),
    ).toBeVisible();
  });

  test("an empty early month keeps its full calendar", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/reports?month=2025-01");
    await expect(page).toHaveURL(/month=2025-01/);
    const calendar = page.getByRole("region", { name: staff("reports.monthStripLabel") });
    await expect(calendar).toBeVisible();
    await expect(calendar.locator("span[title]")).toHaveCount(31);
  });

  test("the card is an image the year page hands over", { tag: READ_ONLY }, async ({
    page,
    request,
  }) => {
    await page.goto("/shop/blue-mantis/reports?range=year");
    const card = page.getByRole("link", { name: staff("reports.year.printCard") });
    await expect(card).toBeVisible();
    const href = await card.getAttribute("href");
    expect(href).toBe("/shop/blue-mantis/reports/card?year=2026");
    const response = await request.get(href ?? "");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/png");
  });
});

test.describe("phone year controls", () => {
  signedInAsOwner();
  test("phone month-chip focus has room inside its scrolling row", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/shop/blue-mantis/reports?range=year&year=2025");
    const january = page
      .getByRole("navigation", { name: staff("reports.chooseMonth") })
      .getByRole("link", { name: "Jan", exact: true });
    await january.focus();
    const room = await january.evaluate((element) => {
      const row = element.closest("ul");
      if (!row) throw new Error("Month chip scrolling row missing");
      const rect = element.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const style = getComputedStyle(element);
      const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
      return { above: rect.top - bounds.top, below: bounds.bottom - rect.bottom, reach };
    });
    expect(room.above).toBeGreaterThanOrEqual(room.reach);
    expect(room.below).toBeGreaterThanOrEqual(room.reach);
  });
});
