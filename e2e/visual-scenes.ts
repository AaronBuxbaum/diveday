import type { Browser, Locator, Page } from "@playwright/test";
import { DIVE_SITE_TEMPLATES } from "../src/content/dive-site-templates";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe } from "./fixtures";
import { choosePartySize } from "./helpers";
import { openTripFromBoard, seededTripId } from "./trip-page-helpers";
import { diverCopy, staffCopy } from "./visual-harness";

export const CATALOG_MAP_SITE_COUNT = DIVE_SITE_TEMPLATES.filter(
  ({ briefing }) => briefing.forecastLatitude != null && briefing.forecastLongitude != null,
).length;

/** Start before navigation or a roster mutation; a saved copy alone is not live trust. */
export async function liveRosterConfirmation(
  page: Page,
  scope?: { tripId: string; checkpoint: string },
  locale = "en-US",
) {
  await page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "POST" &&
      response.status() === 204 &&
      (scope
        ? new URL(response.url()).pathname ===
            `/api/offline-manifests/${scope.tripId}/roster-confirmation` &&
          request.postDataJSON().checkpoint === scope.checkpoint
        : response.url().endsWith("/roster-confirmation"))
    );
  });
  await expect(
    page.getByText(staffTranslator(locale)("manifest.rosterUnconfirmed"), { exact: true }),
  ).toHaveCount(0);
}

export async function expectOverviewMapSites(page: Page, count: number) {
  await expect
    .poll(() =>
      page.locator(".leaflet-container").evaluate((map) => {
        const bounds = map.getBoundingClientRect();
        const targets = [
          ...map.querySelectorAll(".leaflet-site-marker button, button.leaflet-site-cluster"),
        ];
        return {
          sites: targets.reduce(
            (sum, target) =>
              sum + (target.matches(".leaflet-site-cluster") ? Number(target.textContent) : 1),
            0,
          ),
          clipped: targets.flatMap((target) => {
            const rect = target.getBoundingClientRect();
            return rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= bounds.left &&
              rect.top >= bounds.top &&
              rect.right <= bounds.right &&
              rect.bottom <= bounds.bottom
              ? []
              : [target.getAttribute("aria-label")];
          }),
        };
      }),
    )
    .toEqual({ sites: count, clipped: [] });
}

export async function expectPopupInMap(page: Page, popup: Locator) {
  await expect
    .poll(async () => {
      const card = await popup.boundingBox();
      const map = await page.locator(".leaflet-container").boundingBox();
      if (!card || !map) return Number.NEGATIVE_INFINITY;
      return Math.min(
        card.x - map.x,
        card.y - map.y,
        map.x + map.width - card.x - card.width,
        map.y + map.height - card.y - card.height,
      );
    })
    .toBeGreaterThanOrEqual(0);
}

export async function waitForSiteMap(page: Page) {
  // The server heading can precede both lazy imports: pins prove the data effect ran, controls that
  // Leaflet initialized.
  const map = page.locator(".leaflet-container");
  await map.locator(".leaflet-site-marker button, button.leaflet-site-cluster").first().waitFor();
  await map.locator(".leaflet-control-zoom-in").waitFor();
  await map.locator(".leaflet-control-attribution").waitFor();
}

export async function openStandaloneLibraryMapPin(page: Page) {
  const pin = page.locator(".leaflet-site-marker button").first();
  const savedZoom = () =>
    page.evaluate(() => {
      const key = Object.keys(sessionStorage).find(
        (candidate) => candidate.startsWith("diveday:map:") && candidate.endsWith(":library"),
      );
      return key ? Number(JSON.parse(sessionStorage.getItem(key) ?? "null")?.zoom ?? -1) : -1;
    });
  // A group can contain closer subgroups: drill in until each click finishes at a higher zoom.
  for (let level = 0; level < 19; level += 1) {
    if ((await pin.count()) > 0) return pin;
    // -1 before the first drill-in: the untouched overview keeps no camera.
    const previousZoom = await savedZoom();
    if (level > 0) expect(previousZoom).toBeGreaterThanOrEqual(0);
    await page.locator(".leaflet-site-cluster").first().click();
    await expect.poll(savedZoom).toBeGreaterThan(previousZoom);
  }
  throw new Error("No individual library site appeared after drilling into its clusters");
}

export async function waitForSiteLibrary(page: Page) {
  await page.getByRole("heading", { level: 1, name: "Dive sites" }).waitFor();
  // The ledger and its final catalog-count link can finish before the lazy map.
  await page.getByRole("link", { name: "Molasses Reef", exact: true }).waitFor();
  await page
    .getByRole("link", { name: staffCopy("diveSites.list.viewCatalog"), exact: true })
    .waitFor();
  await waitForSiteMap(page);
}

/** The saved-copy line appears only after the ready worker confirms its snapshot. */
export async function waitForReadyPageSaved(page: Page) {
  await expect(
    page.getByRole("button", { name: diverCopy("ready.keptCopy.remove"), exact: true }),
  ).toBeVisible();
}

/** The seeded reef charter, the departure most of the staff tour hangs off. */
export const REEF_TRIP = "Two-Tank Reef — Molasses & French";

/**
 * A departure far enough out for the re-entry offers: `reEntryWindowOpen` closes inside 24 hours,
 * and `REEF_TRIP` sails today.
 */
export const EASING_BACK_TRIP = "Two-Tank Reef — French Reef";

/** The seeded long-range run that only sails with six (src/db/seed/minimum-seats.ts). */
export const MINIMUM_SEATS_TRIP = "Long-Range Day — Duane & Outer Reef";

/**
 * The three cert-gate departures (`src/db/seed/cert-gates.ts`), each refusable for exactly one
 * reason. They sit off the public schedule's first page, so reaching one crawls the staff board.
 */
export const ADVANCED_CHARTER = "Advanced Drift — French Reef Wall";
export const DEEP_CHARTER = "Deep Adventure — USCGC Duane";
export const AOW_COURSE = "Advanced Open Water Diver — two-day course";

/** The demo's first-light boat: 5:30–8:30 AM against a 9:30 AM clock, so it is home. */
export const SAILED_TRIP = "Dawn Two-Tank — Molasses Reef";

/** The seeded reef charter's card on the public schedule; by role, so React's hidden streaming buffer never counts. */
export function publicReefCard(page: Page) {
  return page.getByRole("listitem").filter({ hasText: REEF_TRIP });
}

/** A seat's dispute sheet, reached as an owner does, waiting on its last section's heading. */
export async function openDisputeSheet(page: Page) {
  await page.goto("/shop/blue-mantis/orders?q=Trip+deposit");
  const ledgerRow = page.locator('ul[aria-labelledby^="orders-day-"] > li');
  await ledgerRow.filter({ visible: true }).first().waitFor();
  await ledgerRow.locator('a[href*="/orders/"]').filter({ visible: true }).first().click();
  await page.getByRole("main").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: "Dispute sheet" }).click();
  await page
    .getByRole("heading", { level: 2, name: staffCopy("disputeSheet.activityHeading") })
    .waitFor();
}

/** Open the seeded reef charter's staff record, the way staff reach it. */
export async function openReefTrip(page: Page) {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, REEF_TRIP);
}

/** The demo's first-light boat, the one departure today that has sailed: the Seen group exists only then. */
export async function openSailedTrip(page: Page) {
  // The day's own spine, not the board: the board lists what is still to come.
  await page.goto("/shop/blue-mantis");
  await page.getByRole("link", { name: SAILED_TRIP, exact: true }).first().click();
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
}

/**
 * The departure-log path for the seeded four-dive Deep Diver session, whose roll-call tables reach
 * eight columns. Reached through the course page, which lists its sessions, not the paged board.
 */
export async function deepDiverLogPath(page: Page): Promise<string> {
  await page.goto("/s/blue-mantis/courses/deep-diver");
  const href = await page.locator('#dates a[href*="/trips/"]').first().getAttribute("href");
  const tripId = href?.split("/trips/")[1];
  // A null here would navigate to a 404, and a capture of a 404 is a useless baseline.
  expect(tripId, "the Deep Diver course page lists its seeded session").toBeTruthy();
  return `/shop/blue-mantis/trips/${tripId}/log`;
}

/** The same id, read on a disposable staff context so `page` stays the unauthenticated visitor. */
export async function tripIdWithoutSigningIn(
  browser: Browser,
  workerBaseURL: string,
  storageState: string,
  title: string,
): Promise<string> {
  const context = await browser.newContext({ baseURL: workerBaseURL, storageState });
  try {
    return await seededTripId(makeActivitySafe(await context.newPage()), "blue-mantis", title);
  } finally {
    await context.close();
  }
}

/**
 * Book the seeded reef charter as a fresh visitor and settle on the diver's `/ready?booked=1`. Name
 * and email are fixed per scheme: both render on the page.
 */
export async function bookAVisualRegressionSeat(page: Page, scheme: "light" | "dark") {
  await page.goto("/s/blue-mantis");
  await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill("Visual Regression Diver");
  await page.getByLabel("Email", { exact: true }).fill(`visual-regression-${scheme}@example.com`);
  await page.getByRole("button", { name: /^Book/ }).click();
  await page.getByRole("heading", { name: /You’ve got a seat/ }).waitFor();
  await expect(page).toHaveURL(/\/ready\//);
}

/** A real three-seat booking with companions left unnamed; returns the narrow group door. */
export async function bookUnnamedVisualGroup(page: Page) {
  await page.goto("/s/blue-mantis");
  await publicReefCard(page).getByRole("link", { name: REEF_TRIP }).click();
  await choosePartySize(page, 3);
  await page.getByLabel("Name", { exact: true }).fill("Group Organizer");
  await page.getByLabel("Email", { exact: true }).fill("group-organizer@example.com");
  await page.getByRole("button", { name: "Book 3 seats" }).click();
  await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toBeVisible();
  const share = page.getByTestId("group-share");
  await expect(
    share.getByRole("button", { name: diverCopy("seatClaim.shareGroup") }),
  ).toBeVisible();
  const text = await share.locator("p.font-mono").textContent();
  const path = text?.match(/\/claim\/[^\s/?#]+\/group/)?.[0];
  if (!path) throw new Error("group share path missing");
  return path;
}

export async function rosterConfirmedOnScreen(page: Page) {
  await expect(
    page.getByText(staffCopy("manifest.rosterUnconfirmed"), { exact: true }),
  ).toHaveCount(0);
}
