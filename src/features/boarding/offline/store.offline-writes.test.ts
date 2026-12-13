// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  OfflineManifestPayload,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { purgeAsVerifiedShop } from "@/test/offline-manifest-purge";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { appendOfflineArrival, appendOfflineRollCall, syncOfflineManifest } from "./queue";
import { loadOfflineManifest, saveOfflineManifest } from "./storage";
import {
  DAY_MS,
  EXPIRED_PAST_GRACE,
  FROZEN_MS,
  otherShopPayload,
  patchStoredExpiresAt,
  payload,
} from "./store.test-support";

// A trip with a diver who is not ready at departure (an uncleared medical,
// say), saved with both a "departure" and an "after_dive_1" checkpoint — for
// the dive-domain-expert regression below (invariant 2).
const blockedDiverPayload: OfflineManifestPayload = {
  shop: payload.shop,
  manifests: [
    {
      ...payload.manifests[0],
      checkpoint: "departure",
      divers: [
        { ...payload.manifests[0].divers[0], readiness: { status: "blocked", blockers: [] } },
      ],
    },
    {
      ...payload.manifests[0],
      checkpoint: "after_dive_1",
      divers: [
        { ...payload.manifests[0].divers[0], readiness: { status: "blocked", blockers: [] } },
      ],
    },
  ],
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

afterEach(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("failed to reset IndexedDB"));
    }),
);

describe("appendOfflineRollCall", () => {
  // H-20260814-where-diveday-sit-between. The crew half goes through the same door as the diver half — same
  // lock, same expiry stop rule, same store — and differs only in which
  // subject field the event carries.
  it("queues a crew result under its person id, with no booking id anywhere on it", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);

    const envelope = await appendOfflineRollCall(tripId, {
      crewPersonId: payload.manifests[0].crew[0].id,
      checkpoint: "departure",
      status: "boarded",
    });

    expect(envelope.events).toHaveLength(1);
    expect(envelope.events[0]).toMatchObject({
      crewPersonId: "33333333-3333-3333-3333-333333333333",
      status: "boarded",
      syncStatus: "pending",
    });
    expect(envelope.events[0].bookingId).toBeUndefined();
    // And it survives the encrypt/decrypt round trip, which is the only form
    // the sync route will ever see it in.
    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded?.events[0].crewPersonId).toBe("33333333-3333-3333-3333-333333333333");
  });

  // An event nobody can attribute is worse than no event: it persists, it
  // syncs, and it is a claim about the one thing this surface exists to
  // record. `offlineRollCallSubject` answers null for both shapes and this
  // refuses rather than writing one.
  it("refuses an event that names neither subject, or both", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);

    await expect(
      appendOfflineRollCall(tripId, { checkpoint: "departure", status: "boarded" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    await expect(
      appendOfflineRollCall(tripId, {
        bookingId: payload.manifests[0].divers[0].bookingId,
        crewPersonId: payload.manifests[0].crew[0].id,
        checkpoint: "departure",
        status: "boarded",
      }),
    ).rejects.toMatchObject({ code: "not_allowed" });

    expect((await loadOfflineManifest(tripId))?.events).toEqual([]);
  });

  it("refuses a crew member who is not on the saved copy, in both directions", async () => {
    const copy: OfflineManifestPayload = {
      ...payload,
      manifests: [
        {
          ...payload.manifests[0],
          crew: [{ id: "crew-sal", fullName: "Sal Moretti", roles: ["captain"] }],
        },
      ],
    };
    const tripId = copy.manifests[0].trip.id;
    await saveOfflineManifest(copy);

    for (const status of ["boarded", "not_boarded"] as const) {
      await expect(
        appendOfflineRollCall(tripId, {
          crewPersonId: "33333333-3333-3333-3333-333333333333",
          checkpoint: "departure",
          status,
        }),
      ).rejects.toMatchObject({ code: "not_allowed" });
    }
    expect((await loadOfflineManifest(tripId))?.events).toEqual([]);
  });

  it("refuses to record a new roll call against a snapshot kept alive past its expiry", async () => {
    // A record preserved past retention (because it still has an unsynced
    // event) is not a boarding source — the H-20260724-product-now-uses-explicit stop rule treats expired the
    // same as missing, even though loadOfflineManifest keeps serving it so
    // the pending evidence can still reconcile.
    //
    // Patching the stored record's plaintext expiresAt (as the loadOfflineManifest
    // tests above do) wouldn't reach this: appendOfflineRollCall checks the
    // *embedded* snapshot.expiresAt, a separate copy inside the encrypted
    // envelope. Record the first event against a normal, unexpired snapshot,
    // then re-save (carrying that event forward, as saveOfflineManifest
    // always does) against a trip that ended eight days ago — one day past the
    // 7-day post-trip window, so the new snapshot's expiresAt is genuinely in
    // the past, exactly as real wall-clock expiry would leave it, and still
    // comfortably inside the pending-event grace window (past *that* the
    // record is deleted outright and the refusal below would be "unavailable"
    // rather than "expired" — see the case after this one).
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    const longOverTrip: OfflineManifestPayload = {
      ...payload,
      manifests: [
        {
          ...payload.manifests[0],
          trip: {
            ...payload.manifests[0].trip,
            endsAt: new Date(FROZEN_MS - 8 * DAY_MS).toISOString(),
          },
        },
      ],
    };
    await saveOfflineManifest(longOverTrip);

    await expect(
      appendOfflineRollCall(tripId, {
        bookingId: payload.manifests[0].divers[0].bookingId,
        checkpoint: "departure",
        status: "boarded",
      }),
    ).rejects.toMatchObject({ code: "expired" });

    // The earlier pending event survives untouched — refusing a new one
    // doesn't discard evidence already recorded.
    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded?.events).toHaveLength(1);
  });

  // Past the ceiling the record is not "expired", it is gone — so the refusal
  // a captain's tap produces changes too. `OfflineManifestView` is what turns
  // that into something readable: it repaints instead of leaving a roster on
  // screen whose buttons all raise this.
  it("refuses with unavailable, not expired, once the ceiling has discarded the record", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    await patchStoredExpiresAt(tripId, EXPIRED_PAST_GRACE);

    await expect(
      appendOfflineRollCall(tripId, {
        bookingId: payload.manifests[0].divers[0].bookingId,
        checkpoint: "departure",
        status: "not_boarded",
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  // Readiness gates boarding at
  // departure only. OfflineManifestView renders a live "Board" button after
  // any numbered dive regardless of the saved readiness snapshot
  // (`ready || !isDeparture`) — this is the store-level guarantee that
  // actually recording that tap succeeds as a pure headcount, rather than
  // silently rejecting an action the UI implied would work.
  it("refuses to board a not-ready diver at departure but allows it after a numbered dive", async () => {
    const tripId = blockedDiverPayload.manifests[0].trip.id;
    const bookingId = blockedDiverPayload.manifests[0].divers[0].bookingId;
    await saveOfflineManifest(blockedDiverPayload);

    await expect(
      appendOfflineRollCall(tripId, {
        bookingId,
        checkpoint: "departure",
        status: "boarded",
      }),
    ).rejects.toMatchObject({ code: "not_allowed" });

    // Same diver, same unresolved readiness — a pure headcount after dive 1
    // must succeed, matching what the "Board" button implies is possible.
    const envelope = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "after_dive_1",
      status: "boarded",
    });
    const event = envelope.events.find((entry) => entry.checkpoint === "after_dive_1");
    expect(event?.status).toBe("boarded");
    expect(event?.syncStatus).toBe("pending");

    // "not_boarded" is always allowed regardless of checkpoint or readiness.
    const notBoarded = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    expect(
      notBoarded.events.find(
        (entry) => entry.checkpoint === "departure" && entry.status === "not_boarded",
      ),
    ).toBeDefined();
  });
});

describe("syncOfflineManifest", () => {
  it("marks a pending event applied once the server accepts it", async () => {
    await saveOfflineManifest(payload);
    const envelope = await appendOfflineRollCall(payload.manifests[0].trip.id, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    const pendingEvent = envelope.events[0];
    expect(pendingEvent.syncStatus).toBe("pending");

    server.use(
      http.post("/api/offline-manifests/sync", async ({ request }) => {
        const body = (await request.json()) as { events: OfflineRollCallEvent[] };
        expect(body.events).toHaveLength(1);
        expect(body.events[0].clientEventId).toBe(pendingEvent.clientEventId);
        return HttpResponse.json(
          withRefreshedSyncFrame(
            payload,
            {
              results: [{ clientEventId: pendingEvent.clientEventId, status: "applied" }],
            },
            { events: envelope.events },
          ),
        );
      }),
    );

    const synced = await syncOfflineManifest(payload.manifests[0].trip.id);
    expect(synced?.events[0].syncStatus).toBe("applied");

    const reloaded = await loadOfflineManifest(payload.manifests[0].trip.id);
    expect(reloaded?.events[0].syncStatus).toBe("applied");
  });

  it("marks a rejected event with the server's reason instead of silently dropping it", async () => {
    await saveOfflineManifest(payload);
    const envelope = await appendOfflineRollCall(payload.manifests[0].trip.id, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "boarded",
    });
    const pendingEvent = envelope.events[0];

    server.use(
      http.post("/api/offline-manifests/sync", () =>
        HttpResponse.json(
          withRefreshedSyncFrame(
            payload,
            {
              results: [
                {
                  clientEventId: pendingEvent.clientEventId,
                  status: "rejected",
                  reason: "stale_readiness",
                },
              ],
            },
            { events: envelope.events },
          ),
        ),
      ),
    );

    const synced = await syncOfflineManifest(payload.manifests[0].trip.id);
    expect(synced?.events[0].syncStatus).toBe("rejected");
    expect(synced?.events[0].rejectionReason).toBe("stale_readiness");
  });

  it("throws instead of silently discarding pending events when the server errors", async () => {
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(payload.manifests[0].trip.id, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });

    server.use(
      http.post("/api/offline-manifests/sync", () => new HttpResponse(null, { status: 500 })),
    );

    await expect(syncOfflineManifest(payload.manifests[0].trip.id)).rejects.toMatchObject({
      code: "sync_unreachable",
    });

    const reloaded = await loadOfflineManifest(payload.manifests[0].trip.id);
    expect(reloaded?.events[0].syncStatus).toBe("pending");
  });
});

// ADR 20260907-the-counter-survives-offline: arrivals share encryption and transport, not queues.
describe("appendOfflineArrival", () => {
  const tripId = payload.manifests[0].trip.id;
  const bookingId = payload.manifests[0].divers[0].bookingId;

  it("queues an arrival against a seat this copy knows about", async () => {
    await saveOfflineManifest(payload);
    const envelope = await appendOfflineArrival(tripId, { bookingId, status: "arrived" });
    expect(envelope.arrivalEvents).toHaveLength(1);
    expect(envelope.arrivalEvents?.[0]).toMatchObject({
      bookingId,
      status: "arrived",
      syncStatus: "pending",
      snapshotId: envelope.snapshot.snapshotId,
    });
    // Nothing landed in roll call's queue: the two never share an array.
    expect(envelope.events).toHaveLength(0);

    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded?.arrivalEvents).toHaveLength(1);
  });

  it("refuses a seat this copy has never heard of", async () => {
    await saveOfflineManifest(payload);
    await expect(
      appendOfflineArrival(tripId, {
        bookingId: "99999999-9999-9999-9999-999999999999",
        status: "arrived",
      }),
    ).rejects.toMatchObject({ code: "not_allowed" });
  });

  // A copy retained only for unsent evidence remains readable but accepts no new taps.
  it("refuses to record against a copy kept alive past its own expiry", async () => {
    // The *embedded* expiry, not the stored plaintext one: `appendOfflineArrival`
    // reads `snapshot.expiresAt` from inside the encrypted envelope, so this
    // re-saves against a trip that ended eight days ago — one day past the
    // 7-day post-trip window — exactly as the roll-call sibling above does.
    await saveOfflineManifest(payload);
    await appendOfflineArrival(tripId, { bookingId, status: "arrived" });
    await saveOfflineManifest({
      ...payload,
      manifests: [
        {
          ...payload.manifests[0],
          trip: {
            ...payload.manifests[0].trip,
            endsAt: new Date(FROZEN_MS - 8 * DAY_MS).toISOString(),
          },
        },
      ],
    });
    await expect(
      appendOfflineArrival(tripId, { bookingId, status: "cleared" }),
    ).rejects.toMatchObject({ code: "expired" });
    // And the arrival already queued survives the refusal.
    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded?.arrivalEvents).toHaveLength(1);
  });

  it("syncs alongside roll call in one round trip, and marks each queue's own results", async () => {
    await saveOfflineManifest(payload);
    const withRollCall = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    const withArrival = await appendOfflineArrival(tripId, { bookingId, status: "arrived" });
    const rollCallId = withRollCall.events[0].clientEventId;
    const arrivalId = withArrival.arrivalEvents?.[0]?.clientEventId;
    if (!arrivalId) throw new Error("fixture arrival missing");

    server.use(
      http.post("/api/offline-manifests/sync", async ({ request }) => {
        const body = (await request.json()) as {
          events: OfflineRollCallEvent[];
          arrivalEvents: Array<{ clientEventId: string; status: string }>;
        };
        // One POST, three arrays, and the counter's tap is in its own.
        expect(body.events).toHaveLength(1);
        expect(body.arrivalEvents).toHaveLength(1);
        expect(body.arrivalEvents[0].status).toBe("arrived");
        return HttpResponse.json(
          withRefreshedSyncFrame(
            payload,
            {
              results: [
                { clientEventId: rollCallId, status: "applied" },
                { clientEventId: arrivalId, status: "rejected", reason: "not_ready" },
              ],
            },
            { events: withRollCall.events },
          ),
        );
      }),
    );

    const synced = await syncOfflineManifest(tripId);
    expect(synced?.events[0].syncStatus).toBe("applied");
    expect(synced?.arrivalEvents?.[0]).toMatchObject({
      syncStatus: "rejected",
      rejectionReason: "not_ready",
    });
  });

  /**
   * A record still holding a queued arrival is evidence this device has not
   * delivered, so the cross-shop purge must leave it alone — the same reprieve
   * an unsynced roll call gets, for the same reason.
   */
  it("holds a foreign shop's record against the purge while its arrival is unsent", async () => {
    await saveOfflineManifest(otherShopPayload);
    const otherTripId = otherShopPayload.manifests[0].trip.id;
    await appendOfflineArrival(otherTripId, {
      bookingId: otherShopPayload.manifests[0].divers[0].bookingId,
      status: "arrived",
    });
    await purgeAsVerifiedShop("blue-mantis");
    expect(await loadOfflineManifest(otherTripId)).not.toBeNull();
  });
});
