import type { Page, Route } from "@playwright/test";
import { CAPTAIN_NAME } from "../src/db/seed/cast";
import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { staffTranslator } from "../src/i18n/staff-messages";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "../src/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "../src/lib/boarding/roll-call-protocol";
import { offlineCopySaved, openDeckDetails, openDeckPerson, openOnThisPhone } from "./deck-helpers";
import { deckReceipt } from "./deck-receipt";
import { expect, signedInAsOwner, test } from "./fixtures";
import { counterPath } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";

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

// The manifest page primes the offline shell in the background; wait for it before cutting the
// network. Polled from the page's main world, where the worker and cache states read atomically.
// The worker *activated*, not this page *controlled*: a page whose navigation was in flight at
// activation is never claimed. Every caller proves the shell with a fresh navigation.
async function waitForShellPrimed(page: Page) {
  // The worker is a build output, gitignored, and `next build` never copies `public/` into `.next/`.
  // Without it registration fails silently; one request up front puts the cause in the failure message.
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

async function activeShellState(page: Page, expectedVersion: string, priorCache: string) {
  return page.evaluate(
    async ({ expectedVersion, priorCache }) => {
      const registration = await navigator.serviceWorker.getRegistration("/manifest-sw.js");
      const active = registration?.active;
      if (active?.state !== "activated") return null;
      const version = await new Promise<string | null>((resolve) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => {
          channel.port1.close();
          resolve(null);
        }, 1_000);
        channel.port1.onmessage = (event) => {
          clearTimeout(timeout);
          channel.port1.close();
          resolve(event.data?.version ?? null);
        };
        active.postMessage({ type: "GET_SHELL_VERSION" }, [channel.port2]);
      });
      // Production names a shell cache by build too (`-<build id>`).
      const named = (base: string) => (key: string) => key === base || key.startsWith(`${base}-`);
      const keys = await caches.keys();
      const cacheName = keys.find(named(`diveday-offline-manifest-shell-${expectedVersion}`));
      const shellCached =
        cacheName !== undefined &&
        Boolean(await (await caches.open(cacheName)).match("/offline-manifest"));
      return { version, shellCached, priorCachePresent: keys.some(named(priorCache)) };
    },
    { expectedVersion, priorCache },
  );
}

test("a new shell worker replaces the older cache without losing encrypted roll call", async ({
  page,
  context,
  request,
}) => {
  const oldVersion = `v${Number(OFFLINE_MANIFEST_SHELL_VERSION.slice(1)) - 1}`;
  expect(Number(oldVersion.slice(1))).toBeGreaterThan(0);
  const oldCache = `diveday-offline-manifest-shell-${oldVersion}`;
  const currentCache = `diveday-offline-manifest-shell-${OFFLINE_MANIFEST_SHELL_VERSION}`;
  const workerResponse = await request.get("/manifest-sw.js");
  expect(workerResponse.status()).toBe(200);
  const currentWorker = await workerResponse.text();
  const versionPattern = new RegExp(
    `var OFFLINE_MANIFEST_SHELL_VERSION = "${OFFLINE_MANIFEST_SHELL_VERSION}";`,
  );
  expect(currentWorker).toMatch(versionPattern);

  let serveOldWorker = true;
  const workerRoute = async (route: Route) => {
    const response = await route.fetch();
    if (!serveOldWorker) {
      await route.fulfill({ response });
      return;
    }
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replace(versionPattern, `var OFFLINE_MANIFEST_SHELL_VERSION = "${oldVersion}";`),
    });
  };
  const blockOfflineApi = (route: Route) => route.abort();
  await context.route("**/manifest-sw.js", workerRoute);

  try {
    await page.goto(
      `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`,
    );
    await openDeckDetails(page);
    await offlineCopySaved(page);
    await page.goto(`/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`);
    await openDeckDetails(page);
    await expect(
      page.getByText(staff("shared.offlineManifest.single.eyebrow"), { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => activeShellState(page, oldVersion, currentCache))
      .toEqual({ version: oldVersion, shellCached: true, priorCachePresent: false });

    await context.setOffline(true);
    await page.reload();
    await openDeckDetails(page);
    await expect(page.getByText(staff("shared.connectivity.offlineWithCopy"))).toBeVisible();
    await expect(page.getByRole("button", { name: "After dive 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await recordDeckPerson(page, CAPTAIN_NAME);
    await expect(
      page.getByRole("status").filter({ hasText: "when you’re back in service" }),
    ).toBeVisible();

    // Permit the worker's update fetch, but refuse reconciliation, so the queued record stays on-device.
    await context.route("**/api/offline-manifests/**", blockOfflineApi);
    await context.setOffline(false);
    serveOldWorker = false;
    // Wait on the new worker's own lifecycle: `activated` (old cache deleted in activate) or `redundant`
    // (install failed).
    const lifecycle = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration("/manifest-sw.js");
      if (!registration) return "no registration";
      await registration.update();
      const next = registration.installing ?? registration.waiting ?? registration.active;
      if (!next) return "no worker";
      if (next.state !== "activated" && next.state !== "redundant") {
        await new Promise<void>((resolve) => {
          next.addEventListener("statechange", () => {
            if (next.state === "activated" || next.state === "redundant") resolve();
          });
        });
      }
      return next.state;
    });
    expect(lifecycle, "the new shell worker must install and activate").toBe("activated");
    await expect
      .poll(() => activeShellState(page, OFFLINE_MANIFEST_SHELL_VERSION, oldCache))
      .toEqual({
        version: OFFLINE_MANIFEST_SHELL_VERSION,
        shellCached: true,
        priorCachePresent: false,
      });

    // A fresh page under the new worker decrypts the same snapshot and queued event after the old cache
    // is gone.
    await context.setOffline(true);
    await page.reload();
    await openDeckDetails(page);
    await expect(page.getByText(staff("shared.connectivity.offlineWithCopy"))).toBeVisible();
    await expect(page.getByRole("button", { name: "After dive 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const preservedCrewRow = await savedPersonDetails(page, CAPTAIN_NAME);
    await expect(
      preservedCrewRow.getByRole("button", { name: staff("manifest.crewAboardCheckAriaLabel") }),
    ).toBeVisible();
  } finally {
    await context.setOffline(false);
    await context.unroute("**/manifest-sw.js", workerRoute);
  }
});

// story: ROLL-02
test("a captain who lost the saved copy to storage eviction still lands on a page after a failed reload", async ({
  page,
  context,
}) => {
  // Four navigations, the priming poll, two reloads and an eviction loop with its own 10s budget; every
  // wait is a converging poll.
  test.setTimeout(35_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  // Switch checkpoints before losing signal: the redirect must carry it through.
  await page
    .getByRole("link", { name: "After dive 1" })
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/checkpoint=after_dive_1/);
  await openDeckDetails(page);

  await waitForShellPrimed(page);

  // Simulate storage eviction removing the record between saves. Cutting the network first stops the
  // current document's writers, which return early on `!navigator.onLine`. Playwright's offline
  // emulation does not persist that flag across a reload, so `/upcoming` is refused too: a captain
  // whose storage was cleared on the boat cannot refetch either.
  await context.setOffline(true);
  // A save round begun in the old document holds its payload in memory and can still write after the
  // delete. Making `navigator.onLine` false in every document stops every writer at the source, which
  // makes the delete the last word; a phone with no bars knows it has none.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
  });
  await context.route("**/api/offline-manifests/upcoming*", (route) => route.abort());
  // The shell's identity endpoint cannot re-create a record, but a captain offline reaches no endpoint.
  await context.route("**/api/offline-manifests/identity*", (route) => route.abort());
  // Reload before deleting, into a document reporting no signal: every writer is disabled and the old
  // document's in-flight payload is gone. The saved roster still renders here.
  await page.reload();
  await expect(page).toHaveURL(/\/offline-manifest\?trip=.*checkpoint=after_dive_1/);

  // The loop converges on its first pass; if it stops converging, the "offline means offline" contract
  // has regressed. `onblocked` resolves rather than hangs.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase("diveday-offline-manifests");
            request.onsuccess = () => resolve();
            request.onblocked = () => resolve();
            request.onerror = () => reject(request.error ?? new Error("failed to clear IndexedDB"));
          });
          await new Promise((resolve) => setTimeout(resolve, 250));
          const databases = await indexedDB.databases();
          return databases.every((database) => database.name !== "diveday-offline-manifests");
        }),
      { timeout: 10_000 },
    )
    .toBe(true);

  await page.reload();
  // No snapshot survives, so the worker still redirects here, and the shell says so rather than
  // fabricating a roster.
  await expect(page).toHaveURL(/\/offline-manifest\?trip=.*checkpoint=after_dive_1/);
  // Asserted against the whole shell so a failure prints what the captain saw: still opening, a roster
  // that survived, or the error boundary.
  await expect(page.locator("main").filter({ visible: true })).toContainText(
    staff("shared.offlineManifest.single.emptyHeading"),
  );

  await context.setOffline(false);
});

// story: ROLL-02
test("a desk page with no signal opens the saved boats, never a departure's saved manifest", async ({
  page,
  context,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await waitForShellPrimed(page);

  // A different trip surface: the worker's live-manifest pattern covers the manifest route alone. Gear,
  // not the Trip page, which the worker backs up on purpose (next test).
  await openTripTab(page, "Prep");
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+\/prep$/);

  // With no signal, every other `/shop/**` page lands on the boats this phone saved, with no departure
  // picked (ADR 20260726-shopwide-offline-manifest-priming).
  await context.setOffline(true);
  await page.reload();
  await expect(page).toHaveURL(/\/offline-manifest\?fallback=failed$/);
  expect(new URL(page.url()).searchParams.has("trip")).toBe(false);

  await context.setOffline(false);
});

// story: ROLL-02
test("the live manifest response never enters Cache Storage", async ({ page }) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await waitForShellPrimed(page);

  // The worker caches only the data-free shell: the authenticated roster, with emergency contacts and
  // readiness, must never land in Cache Storage.
  const liveManifestCached = await page.evaluate(async () => {
    const names = await caches.keys();
    for (const name of names) {
      const cache = await caches.open(name);
      const keys = await cache.keys();
      if (keys.some((request) => /\/trips\/[^/]+\/manifest/.test(new URL(request.url).pathname))) {
        return true;
      }
    }
    return false;
  });
  expect(liveManifestCached).toBe(false);
});

test("the offline shell asks who it is signed in as without pulling the roster to find out", async ({
  page,
}) => {
  // The shell needs one string, the tenant slug for the cross-shop purge, and must not fetch the whole
  // board onto a shared tablet. Asserted in a browser: what matters is what leaves the device.
  await page.goto("/shop/blue-mantis/schedule/board");
  await waitForShellPrimed(page);

  // Both routes refuse to be cached: a cached identity on a shared tablet would make the purge delete
  // the current captain's manifests and keep the previous shop's.
  const unversionedRoster = await page.request.get(
    new URL("/api/offline-manifests/upcoming", page.url()).toString(),
  );
  expect(unversionedRoster.status()).toBe(426);
  expect(unversionedRoster.headers()["cache-control"]).toBe("private, no-store");
  expect(await unversionedRoster.json()).toEqual({ error: "offline_update_required" });
  for (const path of ["/api/offline-manifests/upcoming", "/api/offline-manifests/identity"]) {
    const response = await page.request.get(new URL(path, page.url()).toString(), {
      headers: path.endsWith("/upcoming") ? ROLL_CALL_PROTOCOL_HEADERS : undefined,
    });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
  }

  const offlineApiPaths: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/offline-manifests/")) offlineApiPaths.push(pathname);
  });

  // The shell is outside the staff layout that mounts `OfflineManifestAutoSave`, so its tenant lookup is
  // the only offline-manifest request this navigation makes.
  await page.goto("/offline-manifest");
  await expect(
    page.getByRole("heading", { name: staff("shared.offlineManifest.list.headingWithTrips") }),
  ).toBeVisible();
  await expect.poll(() => offlineApiPaths.includes("/api/offline-manifests/identity")).toBe(true);
  expect(offlineApiPaths).not.toContain("/api/offline-manifests/upcoming");
});

test("an out-of-range checkpoint in the offline URL falls back to departure, not just its shape", async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await offlineCopySaved(page);

  const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)\//)?.[1];
  // "after_dive_999" matches the checkpoint shape but is not on this trip: it must not fall back to the
  // departure roster under the nonexistent checkpoint's label.
  await page.goto(`/offline-manifest?trip=${tripId}&checkpoint=after_dive_999`);
  await expect(page.locator("[data-deck-screen]").getByText(/Before departure/)).toBeVisible();
});

/**
 * **A copy the worker opened because DiveDay was slow** says so, not "Fresh copy". Playwright cannot
 * hold a worker's own fetch open, so this lands where the redirect lands; `manifest-sw.test.ts` covers
 * the redirect. Once DiveDay answers, the copy offers the live manifest and never leaves on its own.
 */
test("a copy opened because DiveDay was slow says so from the list on, and offers the live manifest once it answers", async ({
  page,
  context,
}) => {
  // The board walk, then one live-manifest ask (five seconds) and the open.
  test.setTimeout(35_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await offlineCopySaved(page);
  const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/]+)\//)?.[1];

  await page.goto("/offline-manifest?fallback=slow");
  await page.getByRole("link", { name: /Two-Tank Reef — Molasses & French/ }).click();

  await expect(page).toHaveURL(`/offline-manifest?trip=${tripId}&fallback=slow`);
  await expect(page.getByText(staff("shared.connectivity.unansweredWithCopy"))).toBeVisible();
  await openDeckDetails(page);
  await expect(page.getByText(/DiveDay didn’t answer, so this is the list/)).toBeVisible();
  // Under the roll call: who may be missing from this copy (issue #2980).
  await expect(page.getByText(/one removed still has one/)).toBeVisible();
  // Signal drops mid-count: the caveat stays, now asking for the count on the boat.
  await context.setOffline(true);
  await expect(page.getByText(/Count heads on the boat/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText(staff("shared.offlineManifest.freshnessPill.current"))).toHaveCount(
    0,
  );
  await expect(page.getByText(staff("shared.connectivity.online"), { exact: true })).toHaveCount(0);
  // Reconnect verifies the tenant before remounting the saved trip, and its Details disclosure closes:
  // await the recovery message, then reopen it to take the live route.
  await page
    .locator(`p:text-is(${JSON.stringify(staff("shared.offlineManifest.single.liveAnswering"))})`)
    .waitFor({ state: "attached", timeout: 15_000 });
  await openDeckDetails(page);
  const offer = page
    .getByRole("status")
    .filter({ hasText: staff("shared.offlineManifest.single.liveAnswering") })
    .getByRole("link", {
      name: staff("shared.offlineManifest.single.openLiveManifest"),
      exact: true,
    });
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(`/offline-manifest?trip=${tripId}&fallback=slow`);
  await offer.click();
  await page.waitForURL((url) => url.pathname.endsWith(`/trips/${tripId}/manifest`));
  await expect(
    page
      .locator("#deck-flow h1")
      .getByRole("button", { name: staff("manifest.deck.home"), exact: true }),
  ).toBeVisible();
});

test("visiting any shop page auto-saves the near-term board without opening a manifest, and dive.day root falls back to the saved list offline", async ({
  page,
  context,
}) => {
  // The auto-save lives in the shop layout, so it runs on the schedule page too.
  await page.goto("/shop/blue-mantis/schedule/board");
  await waitForShellPrimed(page);

  // A device copy from this one page visit: the 48-hour window's auto-save.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const request = indexedDB.open("diveday-offline-manifests");
            request.onsuccess = () => {
              const db = request.result;
              const getAllKeys = db
                .transaction("manifests", "readonly")
                .objectStore("manifests")
                .getAllKeys();
              getAllKeys.onsuccess = () => {
                db.close();
                resolve(getAllKeys.result.length);
              };
              getAllKeys.onerror = () => reject(getAllKeys.error);
            };
            request.onerror = () => reject(request.error);
          }),
      ),
    )
    .toBeGreaterThan(0);

  await context.setOffline(true);
  await page.goto("/");
  // The root path's failed navigation redirects here, naming why (`fallback=failed`), and the list keeps
  // that on the trip it opens.
  await expect(page).toHaveURL(/\/offline-manifest\?fallback=failed$/);
  await expect(
    page.getByRole("heading", { name: staff("shared.offlineManifest.list.headingWithTrips") }),
  ).toBeVisible();
  await expect(page.getByText("Two-Tank Reef — Molasses & French")).toBeVisible();
  await page.getByText("Two-Tank Reef — Molasses & French").click();
  await expect(page).toHaveURL(/\/offline-manifest\?trip=[^&]+&fallback=failed$/);
  await openDeckDetails(page);
  await expect(page.getByRole("button", { name: "After dive 1" })).toBeVisible();

  await context.setOffline(false);
});

// story: ROLL-07
test("a checklist tap made offline queues, then syncs once signal returns", async ({
  page,
  context,
}) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  await offlineCopySaved(page);
  await openOnThisPhone(page);
  await page
    .getByRole("button", { name: staff("shared.offlineManifest.shellVersion.refreshButton") })
    .click();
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

  // Only an activated worker catches the reload; otherwise it reaches the network and fails.
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.reload();
  await openDeckDetails(page);
  await expect(page.getByText(staff("shared.connectivity.offlineWithCopy"))).toBeVisible();

  // The offline viewer, its checklist still standing open.
  const item = page.getByRole("button", { name: "Fire extinguisher aboard and charged" });
  await item.click();
  await expect(
    page.getByRole("status").filter({ hasText: "when you’re back in service" }),
  ).toBeVisible();

  await context.setOffline(false);
  await expect(
    page
      .locator('[data-deck-screen] > [role="status"]')
      .getByText(staff("shared.offlineManifest.reconcile.allCaughtUp"), { exact: true }),
  ).toBeVisible();
});

/**
 * **The counter with no signal** (ADR 20260907-the-counter-survives-offline): the tap works with the
 * network cut, and the seat is checked in on the live counter once signal returns.
 */
// story: ROLL-11
test("a counter check-in made offline queues, then syncs and lands on the live counter", async ({
  page,
  context,
}) => {
  // Nine server round trips before the tap, then the sync and the live counter.
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  const tripId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  await offlineCopySaved(page);
  await openOnThisPhone(page);
  await page
    .getByRole("button", { name: staff("shared.offlineManifest.shellVersion.refreshButton") })
    .click();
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

  // Only an activated worker catches the reload; otherwise it reaches the network and fails.
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.reload();
  await openDeckDetails(page);
  await expect(page.getByText(staff("shared.connectivity.offlineWithCopy"))).toBeVisible();

  const counter = page.getByRole("region", {
    name: staff("shared.offlineManifest.single.counter.heading"),
  });
  await expect(counter).toBeVisible();
  // Blocked divers get no control, as on the live counter: the row says what is in the way.
  await expect(counter.getByRole("button", { name: /Priya Sharma/ })).toHaveCount(0);
  await expect(counter.getByText("Priya Sharma")).toBeVisible();

  // The row says which question it answers, in the live counter's words.
  const diego = counter.getByRole("button", { name: /Diego Alvarez/ });
  await expect(diego).toContainText(
    staff("shared.offlineManifest.single.counter.notCheckedInLabel"),
  );
  await expect(diego).toHaveAttribute("aria-pressed", "false");
  await diego.click();
  await expect(diego).toHaveAttribute("aria-pressed", "true");
  await expect(diego).toContainText("Checked in");
  await expect(
    page.getByRole("status").filter({ hasText: "when you’re back in service" }),
  ).toBeVisible();

  // A desk tap boards nobody: the roll call is untouched. The tile's label and figure are two elements,
  // so this reads the figure.
  await expect(page.getByText(/^0 of \d+ people accounted for$/)).toBeVisible();
  await expect(diego).toContainText("Checked in");

  await context.setOffline(false);
  await expect(
    page
      .locator('[data-deck-screen] > [role="status"]')
      .getByText(staff("shared.offlineManifest.reconcile.allCaughtUp"), { exact: true }),
  ).toBeVisible();

  // The live counter opens this guest's folio with the persisted arrival and its Undo.
  await page.goto(counterPath("blue-mantis", tripId));
  const roster = await rosterRow(page, "Diego Alvarez");
  const arrival = roster.getByRole("button", { name: "Undo check-in for Diego Alvarez" });
  await expect(arrival).toBeVisible();
  await expect(arrival).toHaveText("Checked in");
  // Still nobody aboard: the desk closed the arrival and nothing else.
  await expect(roster.getByText(/boarded$/)).toHaveCount(0);
});

/** A staffer who reloads the counter with no signal lands on that departure's saved copy. */
// story: ROLL-11
test("a failed reload of the counter lands on this device's saved copy", async ({
  page,
  context,
}) => {
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  const tripUrl = new URL(page.url());
  const tripId = tripUrl.pathname.split("/").at(-1) ?? "";
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  await waitForShellPrimed(page);

  await page.goto(counterPath("blue-mantis", tripId));
  await expect(page.getByText(/^\d+ of \d+ here\b/)).toBeVisible();

  await context.setOffline(true);
  await page.reload();

  // The redirect carries the focus across and says why (`fallback=failed`).
  await expect(page).toHaveURL(new RegExp(`/offline-manifest\\?trip=${tripId}&fallback=failed$`));
  await openDeckDetails(page);
  await expect(
    page.getByRole("region", { name: staff("shared.offlineManifest.single.counter.heading") }),
  ).toBeVisible();
});
