import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAs, signedInAsOwner, test } from "./fixtures";

const staffCopy = staffTranslator("en-US");

/** Every row of the day ledger: a `<ul>` under each day's `<h2>`, which owns the date. */
const ledgerRows = (page: Page) =>
  page.locator('ul[aria-labelledby^="orders-day-"] > li').filter({ visible: true });

/** Each day group's heading, in ledger order — newest day first. */
const dayHeadings = (page: Page) => page.locator('h2[id^="orders-day-"]');

/** The toolbar's filtered total; "entries", because the ledger lists seat payments beside orders. */
const orderCount = (page: Page) => page.getByText(/^\d+ entr(?:y|ies)$/);

// The demo's orders carry fabricated Stripe ids, so Refresh/Void/Refund are disabled with a reason.

test.describe("demo billing history", () => {
  signedInAsOwner();

  test("a paid demo order's refund control is disabled with a reason", { tag: READ_ONLY }, async ({
    page,
  }) => {
    // The diver record holds no refund: money out is the Orders ledger's act.
    await page.goto("/shop/blue-mantis/divers");
    await page
      .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
      .fill("Grace Halloran");
    await page.getByRole("link", { name: "Grace Halloran", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Grace Halloran" }).waitFor();
    await expect(page.getByRole("button", { name: "Refund" })).toHaveCount(0);

    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await ledgerRows(page).first().getByRole("link").first().click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}/);
    const orderRefund = page.getByRole("button", { name: /Refund|Void|Refresh/ }).first();
    await expect(orderRefund).toBeDisabled();
    await expect(page.getByText(staffCopy("orders.detail.demoRefundHint")).first()).toBeVisible();
  });

  test("an order opened from the index says when it was raised and offers both ways back", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    // The date is the group's: today's heading wears it after a "Today · " prefix.
    const heading = ((await dayHeadings(page).first().textContent()) ?? "").trim();
    const rowDate = (heading.split("·").pop() ?? "").trim();
    await ledgerRows(page).first().getByRole("link").first().click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}/);

    await expect(page.getByText(`Raised ${rowDate}`)).toBeVisible();
    await expect(page.getByText(/Raised .+ · by .+/)).toBeVisible();

    await expect(
      page.getByRole("link", { name: staffCopy("orders.detail.diverRecord") }),
    ).toBeVisible();
    await page.getByRole("main").getByRole("link", { name: "Orders", exact: true }).click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/orders$/);
  });

  test("a deposit order names its departure and links to it", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/orders?q=Trip+deposit");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await ledgerRows(page).first().getByRole("link").first().click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}/);
    await expect(page.getByText(/^Linked to .+’s booking on .+ \(.+\)\./)).toBeVisible();
    await page.getByRole("link", { name: staffCopy("orders.index.openFilteredTrip") }).click();
    await page.waitForURL(/\/trips\/[0-9a-f-]{36}/);
  });

  test("downloads the filtered orders as one CSV", { tag: READ_ONLY }, async ({
    page,
    request,
  }) => {
    await page.goto("/shop/blue-mantis/orders?range=all&status=paid");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    const link = page.getByRole("link", { name: staffCopy("orders.index.downloadCsv") });
    await expect(link).toHaveAttribute("href", /\/orders\/download\?.*status=paid/);
    const downloadPromise = page.waitForEvent("download");
    await link.click();
    expect((await downloadPromise).suggestedFilename()).toMatch(
      /^diveday-orders-blue-mantis-\d{4}-\d{2}-\d{2}\.csv$/,
    );

    const response = await request.get("/shop/blue-mantis/orders/download?range=all&status=paid");
    expect(response.status()).toBe(200);
    const [header, ...rows] = (await response.text()).trimEnd().split("\r\n");
    expect(header).toBe(
      "Order,Raised,Diver,Departure,Departure date,Status,Paid on,Method,Line kind,Line,Quantity,Line amount,Order total,Tax,Paid,Refunded,Currency",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.includes(",paid,"))).toBe(true);
  });

  test("the order index pages instead of rendering every order", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();

    const rows = ledgerRows(page);
    await expect(rows.first()).toBeVisible();
    const firstPageCount = await rows.count();
    expect(firstPageCount).toBeLessThanOrEqual(50);
    // By destination: an order id is unique where a diver-and-amount label need not be.
    const firstOrder = rows.first().getByRole("link").first();
    const firstHref = await firstOrder.getAttribute("href");
    if (!firstHref) {
      throw new Error("First order row is missing its destination.");
    }

    await expect(orderCount(page)).toBeVisible();
    const pager = page.getByRole("navigation", { name: staffCopy("shared.pager.label") });
    await expect(pager).toBeVisible();
    await expect(pager).toContainText(/Page 1 of \d+/);

    await pager.getByRole("link", { name: staffCopy("shared.pager.next") }).click();
    await page.waitForURL(/[?&]page=2/);
    await expect(
      page.getByRole("navigation", { name: staffCopy("shared.pager.label") }),
    ).toContainText("Page 2 of");
    await expect(rows.first().getByRole("link").first()).not.toHaveAttribute("href", firstHref);

    await page
      .getByRole("navigation", { name: staffCopy("shared.pager.label") })
      .getByRole("link", { name: staffCopy("shared.pager.previous") })
      .click();
    await expect(rows.first().getByRole("link").first()).toHaveAttribute("href", firstHref);
  });

  test("the index opens on a safe default range with an explicit all-orders option", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    // The select is the submit, so wait until the handler is live.
    await page.locator('#orders-search[data-hydrated="true"]').waitFor();
    const range = page.getByLabel(staffCopy("orders.index.filters.rangeLabel"));
    await expect(range).toHaveValue("recent");

    const windowed = await ledgerRows(page).count();
    const windowedTotal = await orderCount(page).textContent();

    await range.selectOption("all");
    await expect(page).toHaveURL(/range=all/);
    await expect(page.getByLabel(staffCopy("orders.index.filters.rangeLabel"))).toHaveValue("all");
    // A different total, or the test would pass on a page that ignores `?range=`.
    const allTotal = await orderCount(page).textContent();
    expect(allTotal).not.toBe(windowedTotal);
    expect(await ledgerRows(page).count()).toBeGreaterThanOrEqual(windowed);

    await page.getByLabel(staffCopy("orders.index.filters.rangeLabel")).selectOption("recent");
    await expect(page).toHaveURL(/range=recent/);
    await expect(page.getByLabel(staffCopy("orders.index.filters.rangeLabel"))).toHaveValue(
      "recent",
    );
  });

  // The day header owns the date, so no row under it may print one (20260827-clearwater-surface-language).
  test("no row repeats its day group's date", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await expect(ledgerRows(page).first()).toBeVisible();

    const heading = ((await dayHeadings(page).first().textContent()) ?? "").trim();
    const date = (heading.split("·").pop() ?? "").trim();
    expect(date).not.toBe("");

    await expect(dayHeadings(page).first()).toContainText(date);
    const firstDayRows = page.locator('ul[aria-labelledby^="orders-day-"]').first().locator("> li");
    // An empty group would pass the loop without reading a row.
    await expect(firstDayRows.filter({ visible: true })).not.toHaveCount(0);
    for (const row of await firstDayRows.filter({ visible: true }).all()) {
      await expect(row).not.toContainText(date);
    }
  });

  // Cash and the card machine never touch Stripe. Asserted, not pressed: other specs read the seeded open invoice.
  test("an open demo order records cash and the card machine; only Stripe actions are disabled", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders?status=open&range=all");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await ledgerRows(page)
      .filter({ has: page.getByText("Open", { exact: true }) })
      .first()
      .getByRole("link")
      .first()
      .click();
    await page.getByRole("link", { name: staffCopy("orders.detail.diverRecord") }).waitFor();
    await expect(page.getByRole("button", { name: "Cash", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Card machine", exact: true })).toBeEnabled();
    await expect(
      page.getByText(staffCopy("orders.detail.recordPayment.roomCharge"), { exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: staffCopy("orders.detail.more"), exact: true }).click();
    await expect(
      page.getByRole("button", { name: staffCopy("orders.detail.refreshStatus") }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: staffCopy("orders.detail.voidOrder") }),
    ).toBeDisabled();
    await expect(page.getByText(staffCopy("orders.detail.demoActionHint"))).toBeVisible();
  });

  test("an exceptional status wears the row's one pill", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders?status=open&range=all");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();

    const row = ledgerRows(page)
      // The canonical status word; `exact` because "Open" is a substring of half the words here.
      .filter({ has: page.getByText("Open", { exact: true }) })
      .first();
    await expect(row).toBeVisible();
    // `Badge` is the page's only pill.
    await expect(row.locator("span.rounded-full")).toHaveCount(1);
  });

  test("a diver filter survives applying another filter, and says whose orders these are", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/divers");
    await page
      .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
      .fill("Grace Halloran");
    await page.getByRole("link", { name: "Grace Halloran", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Grace Halloran" }).waitFor();
    const personId = new URL(page.url()).pathname.split("/").pop() ?? "";

    await page.goto(`/shop/blue-mantis/orders?personId=${personId}&range=all`);
    await expect(
      page.getByText(staffCopy("orders.index.filteredByDiver", { name: "Grace Halloran" }), {
        exact: true,
      }),
    ).toBeVisible();

    await page.locator('#orders-search[data-hydrated="true"]').waitFor();
    await page.getByLabel(staffCopy("orders.index.filters.statusLabel")).selectOption("void");
    await expect(page).toHaveURL(new RegExp(`personId=${personId}`));

    // Grace has no voided orders: the empty-result case must still say whose orders these are.
    await expect(
      page.getByText(staffCopy("orders.index.filteredByDiver", { name: "Grace Halloran" }), {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText(staffCopy("orders.index.emptyFiltered"))).toBeVisible();
  });

  /** A filter has to survive paging, or page 2 quietly shows the unfiltered set. */
  test("paging keeps the active filter", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders?status=paid");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    const pager = page.getByRole("navigation", { name: staffCopy("shared.pager.label") });
    // The paid slice is far past one page, so a missing pager is the regression.
    await expect(pager.first()).toBeVisible();
    await pager.getByRole("link", { name: staffCopy("shared.pager.next") }).click();
    await page.waitForURL(/status=paid/);
    await expect(page).toHaveURL(/page=2/);
    // A settled order carries no pill, so "every row is paid" reads as "no row wears one".
    const rows = ledgerRows(page);
    await expect(rows.first()).toBeVisible();
    await expect(rows.locator("span.rounded-full")).toHaveCount(0);
  });
});

// The demo has no Stripe account (the day-one shop), so the add panel refuses legibly and no link leads into it.
test.describe("no connected payment account", () => {
  signedInAsOwner();

  test("the orders index offers neither a dead New order nor a setup ask on the demo", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();

    await expect(page.getByRole("link", { name: staffCopy("orders.index.newOrder") })).toHaveCount(
      0,
    );
    await expect(page.getByText(staffCopy("orders.index.setupCard.title"))).toHaveCount(0);
  });

  test("asking for the add panel anyway keeps it shut and says why", { tag: READ_ONLY }, async ({
    page,
  }) => {
    // Hiding the link is a courtesy; the index is the gate.
    await page.goto("/shop/blue-mantis/orders?add=1");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await expect(page.getByText(/Payments aren’t connected yet/i).first()).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: staffCopy("orders.index.newOrder") }),
    ).toHaveCount(0);
  });

  test("asking for it with a diver in hand keeps that diver's orders and says why", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/divers");
    await page
      .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
      .fill("Grace Halloran");
    await page.getByRole("link", { name: "Grace Halloran", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Grace Halloran" }).waitFor();
    const personId = new URL(page.url()).pathname.split("/").pop() ?? "";
    expect(personId).not.toBe("");

    // "New invoice", with no plus: "+ New invoice" matched nothing and could not fail.
    await expect(
      page.getByRole("link", { name: staffCopy("divers.story.newInvoice") }),
    ).toHaveCount(0);

    await page.goto(`/shop/blue-mantis/orders?add=1&personId=${personId}`);
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await expect(page.getByText(/Payments aren’t connected yet/i).first()).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: staffCopy("orders.index.newOrder") }),
    ).toHaveCount(0);
  });
});

// The daily crew reads the ledger but gets no file, as with Reports' CSV.
test.describe("the orders download, for the daily crew", () => {
  signedInAs("captain");

  test("is refused, and not offered", { tag: READ_ONLY }, async ({ page, request }) => {
    const response = await request.get("/shop/blue-mantis/orders/download?range=all");
    expect(response.status()).toBe(403);
    await page.goto("/shop/blue-mantis/orders");
    await page.getByRole("heading", { level: 1, name: "Money" }).waitFor();
    await expect(
      page.getByRole("link", { name: staffCopy("orders.index.downloadCsv") }),
    ).toHaveCount(0);
  });
});
