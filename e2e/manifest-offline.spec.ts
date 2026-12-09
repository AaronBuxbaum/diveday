import type { Page, Route } from "@playwright/test";
import { CAPTAIN_NAME } from "../src/db/seed/cast";
import { staffTranslator } from "../src/i18n/staff-messages";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "../src/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "../src/lib/boarding/roll-call-protocol";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  counterPath,
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openOnThisPhone,
  openTripFromBoard,
  openTripTab,
  rosterRow,
  tripPathByTitle,
} from "./helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

async function recordDeckPerson(page: Page, name: string) {
  await openDeckPerson(page, name);
  await page
    .getByRole("button", { name: staff("manifest.deck.record", { name }), exact: true })
    .click();
  const receipt = page.locator('[data-deck-screen="receipt"]');
  await expect(receipt.getByRole("heading", { name, exact: true })).toBeVisible();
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
    const tripPath = await tripPathByTitle(
      page,
      "blue-mantis",
      "Two-Tank Reef — Molasses & French",
    );
    await page.goto(`${tripPath}/manifest`);
    await openDeckDetails(page);
    await page
      .getByRole("link", { name: "After dive 1" })
      .evaluate((link: HTMLElement) => link.click());
    await expect(page).toHaveURL(/checkpoint=after_dive_1/);
    await openDeckDetails(page);
    await offlineCopySaved(page);
    await openOnThisPhone(page);
    await page.getByRole("link", { name: "Open offline roll call" }).click();
    await openDeckDetails(page);
    await expect(page.getByText("Offline manifest", { exact: true })).toBeVisible();
    await expect
      .poll(() => activeShellState(page, oldVersion, currentCache))
      .toEqual({ version: oldVersion, shellCached: true, priorCachePresent: false });

    await context.setOffline(true);
    await page.reload();
    await openDeckDetails(page);
    await expect(page.getByText("No signal · device copy")).toBeVisible();
    await page.getByRole("button", { name: "After dive 1" }).click();
    await openDeckDetails(page);
    await recordDeckPerson(page, CAPTAIN_NAME);
    await expect(
      page.getByRole("status").filter({ hasText: "when you’re back in service" }),
    ).toBeVisible();

    // Permit the browser's worker update fetch while refusing the manifest
    // reconciliation endpoints, so this queued record remains on-device.
    await context.route("**/api/offline-manifests/**", blockOfflineApi);
    await context.setOffline(false);
    serveOldWorker = false;
    // Wait on the new worker's own lifecycle, not on a 15s poll of its side
    // effects: `update()` resolves with the registration holding the new
    // worker as installing; its `activated` (install and activate finished,
    // the old cache deleted inside activate's waitUntil) or `redundant`
    // (install failed) is the event this test is about.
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

    // A fresh page under the new active worker decrypts the same snapshot and
    // queued event after the old shell cache has been removed.
    await context.setOffline(true);
    await page.reload();
    await openDeckDetails(page);
    await expect(page.getByText("No signal · device copy")).toBeVisible();
    await page.getByRole("button", { name: "After dive 1" }).click();
    await openDeckDetails(page);
    const preservedCrewRow = await savedPersonDetails(page, CAPTAIN_NAME);
    await expect(
      preservedCrewRow.getByRole("button", { name: "Aboard — tap again to undo" }),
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
  // 25s covers this test's own shape, not a slow assertion: the eviction loop
  // below owns a 10s budget by itself, on top of four navigations and the
  // service-worker priming poll. Measured on an idle machine the offline
  // reload's empty state lands 35-450ms after the reload returns, and it still
  // lands at 20x CPU throttling — so nothing here is waiting on a slow render,
  // and the per-assertion override this test used to carry (15s on the empty
  // state) was budgeting for a diagnosis that measurement does not support. It
  // is gone; the assertion runs on the suite's ordinary 8s.
  //
  // 35s, not 25: closing the eviction race added a second reload (see the
  // ordering note further down). That is one more navigation, not a slower
  // assertion — every wait in here is still a converging poll or the suite's
  // ordinary 8s.
  test.setTimeout(35_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);
  // Switch checkpoints before losing signal — the redirect should carry this
  // through so a captain mid roll call doesn't land back on "Before departure".
  await page
    .getByRole("link", { name: "After dive 1" })
    .evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/checkpoint=after_dive_1/);
  await openDeckDetails(page);

  await waitForShellPrimed(page);

  // The snapshot now saves itself automatically, so simulate the ADR's other
  // named failure mode instead — browser storage eviction/clearing site data
  // removing the record between saves.
  //
  // Two things have to hold for an eviction to still be evicted a reload later,
  // and `setOffline` alone only buys the first.
  //
  // It does stop the *current* document from re-saving: every writer in
  // OfflineManifestAutoSave and OfflineManifestManager returns early on
  // `!navigator.onLine`, so cutting the network before the delete (rather than
  // after) closes the window where a tick lands between the two and quietly
  // puts the record back.
  //
  // But `navigator.onLine` reads **true again in the reloaded document** under
  // Playwright's offline emulation — it blocks transport, it does not persist
  // the flag across a navigation. So the reloaded page believes it has signal,
  // starts an auto-save round, and re-populates the store from
  // /api/offline-manifests/upcoming while the assertion below is still waiting.
  // The test then fails saying the empty state is missing, when what actually
  // happened is the eviction was undone a few hundred milliseconds earlier.
  // Refusing that one request is what makes "still no signal" true for the code
  // that asks — and it is the honest simulation, since a captain whose storage
  // was cleared on the boat has no way to refetch either.
  await context.setOffline(true);
  // The fourth way this test has been raced, and the one the delete loop below
  // cannot converge on by itself.
  //
  // `setOffline` blocks transport; it does not make `navigator.onLine` read
  // false, and it certainly does not survive a navigation. So the *reloaded*
  // document believes it has signal and starts an auto-save round — and while
  // aborting `/upcoming` stops that round fetching anything, a round that
  // began in the **old** document before `setOffline` already holds its payload
  // in memory and writes to IndexedDB with no network at all. That write can
  // land after the delete loop's last look and before the reload's read, and
  // the page then correctly renders a roster while the assertion waits for an
  // empty state. It is exactly the failure this test produced on CI (shard 2/4,
  // run 31550980341), and never on an idle machine, because the window is a
  // few hundred milliseconds wide and only a loaded runner sits in it.
  //
  // Making `navigator.onLine` false in every document from here closes it at
  // the source: every writer in OfflineManifestAutoSave and
  // OfflineManifestManager returns early on that flag, so once the reload below
  // has happened *nothing in the page can write to the store at all* — which is
  // what turns the delete into a last word rather than a race. It is also the
  // honest simulation. A captain whose storage was cleared mid-charter has a
  // phone that knows it has no bars, not one that thinks it is online and
  // merely fails every request.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
  });
  await context.route("**/api/offline-manifests/upcoming*", (route) => route.abort());
  // And the identity endpoint the offline shell itself calls (review 20260802,
  // action item 12 — it used to reach `/upcoming` for the same one string).
  // Nothing it returns can re-create a manifest record, so this is not part of
  // what makes the eviction stick; it is here because a captain whose storage
  // was cleared on the boat cannot reach *any* of this origin's endpoints, and
  // a simulation that lets one of them answer is not the situation being
  // tested.
  await context.route("**/api/offline-manifests/identity*", (route) => route.abort());
  // Reload *before* deleting, into a document that reports no signal. This is
  // the ordering the race above dictates: every writer is now disabled, and the
  // old document — the one that may still have had a save round in flight — is
  // gone with its in-memory payload. Only after this is the store quiet enough
  // for a delete to mean anything. The page still renders the saved roster here
  // (nothing has been deleted yet), which is the point: the record is intact
  // and no longer reachable by any writer.
  await page.reload();
  await expect(page).toHaveURL(/\/offline-manifest\?trip=.*checkpoint=after_dive_1/);

  // Deleting once ought to be enough now, and the loop stays as the proof of
  // it rather than as a way of outlasting a writer: it converges on the first
  // pass, and if it ever stops converging that is a real regression in the
  // "offline means offline" contract above, not a timing problem to wait out.
  // `onblocked` resolves rather than hanging: a still-open connection means
  // "not deleted", which this loop is already the answer to.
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
  // No snapshot survives, so the worker still redirects here rather than
  // letting the reload fail outright — the shell says so plainly instead of
  // fabricating a roster.
  await expect(page).toHaveURL(/\/offline-manifest\?trip=.*checkpoint=after_dive_1/);
  // Asserted against the whole shell rather than a bare text locator so a
  // failure prints what the captain would actually have been looking at. The
  // three ways this can legitimately not-be-the-empty-state read identically
  // through `getByText(...).toBeVisible()` ("element(s) not found") and are
  // what sent two previous passes at this test chasing timeouts: still on the
  // "Opening this device's saved copy" state (the store hasn't been read), a
  // roster (the record survived the eviction after all), or the shop's own
  // error boundary. `toContainText` names which one.
  await expect(page.locator("main").filter({ visible: true })).toContainText(
    "Nothing saved on this phone yet",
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

  // Move to a *different* trip surface. The worker's live-manifest pattern is
  // scoped to the manifest route alone, so this page must not open that
  // departure's saved roll call. Gear, not Divers: the Trip page is the
  // counter once arrivals open, and the worker backs that one up on purpose
  // (ADR 20260907-the-counter-survives-offline; the next test).
  await openTripTab(page, "Prep");
  await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+\/prep$/);

  // With no signal at all, every other `/shop/**` page lands on the boats
  // this phone saved rather than the browser's offline error (ADR
  // 20260726-shopwide-offline-manifest-priming, amended for mobile-dock-01):
  // the list, named as a failed fetch, with no departure picked for the crew.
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

  // The worker is network-first for the live manifest and only ever caches
  // the data-free offline shell — the authenticated roster response, with
  // emergency contacts and readiness, must never land in Cache Storage.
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
  // Review 20260802, action item 12. The shell needs exactly one string — the
  // tenant slug, for the cross-shop purge — and used to get it by calling
  // `/api/offline-manifests/upcoming`, which answers with the shop's whole
  // 48-hour board: diver names, emergency contacts, readiness blockers, onto a
  // shared boat tablet, unread. Asserted in a real browser rather than only at
  // the component seam, because what matters is what leaves the device.
  await page.goto("/shop/blue-mantis/schedule/board");
  await waitForShellPrimed(page);

  // Both routes refuse to be cached. The roster one is the finding's own ask;
  // the identity one matters more, because a cached answer on a shared tablet
  // tells the *next* shop's browser it is the *previous* shop — so the purge
  // deletes the current captain's manifests and keeps the previous shop's.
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

  // The shell is its own route, outside the staff shop layout that mounts
  // `OfflineManifestAutoSave` — so the only offline-manifest request this
  // navigation can make is the shell's own tenant lookup.
  await page.goto("/offline-manifest");
  await expect(page.getByRole("heading", { name: "Saved on this device" })).toBeVisible();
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
  // "after_dive_999" matches the checkpoint shape but doesn't exist on this
  // trip. Before validating against the saved trip's planned-dive count, the
  // manifest lookup silently fell back to departure's roster while the
  // heading and `isDeparture` still read the raw, nonexistent checkpoint —
  // showing one checkpoint's data under another's label.
  await page.goto(`/offline-manifest?trip=${tripId}&checkpoint=after_dive_999`);
  await expect(page.locator("[data-deck-screen]").getByText(/Before departure/)).toBeVisible();
});

/**
 * **A copy the worker opened because DiveDay was slow** (captain review B1,
 * 2026-10-23; re-review R1, R2). The worker swaps the saved copy in after four
 * silent seconds on a link that still reads online, and the header used to
 * call that copy "Online · Fresh copy · This copy is current". Playwright
 * cannot hold a worker's own fetch open, so this lands where the worker's
 * redirect lands, on the list, as the root path's does; `manifest-sw.test.ts`
 * covers the redirect itself. Once DiveDay answers, the copy offers the live
 * manifest and the captain chooses when: it never leaves on its own.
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
  await expect(page.getByText("Fresh copy")).toHaveCount(0);
  await expect(page.getByText(staff("shared.connectivity.online"), { exact: true })).toHaveCount(0);
  // DiveDay answers this time: the copy says so and offers the live list,
  // and stays put until the captain takes the offer.
  // Reconnect verifies the tenant before remounting the saved trip. Its
  // native Details disclosure is closed again; await the attached recovery
  // message, then deliberately reopen it to take the offered live route.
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
  // The schedule page, not a trip's own manifest — the auto-save component
  // lives in the shop layout, so it runs here too (ADR
  // 20260726-shopwide-offline-manifest-priming).
  await page.goto("/shop/blue-mantis/schedule/board");
  await waitForShellPrimed(page);

  // A device copy shows up from this single page visit alone — the 48-hour
  // window's auto-save, not the one trip whose manifest someone opened
  // (which is never opened in this test at all).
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
  // The root path's own failed navigation redirects here instead of the
  // browser's offline error, listing every trip already saved. The redirect
  // names why (`fallback=failed`), and the list keeps that on the trip it
  // opens, so the trip screen knows it is the saved copy too.
  await expect(page).toHaveURL(/\/offline-manifest\?fallback=failed$/);
  await expect(page.getByRole("heading", { name: "Saved on this device" })).toBeVisible();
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
  await page.getByRole("button", { name: "Refresh now" }).click();
  await expect(
    page.getByText(staff("trips.offlineManifestManager.freshnessCurrent")),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open offline roll call" }).click();
  await openDeckDetails(page);
  await expect(page.getByText("Offline manifest", { exact: true })).toBeVisible();

  // Only an *activated* worker catches the reload below. Neither the pill nor
  // the shell having rendered says its install has finished — under load the
  // reload otherwise reaches the network and fails ERR_INTERNET_DISCONNECTED.
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.reload();
  await openDeckDetails(page);
  await expect(page.getByText("No signal · device copy")).toBeVisible();

  // The offline viewer, not the live manifest — its own surface, with the
  // checklist still standing open (slice 5a collapses the live manifest's).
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
 * **The counter with no signal** (ADR 20260907-the-counter-survives-offline).
 *
 * The desk is twenty metres from the rail and loses the same marina wifi, so
 * an arrival queues on the same device copy a head count does — and comes back
 * through the same round trip. Two things are proved here that no unit test
 * can: the tap works with the network cut, and the seat is genuinely checked
 * in on the live counter once signal returns.
 */
// story: ROLL-11
test("a counter check-in made offline queues, then syncs and lands on the live counter", async ({
  page,
  context,
}) => {
  // Nine server round trips before the tap even happens — board, trip,
  // manifest, the copy's save and refresh, the shell, a reload, then the sync
  // and the live counter afterwards. Same reasoning as the two long flows
  // above: the budget bounds a *stuck* test, and this one is simply long.
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, "Two-Tank Reef — Molasses & French");
  const tripId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await openTripTab(page, "Manifest");
  await openDeckDetails(page);

  await offlineCopySaved(page);
  await openOnThisPhone(page);
  await page.getByRole("button", { name: "Refresh now" }).click();
  await expect(
    page.getByText(staff("trips.offlineManifestManager.freshnessCurrent")),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open offline roll call" }).click();
  await openDeckDetails(page);
  await expect(page.getByText("Offline manifest", { exact: true })).toBeVisible();

  // Only an *activated* worker catches the reload below. Neither the pill nor
  // the shell having rendered says its install has finished — under load the
  // reload otherwise reaches the network and fails ERR_INTERNET_DISCONNECTED.
  await waitForShellPrimed(page);
  await context.setOffline(true);
  await page.reload();
  await openDeckDetails(page);
  await expect(page.getByText("No signal · device copy")).toBeVisible();

  const counter = page.getByRole("region", { name: "At the counter" });
  await expect(counter).toBeVisible();
  // Blocked divers get no control here, the same grammar the live counter
  // speaks: Priya's waiver has never been sent, so the row says what is in the
  // way instead of offering a tap the server would refuse on arrival.
  await expect(counter.getByRole("button", { name: /Priya Sharma/ })).toHaveCount(0);
  await expect(counter.getByText("Priya Sharma")).toBeVisible();

  // The row says which question it answers, in the live counter's own words —
  // the one thing that must not be ambiguous on a page whose other list boards
  // people.
  const diego = counter.getByRole("button", { name: /Diego Alvarez/ });
  await expect(diego).toContainText("Check in");
  await expect(diego).toHaveAttribute("aria-pressed", "false");
  await diego.click();
  await expect(diego).toHaveAttribute("aria-pressed", "true");
  await expect(diego).toContainText("Checked in");
  await expect(
    page.getByRole("status").filter({ hasText: "when you’re back in service" }),
  ).toBeVisible();

  // Nothing about a desk tap says anybody is on the boat: the roll call below
  // is untouched, and the arrival never becomes a boarding on reconnection.
  // The tile's label and figure are two elements, so this reads the figure
  // inside the tile the label names rather than one string spanning both.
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
  // And still nobody aboard — the desk closed the arrival and nothing else:
  // the group says "boarded" only once somebody has.
  await expect(roster.getByText(/boarded$/)).toHaveCount(0);
});

/**
 * The worker's second navigation fallback, scoped as narrowly as the first: a
 * staffer who reloads the counter with no signal lands on the saved copy of
 * the departure they were working, not the browser's offline error.
 */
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

  // The redirect carries the focus across, so the copy that opens is the boat
  // the staffer was working rather than the device-wide list, and says why the
  // worker opened it (`fallback=failed`: the request failed, offline).
  await expect(page).toHaveURL(new RegExp(`/offline-manifest\\?trip=${tripId}&fallback=failed$`));
  await openDeckDetails(page);
  await expect(page.getByRole("region", { name: "At the counter" })).toBeVisible();
});
