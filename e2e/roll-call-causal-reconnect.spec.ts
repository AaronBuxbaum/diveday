import type { APIRequestContext, Page } from "@playwright/test";
import { CAPTAIN_NAME } from "../src/db/seed/cast";
import { DEMO_TODAY_TRIP_ID } from "../src/db/seed/identifiers";
import { staffTranslator } from "../src/i18n/staff-messages";
import type { OfflineManifestUpcomingResponse } from "../src/lib/boarding/offline-manifests";
import { clientRollCallEvidenceId } from "../src/lib/boarding/roll-call-causality";
import { ROLL_CALL_PROTOCOL_HEADERS } from "../src/lib/boarding/roll-call-protocol";
import { expect, signedInAsOwner, test } from "./fixtures";
import { offlineCopySaved, openDeckDetails, openDeckPerson } from "./helpers";
import { E2E_FROZEN_CLOCK } from "./servers";

const staff = staffTranslator("en-US");
signedInAsOwner();

const MANIFEST_PATH = `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`;
const SAVED_COPY_PATH = `/offline-manifest?trip=${DEMO_TODAY_TRIP_ID}&checkpoint=after_dive_1`;
const PERSON_NAME = { diver: "Diego Alvarez", crew: CAPTAIN_NAME };

/** Change this device's wall clock without freezing real network/UI timers. */
async function setDeviceClock(page: Page, timestamp: number) {
  await page.evaluate((now) => {
    const device = window as Window & { __causalRollCallClock?: number };
    const installed = device.__causalRollCallClock !== undefined;
    device.__causalRollCallClock = now;
    if (!installed) {
      const OriginalDate = Date;
      globalThis.Date = new Proxy(OriginalDate, {
        construct: (target, args) =>
          Reflect.construct(target, args.length === 0 ? [device.__causalRollCallClock] : args),
        get: (target, prop, receiver) =>
          prop === "now" ? () => device.__causalRollCallClock : Reflect.get(target, prop, receiver),
      });
    }
  }, timestamp);
  expect(await page.evaluate(() => Date.now())).toBe(timestamp);
}

async function openEvidence(page: Page) {
  const expanded = page.locator("#deck-flow > div > details[open] > summary");
  if (await expanded.count()) {
    await expanded.click();
    // Closing Details keeps its body in layout through ::details-content's
    // discrete transition. Wait for the collapse before aiming at the header:
    // its final scroll clamp can otherwise move Needs attention during a click.
    await expect
      .poll(() =>
        page.locator("#deck-flow > div > details").evaluate((el) => {
          const transitioning = el.getAnimations().some((animation) => {
            const effect = animation.effect;
            return (
              effect instanceof KeyframeEffect &&
              effect.pseudoElement === "::details-content" &&
              animation.playState !== "finished" &&
              animation.playState !== "idle"
            );
          });
          return (
            !(el as HTMLDetailsElement).open &&
            getComputedStyle(el, "::details-content").contentVisibility === "hidden" &&
            !transitioning
          );
        }),
      )
      .toBe(true);
  }
  await page.getByRole("button", { name: staff("manifest.deck.attention"), exact: true }).click();
  await expect(page.locator('[data-deck-screen="attention"]')).toBeVisible();
}

async function savedDetails(page: Page, name: string, role: "diver" | "crew") {
  await openDeckPerson(page, name);
  await page.getByRole("button", { name: staff("manifest.deck.exception"), exact: true }).click();
  return page
    .locator(role === "diver" ? "li[id^='offline-roll-call-']" : "#offline-crew-roll-call > li")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });
}

async function recordNamed(page: Page, name: string) {
  await openDeckPerson(page, name);
  await page
    .getByRole("button", { name: staff("manifest.deck.record", { name }), exact: true })
    .click();
  await expect(
    page.locator('[data-deck-screen="receipt"]').getByRole("heading", { name, exact: true }),
  ).toBeVisible();
  await expect(page.locator('[data-deck-screen="receipt"]')).toContainText(
    staff("manifest.deck.savedAboard"),
  );
}

/** The saved copy has finished its opening sync, so a cut network interrupts nothing in flight. */
async function savedCopySettled(page: Page) {
  // The Deck's own delivery line; the open reference below it says the same words.
  await expect(page.locator('#deck-flow > [role="status"]')).toContainText(
    staff("shared.offlineManifest.reconcile.allCaughtUp"),
  );
}

function confirmAboardButton(page: Page) {
  return page.getByRole("button", {
    name: staff("manifest.conflicts.confirmAboard"),
    exact: true,
  });
}

/** Both raw opposing statements stand beside the control that would reconcile them. */
async function expectBothStatements(page: Page) {
  const resolve = confirmAboardButton(page);
  await expect(resolve).toBeVisible();
  const evidence = page.locator("details").filter({ has: resolve });
  await expect(evidence).toContainText(staff("manifest.conflicts.missing"));
  await expect(evidence).toContainText(staff("manifest.conflicts.aboard"));
}

/**
 * Another crew phone that holds its own saved copy of the departure. It speaks the sync protocol
 * and needs no second browser: what each case proves is on the one screen it opens.
 */
async function anotherCrewPhone(request: APIRequestContext, name: string) {
  const saved = await request.get("/api/offline-manifests/upcoming", {
    headers: ROLL_CALL_PROTOCOL_HEADERS,
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const { payloads } = (await saved.json()) as OfflineManifestUpcomingResponse;
  const copy = payloads.find((payload) =>
    payload.manifests.some((item) => item.trip.id === DEMO_TODAY_TRIP_ID),
  );
  const manifest = copy?.manifests.find((item) => item.checkpoint === "after_dive_1");
  const diver = manifest?.divers.find((item) => item.fullName === name);
  const crew = manifest?.crew.find((item) => item.fullName === name);
  const subject = diver ? { bookingId: diver.bookingId } : crew ? { crewPersonId: crew.id } : null;
  if (!copy?.snapshotId || !subject) throw new Error(`the saved copy has no ${name}`);
  const send = async (statement: {
    status: "boarded" | "not_boarded";
    observedEvidenceIds: string[];
    reconcilesEvidence?: true;
  }) => {
    const clientEventId = crypto.randomUUID();
    const response = await request.post("/api/offline-manifests/sync", {
      headers: ROLL_CALL_PROTOCOL_HEADERS,
      data: {
        events: [
          {
            ...subject,
            ...statement,
            clientEventId,
            tripId: DEMO_TODAY_TRIP_ID,
            checkpoint: "after_dive_1",
            snapshotId: copy.snapshotId,
            erasureEpochToken: copy.erasureEpochToken,
            snapshotSavedAt: E2E_FROZEN_CLOCK,
            occurredAt: E2E_FROZEN_CLOCK,
            meetingDay: copy.rollCallMeetingDay ?? 0,
          },
        ],
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    expect((await response.json()).results).toEqual([{ clientEventId, status: "applied" }]);
    return clientRollCallEvidenceId(clientEventId);
  };
  return {
    /** Counts the person before this phone has seen any other count; answers the evidence ID. */
    count: (status: "boarded" | "not_boarded") => send({ status, observedEvidenceIds: [] }),
    /** Confirms the person aboard after reading every statement named. */
    confirmAboard: (observedEvidenceIds: string[]) =>
      send({ status: "boarded", observedEvidenceIds, reconcilesEvidence: true }),
  };
}

// This proves browser reconnect behavior; it is not a physical-device field trial.
for (const role of ["diver", "crew"] as const) {
  for (const situation of ["fast aboard", "slow missing"] as const) {
    test(`${role} opposing evidence stays visible through ${situation} device reconnect`, async ({
      page,
      context,
      request,
    }) => {
      const started = performance.now();
      const mark = (name: string) =>
        console.log("causal reconnect step", name, Math.round(performance.now() - started));
      const personName = PERSON_NAME[role];
      await page.goto(MANIFEST_PATH, { waitUntil: "domcontentloaded" });
      await offlineCopySaved(page);
      mark("snapshot-saved");
      const [otherPhone] = await Promise.all([
        anotherCrewPhone(request, personName),
        page.goto(SAVED_COPY_PATH, {
          waitUntil: "domcontentloaded",
        }),
      ]);
      mark("both-copies-held");
      await openDeckDetails(page);
      await expect(page.getByText("Offline manifest", { exact: true })).toBeVisible();
      await openDeckPerson(page, personName);
      await savedCopySettled(page);
      // The rendered shell is already loaded; this case cuts transport
      // without a reload. Worker-cache reload has its own existing journey.
      await context.setOffline(true);
      mark("network-cut");
      // Device time changes affect capture only; the displayed meeting day
      // and rendered causal basis remain the ones the crew actually saw.
      await setDeviceClock(
        page,
        new Date(E2E_FROZEN_CLOCK).getTime() + (situation === "fast aboard" ? 15 : -15) * 60_000,
      );
      if (situation === "fast aboard") {
        await recordNamed(page, personName);
        await otherPhone.count("not_boarded");
      } else {
        const offlineRow = await savedDetails(page, personName, role);
        await offlineRow.getByText("Not back aboard?", { exact: true }).click();
        await offlineRow.getByRole("button", { name: "Mark not back aboard", exact: true }).click();
        await expect(page.locator('[data-deck-screen="receipt"]')).toContainText(
          staff("manifest.deck.savedMissing"),
        );
        await otherPhone.count("boarded");
      }
      // Change the offline clock again between tap and send.
      await setDeviceClock(page, new Date(E2E_FROZEN_CLOCK).getTime() - 7 * 60_000);
      const persisted = page.waitForResponse((response) => {
        const sent = response.request();
        return (
          sent.method() === "POST" &&
          new URL(response.url()).pathname === "/api/offline-manifests/sync" &&
          ((sent.postDataJSON() as { events?: unknown[] }).events?.length ?? 0) > 0
        );
      });
      await context.setOffline(false);
      mark("network-restored");
      const acknowledgement = await persisted;
      expect(acknowledgement.ok()).toBe(true);
      const settled = (await acknowledgement.json()) as {
        results: { status: string }[];
      };
      expect(
        settled.results.some(
          (result) => result.status === "applied" || result.status === "duplicate",
        ),
      ).toBe(true);
      mark("tap-persisted");
      await openEvidence(page);
      await expectBothStatements(page);
      mark("opposing-evidence-checked");
    });
  }
}

// Reconciliation begins with two phones' opposing counts already on the server. A live page and a
// saved copy meet only there, so each side of the journey has its own test and its own budget.
for (const role of ["diver", "crew"] as const) {
  test.describe(`${role} explicit reconciliation`, () => {
    const personName = PERSON_NAME[role];

    test("confirming aboard on the live page settles the conflict", async ({ page, request }) => {
      const otherPhone = await anotherCrewPhone(request, personName);
      await otherPhone.count("boarded");
      await otherPhone.count("not_boarded");
      await page.goto(MANIFEST_PATH, { waitUntil: "domcontentloaded" });
      await openEvidence(page);
      const resolve = confirmAboardButton(page);
      await expectBothStatements(page);
      await resolve.click();
      const receipt = page.locator('[data-deck-screen="receipt"]');
      await expect(receipt.getByRole("heading", { name: personName, exact: true })).toBeVisible();
      await expect(receipt).toContainText(staff("manifest.deck.savedAboard"));
      await expect(resolve).toHaveCount(0);
    });

    test("a second device's explicit resolution reaches a quiet saved copy", async ({
      page,
      context,
      request,
    }) => {
      const otherPhone = await anotherCrewPhone(request, personName);
      const statements = [await otherPhone.count("boarded"), await otherPhone.count("not_boarded")];
      await page.goto(MANIFEST_PATH, { waitUntil: "domcontentloaded" });
      await offlineCopySaved(page);
      await page.goto(SAVED_COPY_PATH, { waitUntil: "domcontentloaded" });
      await openEvidence(page);
      await expectBothStatements(page);
      const savedResolve = confirmAboardButton(page);
      await savedCopySettled(page);
      await context.setOffline(true);
      await otherPhone.confirmAboard(statements);
      // Cut off, the saved copy still holds the conflict it was given.
      await expect(savedResolve).toBeVisible();
      // No event was recorded on the saved device. Its reconnect still has
      // to fetch the other device's resolution; absence alone cannot pass.
      const quietReceipt = page.waitForResponse((response) => {
        const sent = response.request();
        if (
          sent.method() !== "POST" ||
          new URL(response.url()).pathname !== "/api/offline-manifests/sync"
        )
          return false;
        const batch = sent.postDataJSON() as { events?: unknown[]; refreshTripId?: string };
        return batch.refreshTripId === DEMO_TODAY_TRIP_ID && batch.events?.length === 0;
      });
      await context.setOffline(false);
      expect((await quietReceipt).ok()).toBe(true);
      // Headers can arrive before the saved copy commits the resolution.
      // Observe removal on Attention before navigating away, where the
      // control would disappear even if the old conflict data remained.
      const savedAttention = page.locator('[data-deck-screen="attention"]');
      await expect(savedAttention).toBeVisible();
      await expect(savedResolve).toHaveCount(0);
      await expect(savedAttention).toBeVisible();
      await openDeckPerson(page, personName);
      await expect(
        page
          .locator('[data-deck-screen="person"]')
          .getByText(staff("shared.presence.boarded"), { exact: true }),
      ).toBeVisible();
      await expect(savedResolve).toHaveCount(0);
    });
  });
}
