import type { Locator, Page } from "@playwright/test";
import { CAPTAIN_NAME } from "../src/db/seed/cast";
import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { staffTranslator } from "../src/i18n/staff-messages";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "../src/lib/boarding/offline-manifests";
import {
  manifestRow,
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openManifestPerson,
  openOnThisPhone,
  personPanel,
} from "./deck-helpers";
import { deckReceipt } from "./deck-receipt";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";
import {
  IDENTITY_ROUTE,
  rewriteSavedOfflineRecord,
  savedOfflineRecordFor,
} from "./visual-offline-record";

const SIT_OUT_NOTE = "Guest asked to sit out before departure.";

const staff = staffTranslator("en-US");

signedInAsOwner();

async function recordDeckPerson(page: Page, name: string) {
  await openDeckPerson(page, name);
  await page
    .getByRole("button", { name: staff("manifest.deck.record", { name }), exact: true })
    .click();
  const receipt = page.locator("[data-deck-receipt]");
  await expect(deckReceipt(page, name)).toBeVisible();
  await expect(
    receipt.getByText(staff("manifest.deck.savedAboard"), { exact: true }),
  ).toBeVisible();
}

async function savedPersonDetails(page: Page, name: string) {
  await openDeckPerson(page, name);
  await page.getByRole("button", { name: staff("manifest.deck.exception"), exact: true }).click();
  return page
    .locator("li[id^='offline-roll-call-'], #offline-crew-roll-call > li")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });
}

async function markNotBackAboard(page: Page, row: Locator) {
  await row
    .getByText(staff("shared.offlineManifest.single.exceptionSummaryAfterDive"), { exact: true })
    .click();
  await row
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.markNotBackAboard"),
      exact: true,
    })
    .click();
  await expect(page.locator("[data-deck-receipt]")).toContainText(
    staff("manifest.deck.savedMissing"),
  );
  await expect(
    page.getByRole("status").filter({ hasText: "when you’re back in service" }),
  ).toBeVisible();
}

async function deckPeople(page: Page, role: "guest" | "crew") {
  await page.getByRole("button", { name: staff("manifest.deck.find"), exact: true }).click();
  return page
    .locator('[data-deck-screen="find"] li')
    .filter({ hasText: staff(`manifest.deck.${role}`) })
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? ""));
}

async function openDeckAttention(page: Page) {
  await page.getByRole("button", { name: staff("manifest.deck.attention"), exact: true }).click();
  await expect(page.locator('[data-deck-screen="attention"]')).toBeVisible();
}

// The manifest page primes the offline shell in the background — no tap
// required. Wait for that to land before cutting the network. Polled from
// the page's main world (not waitForFunction's utility world, where the
// worker's state and cache state can lag) so both readiness signals are read
// atomically.
//
// The worker *activated*, not this page *controlled*: a page whose own
// navigation was in flight when the worker activated is never claimed, and
// waiting on its controller then waits forever (visual run 36103429213; see
// `settleOfflineShellWorker` in visual-harness.ts). Every caller proves the shell
// with a fresh navigation — a reload, a goto — which an activated worker
// controls from its first byte, so that is the state worth waiting for.
async function waitForShellPrimed(page: Page) {
  // The worker is a build output (scripts/build-service-worker.mjs), not a
  // committed file — `public/manifest-sw.js` is gitignored. When it is absent
  // registration fails silently and the poll below can only report
  // "Received: false" after an 8s timeout, five times over, naming nothing.
  // That is exactly how this landed on CI: `public/` is served off the
  // filesystem and `next build` never copies it into `.next/`, so the job that
  // restored the build artifact into a fresh checkout had no worker to serve.
  // One request, up front, so the cause is in the failure message.
  const workerResponse = await page.request.get(new URL("/manifest-sw.js", page.url()).toString());
  expect(
    workerResponse.status(),
    "/manifest-sw.js is not being served — it is generated and gitignored, so run `pnpm build:sw`",
  ).toBe(200);

  await expect
    .poll(() =>
      page.evaluate(async (version) => {
        const registration = await navigator.serviceWorker.getRegistration("/manifest-sw.js");
        const base = `diveday-offline-manifest-shell-${version}`;
        // Production names the cache by build too (`-<build id>`).
        const name = (await caches.keys()).find((k) => k === base || k.startsWith(`${base}-`));
        const cache = name ? await caches.open(name) : null;
        return (
          registration?.active?.state === "activated" &&
          cache !== null &&
          (await cache.match("/offline-manifest")) !== undefined
        );
      }, OFFLINE_MANIFEST_SHELL_VERSION),
    )
    .toBe(true);
}

// story: ROLL-01
test("live manifest retains blocked divers and records an explicit not-boarded result", async ({
  page,
}) => {
  test.setTimeout(45_000); // Named-person lookup, a note, two checkpoints and two confirmed statements.
  await page.goto(`/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest`);
  await expect(
    page
      .locator("#deck-flow h1")
      .getByRole("button", { name: staff("manifest.deck.home"), exact: true }),
  ).toBeVisible();
  let priyaRow = await manifestRow(page, "Priya Sharma");
  await expect(
    priyaRow.getByRole("button", {
      name: staff("shared.offlineManifest.single.markBoarded"),
      exact: true,
    }),
  ).toHaveCount(0);
  await openDeckPerson(page, "Tom Okafor");
  await expect(
    page.getByRole("button", { name: staff("manifest.deck.record", { name: "Tom Okafor" }) }),
  ).toBeVisible();
  await openDeckDetails(page);
  await page
    .getByRole("link", { name: "After dive 1", exact: true })
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/checkpoint=after_dive_1/);
  await openDeckDetails(page);
  await openDeckPerson(page, "Priya Sharma");
  await expect(
    page.getByRole("button", { name: staff("manifest.deck.record", { name: "Priya Sharma" }) }),
  ).toBeVisible();
  await openDeckDetails(page);
  await page
    .getByRole("link", { name: staff("shared.rollCallCheckpoint.departure"), exact: true })
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/checkpoint=departure/);
  await openDeckDetails(page);
  priyaRow = await manifestRow(page, "Priya Sharma");
  await openManifestPerson(priyaRow);
  await personPanel(page).getByLabel(staff("trips.roster.addNoteLabel")).fill(SIT_OUT_NOTE);
  const manifestUrl = page.url();
  await personPanel(page)
    .getByRole("button", { name: staff("trips.roster.addPrivateNote") })
    .click();
  await expect(personPanel(page).getByText(SIT_OUT_NOTE)).toBeVisible();
  await expect(page).toHaveURL(manifestUrl);
  await personPanel(page)
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.markNotBoarded"),
      exact: true,
    })
    .click();
  const receipt = page.locator("[data-deck-receipt]");
  await expect(deckReceipt(page, "Priya Sharma")).toBeVisible();
  await expect(
    receipt.getByText(staff("manifest.deck.savedAshore"), { exact: true }),
  ).toBeVisible();
  await expect(
    receipt.getByRole("button", { name: staff("manifest.deck.undo", { name: "Priya Sharma" }) }),
  ).toBeVisible();
  const tomRow = await manifestRow(page, "Tom Okafor");
  await openManifestPerson(tomRow);
  await personPanel(page)
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.markNotBoarded"),
      exact: true,
    })
    .click();
  await expect(deckReceipt(page, "Tom Okafor")).toBeVisible();
  await expect(
    receipt.getByText(staff("manifest.deck.savedAshore"), { exact: true }),
  ).toBeVisible();
});

// story: ROLL-02
test("captain saves the full checkpoint manifest, reloads it offline, and records roll call", async ({
  page,
  context,
}) => {
  // This journey exercises the device copy; the booking smoke covers board navigation.
  await page.goto(`/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest`);
  await expect(
    page
      .locator("#deck-flow h1")
      .getByRole("button", { name: staff("manifest.deck.home"), exact: true }),
  ).toBeVisible();

  // The device copy now saves itself automatically once the page has signal —
  // no tap required. Wait for that to land (the offline link only appears
  // once a snapshot exists) before opening it.
  await offlineCopySaved(page);
  // "Refresh now" stays as the one manual control, for a captain who wants a
  // fresh snapshot immediately rather than wait on the automatic pass.
  await openOnThisPhone(page);
  await page
    .getByRole("button", { name: staff("shared.offlineManifest.shellVersion.refreshButton") })
    .click();
  // Settled: the button is back from "Refreshing…" and the freshness pill is
  // green. There is deliberately no sentence restating that — the pills and the
  // "Saved … · 0 waiting to send" line already say it, and the card used to
  // carry all three at once (see OfflineManifestManager).
  await expect(
    page.getByRole("button", { name: staff("shared.offlineManifest.shellVersion.refreshButton") }),
  ).toBeVisible();
  await expect(
    page.getByText(staff("trips.offlineManifestManager.freshnessCurrent")),
  ).toBeVisible();
  await page
    .getByRole("link", { name: staff("trips.offlineManifestManager.openOfflineRollCall") })
    .click();
  await openDeckDetails(page);
  await expect(
    page.getByText(staff("shared.offlineManifest.single.eyebrow"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "After dive 1" })).toBeVisible();

  // Only an *activated* worker catches the reload below. Neither the pill nor
  // the shell having rendered says its install has finished — under load the
  // reload otherwise reaches the network and fails ERR_INTERNET_DISCONNECTED.
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.reload();
  // Offline reload serves the device copy; its header says so (B51, review
  // dde-b 1), and the banner says how old it is.
  await openDeckDetails(page);
  await expect(page.getByText(staff("shared.connectivity.offlineWithCopy"))).toBeVisible();
  await page.getByRole("button", { name: "After dive 1" }).click();
  await openDeckDetails(page);
  const diverRow = await savedPersonDetails(page, "Diego Alvarez");
  await expect(
    diverRow.getByRole("button", { name: staff("shared.offlineManifest.single.markNotBoarded") }),
  ).toHaveCount(0);
  await markNotBackAboard(page, diverRow);
});

// story: ROLL-02
test("roll call marked offline warns until the phone is back, then reconciles", async ({
  page,
  context,
}) => {
  await page.goto(`/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest`);
  await offlineCopySaved(page);
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.goto(`/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`);
  await openDeckDetails(page);
  await markNotBackAboard(page, await savedPersonDetails(page, "Diego Alvarez"));

  // Crew use their own named record; a diver result never counts a captain.
  await recordDeckPerson(page, CAPTAIN_NAME);
  await expect(
    page.getByRole("status").filter({ hasText: "when you’re back in service" }),
  ).toBeVisible();
  await page.getByRole("button", { name: staff("manifest.deck.home"), exact: true }).click();
  const expiryWarning = staff("shared.offlineManifest.reconcile.pendingExpiryWarning");
  const tripWarning = page.getByRole("status").filter({ hasText: expiryWarning });
  await expect(tripWarning).toBeVisible();
  await expect(tripWarning).toHaveAttribute("aria-live", "polite");

  await page.goto("/offline-manifest");
  await expect(
    page.getByRole("heading", { name: staff("shared.offlineManifest.list.headingWithTrips") }),
  ).toBeVisible();
  const listWarning = page.getByRole("status").filter({ hasText: expiryWarning });
  await expect(listWarning).toBeVisible();
  await expect(listWarning).toHaveAttribute("aria-live", "polite");
  await expect(
    page.getByText(staff("shared.offlineManifest.list.freshnessAllCurrent"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("All up to date.", { exact: true })).toHaveCount(0);
  await page.goto(`/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`);
  await expect(page.getByRole("status").filter({ hasText: expiryWarning })).toBeVisible();
  await context.setOffline(false);
  await expect(
    page
      .locator('[data-deck-screen] > [role="status"]')
      .getByText(staff("shared.offlineManifest.reconcile.allCaughtUp"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: expiryWarning })).toHaveCount(0);
  const crewRow = await savedPersonDetails(page, CAPTAIN_NAME);
  await expect(
    crewRow.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel"), exact: true }),
  ).toBeVisible();
});

test("a verified different shop does not show another shop’s pending warning", async ({ page }) => {
  const tripId = await savedOfflineRecordFor(page);
  await rewriteSavedOfflineRecord(page, tripId, {
    shop: { slug: "synthetic-other-shop", name: "Synthetic Other Shop" },
    pendingRollCalls: 1,
  });
  // The helper holds tenant verification unavailable, so the offline copy is
  // initially visible. Restore verification and let the real signed-in shop
  // be the authority for whether that copy can be displayed.
  await page.goto(`/offline-manifest?trip=${tripId}`);
  const warning = page.getByRole("status").filter({
    hasText: staff("shared.offlineManifest.reconcile.pendingExpiryWarning"),
  });
  await expect(warning).toBeVisible();
  await page.unroute(IDENTITY_ROUTE);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByRole("heading", {
      name: staff("shared.offlineManifest.single.removedOtherShopHeading"),
    }),
  ).toBeVisible();
  await expect(warning).toHaveCount(0);
  await expect(page.getByText("Synthetic Other Shop")).toHaveCount(0);
});

// story: ROLL-04
test("a checkpoint with every diver counted stays open until the crew are called too", async ({
  page,
}) => {
  test.setTimeout(90_000); // Every named guest/crew record, two missing statements, a correction and a report.
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Afternoon Two-Tank — French Reef");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await page.getByRole("link", { name: "After dive 1", exact: true }).click();
  await expect(page).toHaveURL(/checkpoint=after_dive_1/);

  const guests = await deckPeople(page, "guest");
  const crew = await deckPeople(page, "crew");
  expect(guests.length).toBeGreaterThan(0);
  expect(crew.length).toBeGreaterThan(0);
  for (const name of guests) await recordDeckPerson(page, name);
  await expect(
    page.getByText(
      staff("manifest.deck.progress", { count: guests.length, total: guests.length + crew.length }),
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: staff("manifest.deck.home"), exact: true }).click();
  await expect(page.getByText(staff("manifest.deck.complete"), { exact: true })).toHaveCount(0);

  for (const name of crew) await recordDeckPerson(page, name);
  await page.getByRole("button", { name: staff("manifest.deck.home"), exact: true }).click();
  await expect(page.getByText(staff("manifest.deck.complete"), { exact: true })).toBeVisible();

  const firstName = guests[0];
  const firstDiverRow = await manifestRow(page, firstName);
  await openManifestPerson(firstDiverRow);
  const observation = "Surfaced 200 m north, picked up by Reef Runner at 14:31.";
  await personPanel(page)
    .getByRole("textbox", { name: staff("manifest.rollCallNoteLabel") })
    .first()
    .fill(observation);
  await personPanel(page)
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.markNotBackAboard"),
      exact: true,
    })
    .click();
  await expect(page.locator("[data-deck-receipt]")).toContainText(
    staff("manifest.deck.savedMissing"),
  );
  // A serious result persists in attention and names its person.
  await openDeckAttention(page);
  const progressPanel = page.locator('section[aria-labelledby="roll-call-progress-heading"]');
  await expect(progressPanel.getByText(/1 person is not back aboard/)).toBeVisible();
  const missingList = progressPanel.getByRole("list", {
    name: staff("manifest.notBackAboardListLabel"),
  });
  // Each name opens that person on the roll call, row open (`DeckPersonChip`).
  await expect(missingList.getByRole("button")).toHaveCount(1);
  await expect(missingList.getByRole("button", { name: firstName, exact: true })).toBeVisible();

  await openManifestPerson(await manifestRow(page, firstName));
  const firstDiverDialog = personPanel(page);
  const startMissingReport = firstDiverDialog.getByRole("button", {
    name: /^Start a missing diver report — /,
  });
  await expect(startMissingReport).toBeVisible();
  await expect(firstDiverDialog.getByText(observation, { exact: true }).first()).toBeVisible();
  // Withdraw the diver statement, then record a crew emergency while the guest remains uncalled.
  await firstDiverDialog
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.notBackAboardActive"),
      exact: true,
    })
    .click();
  await expect(page.locator('[data-deck-screen="person"]')).toBeVisible();
  await expect(startMissingReport).toHaveCount(0);
  await openDeckPerson(page, crew[0]);
  await page.getByRole("button", { name: staff("manifest.deck.exception"), exact: true }).click();
  await openManifestPerson(personPanel(page));
  await personPanel(page)
    .getByRole("button", {
      name: staff("shared.offlineManifest.single.markNotBackAboard"),
      exact: true,
    })
    .click();
  await expect(page.locator("[data-deck-receipt]")).toContainText(
    staff("manifest.deck.savedMissing"),
  );
  await openDeckAttention(page);
  const awaitingEntry = progressPanel
    .locator("dl > div")
    .filter({ hasText: staff("shared.offlineManifest.single.statsAwaiting") });
  await expect(progressPanel.getByText(/1 crew member is not back aboard/)).toBeVisible();
  await expect(awaitingEntry).toContainText("1");
  await expect(page.getByText(staff("manifest.deck.complete"), { exact: true })).toHaveCount(0);

  await openDeckPerson(page, crew[0]);
  await page.getByRole("button", { name: staff("manifest.deck.exception"), exact: true }).click();
  await openManifestPerson(personPanel(page));
  await personPanel(page)
    .getByRole("button", { name: /^Start a missing diver report — / })
    .click();
  await expect(page).toHaveURL(
    /\/incidents\/[0-9a-f-]{36}\?from=manifest&checkpoint=after_dive_\d+$/,
  );
  await page.getByRole("link", { name: staff("incidents.missingDiver.backToManifest") }).click();
  await expect(page).toHaveURL(/\/manifest\?checkpoint=after_dive_\d+$/);
});

test("the active checkpoint stays visible while selecting named Deck people", async ({ page }) => {
  // The individual Deck keeps checkpoint and progress visible while the captain navigates names.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`);
  for (const name of ["Tom Okafor", "Lena Fischer", "Diego Alvarez"]) {
    await openDeckPerson(page, name);
    await expect(
      page
        .locator('[data-deck-screen="person"]')
        .getByRole("link", { name: "After dive 1", exact: true }),
    ).toBeInViewport();
    await expect(page.getByText(/^0 of \d+ people accounted for$/)).toBeInViewport();
    await expect(
      page.getByRole("button", { name: staff("manifest.deck.record", { name }), exact: true }),
    ).toBeInViewport();
  }
});

// story: ROLL-01
test("resolving a blocker from the manifest lands on that diver, under the blocked filter", async ({
  page,
}) => {
  // Board → trip → Roll call → resolve-link navigation: four loads on the
  // 15s single-load default, still read-only.
  test.setTimeout(30_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  // Blockers and their one fix moved into the person's own panel (ADR
  // 20260827-the-departure-is-two-working-surfaces, decision 2 — clearing a
  // blocker is ashore work, not something the rail needs standing on the row).
  const blockedRow = await manifestRow(page, "Priya Sharma");
  await openManifestPerson(blockedRow);
  const resolve = personPanel(page).getByRole("link", { name: /Resolve/i });
  await expect(resolve).toBeVisible();
  const href = await resolve.getAttribute("href");
  const bookingAnchor = href?.split("#")[1];
  expect(bookingAnchor, "the resolve link must name the diver it is about").toBeTruthy();

  await resolve.click();
  // The remedy opens this guest’s folio with its outstanding requirements.
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+(?:\?booking=[^#]+)?#booking-/);
  await expect(
    page
      .locator("[data-guest-folios]")
      .getByRole("button", { name: "Priya Sharma", exact: true, expanded: true }),
  ).toBeVisible();

  // And actually scrolled to them: a `<Link>` transition does not run the
  // browser's own fragment scroll, so this used to land at the top of a page
  // of guest cards with the named diver far below the fold.
  const row = page.locator(`#${bookingAnchor}`);
  await expect(row).toBeInViewport();
});
