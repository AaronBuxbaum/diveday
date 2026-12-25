import type { Page } from "@playwright/test";
import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { staffTranslator } from "../src/i18n/staff-messages";
import {
  manifestRow,
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openManifestPerson,
  personPanel,
} from "./deck-helpers";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { syncAnswer, syncRequest, upcomingAnswer } from "./wire-shapes";

const staff = staffTranslator("en-US");
signedInAsOwner();

async function markAboard(page: Page, name: string) {
  await openDeckPerson(page, name);
  await page
    .getByRole("button", { name: staff("manifest.deck.record", { name }), exact: true })
    .click();
  await expect(page.locator("[data-deck-receipt]")).toContainText(
    staff("manifest.deck.savedAboard"),
  );
}

test("a paused sync keeps the original offline mark and directs staff to manual roll call", async ({
  page,
  context,
}) => {
  const url = `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`;
  await page.goto(url);
  await offlineCopySaved(page);
  await page.goto(`/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`);
  await openDeckDetails(page);
  await context.setOffline(true);
  await markAboard(page, "Diego Alvarez");
  const postedIds: string[][] = [];
  await page.route("**/api/offline-manifests/sync", async (route) => {
    const body = syncRequest.required({ events: true }).parse(route.request().postDataJSON());
    postedIds.push(body.events.map((event) => event.clientEventId));
    await route.fulfill({ status: 503, json: { error: "offline_sync_paused" } });
  });
  const refusal = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/offline-manifests/sync" &&
      response.status() === 503,
  );
  await context.setOffline(false);
  await refusal;
  const pauseStatus = page
    .getByRole("status")
    .filter({ hasText: staff("manifest.deck.copyCaveat") })
    .getByText(staff("shared.offlineManifest.reconcile.syncPaused"));
  await expect(pauseStatus).toBeVisible();
  expect(postedIds[0]).toHaveLength(1);
  await page.reload();
  await expect(pauseStatus).toBeVisible();
  expect(postedIds.at(-1)).toEqual(postedIds[0]);
});

test("a conflict stays for review while an independent observation syncs", async ({
  page,
  context,
  browser,
  staffStorageState,
}) => {
  const url = `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`;
  const snapshotResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/offline-manifests/upcoming" && response.ok(),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const snapshot = await snapshotResponse;
  expect(snapshot.request().headers()["x-diveday-roll-call-protocol"]).toBe("3");
  const body = upcomingAnswer.parse(await snapshot.json());
  const savedTrip = body.payloads.find((payload) =>
    payload.manifests.some((manifest) => manifest.trip.id === DEMO_TODAY_TRIP_ID),
  );
  expect(Object.keys(savedTrip?.rollCallWitnesses ?? {}).length).toBeGreaterThan(0);
  await offlineCopySaved(page);
  const other = await browser.newContext({ storageState: await staffStorageState("owner") });
  const live = makeActivitySafe(await other.newPage());
  try {
    await Promise.all([
      live.goto(url, { waitUntil: "domcontentloaded" }),
      page.goto(`/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`, {
        waitUntil: "domcontentloaded",
      }),
    ]);
    await openDeckDetails(page);
    await context.setOffline(true);
    await markAboard(page, "Diego Alvarez");
    await markAboard(page, "Tom Okafor");
    const liveRow = await manifestRow(live, "Diego Alvarez");
    await openManifestPerson(liveRow);
    await personPanel(live)
      .getByRole("button", {
        name: staff("shared.offlineManifest.single.markNotBackAboard"),
        exact: true,
      })
      .click();
    await expect(live.locator("[data-deck-receipt]")).toContainText(
      staff("manifest.deck.savedMissing"),
    );
    const sync = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/offline-manifests/sync" &&
        (syncRequest.parse(response.request().postDataJSON()).events?.length ?? 0) >= 2,
    );
    await context.setOffline(false);
    const response = await sync;
    expect(response.ok()).toBe(true);
    const syncBody = syncAnswer.parse(await response.json());
    expect(syncBody.results.some((result) => result.status === "applied")).toBe(true);
    expect(syncBody.results.some((result) => result.reason === "review_required")).toBe(true);
    await page.getByRole("button", { name: staff("manifest.deck.attention"), exact: true }).click();
    const attention = page.locator('[data-deck-screen="attention"]');
    // The refreshed copy is a newer snapshot than the one the mark was made on, so the notice
    // names no one until the review loads the current roster.
    const unsent = attention.getByText(
      staff("shared.offlineManifest.single.reviewPendingRollCall", {
        name: staff("shared.offlineManifest.single.unnamedDiver"),
        checkpoint: staff("shared.rollCallCheckpoint.afterDive", { n: 1 }),
      }),
    );
    await expect(unsent).toBeVisible();
    await attention
      .getByRole("button", { name: staff("shared.offlineManifest.single.reviewLoad") })
      .click();
    await expect(
      attention.getByText(
        staff("shared.offlineManifest.single.reviewOriginalNameOnline", { name: "Diego Alvarez" }),
      ),
    ).toBeVisible();
    await expect(attention.getByText(/This seat is now Diego Alvarez/)).toBeVisible();
    await expect(attention.getByText(/Tom Okafor.*Boarded/)).toBeVisible();
    await attention
      .getByLabel(staff("shared.offlineManifest.single.statsBoarded"), { exact: true })
      .check();
    await attention
      .getByRole("button", { name: staff("shared.offlineManifest.single.reviewConfirm") })
      .click();
    await expect(unsent).toHaveCount(0);
    const current = await page.evaluate(async (tripId) => {
      const response = await fetch(`/api/offline-manifests/review?tripId=${tripId}`);
      return (await response.json()).current;
    }, DEMO_TODAY_TRIP_ID);
    const divers = current.manifests.find(
      (manifest: { checkpoint: string }) => manifest.checkpoint === "after_dive_1",
    ).divers;
    expect(
      divers.find((diver: { fullName: string }) => diver.fullName === "Diego Alvarez").rollCall
        .state,
    ).toBe("boarded");
    expect(
      divers.find((diver: { fullName: string }) => diver.fullName === "Tom Okafor").rollCall.state,
    ).toBe("boarded");
  } finally {
    await live.close();
    await other.close();
  }
});
