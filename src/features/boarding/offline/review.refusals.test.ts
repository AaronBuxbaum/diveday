// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { setOfflineBlobStore } from "./blob-store";
import {
  completeOfflineRollCallConfirmation,
  discardOfflineRollCallReview,
  prepareOfflineRollCallConfirmation,
  releaseOfflineRollCallConfirmation,
  selectOfflineRollCallDay,
} from "./review";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  persistEnvelope,
  saveOfflineManifest,
} from "./storage";
import { payload } from "./store.test-support";

const tripId = payload.manifests[0].trip.id;
const { bookingId } = payload.manifests[0].divers[0];
const context = { snapshotId: "s-1", meetingDay: 0, witness: "proof" };
let tenantRound: number;

beforeEach(async () => {
  setOfflineBlobStore(memoryBlobStore());
  tenantRound = await beginOfflineTenantVerificationRound();
});
afterEach(() => setOfflineBlobStore(undefined));

const reviewed = (overrides: Partial<OfflineRollCallEvent> = {}) =>
  anOfflineRollCallEvent({
    tripId,
    bookingId,
    clientEventId: "reviewed",
    reviewRequired: true,
    rejectionReason: "review_required",
    ...overrides,
  });

async function saveWith(...events: OfflineRollCallEvent[]) {
  await persistEnvelope({ ...(await saveOfflineManifest(payload)), events });
}

const savedEvents = async () => (await loadOfflineManifest(tripId))?.events;

describe.each([
  [
    "preparing",
    (shopSlug: string, eventId: string) =>
      prepareOfflineRollCallConfirmation({
        tripId,
        eventId,
        status: "boarded",
        shopSlug,
        tenantRound,
        context,
      }),
  ],
  [
    "completing",
    (shopSlug: string, eventId: string) =>
      completeOfflineRollCallConfirmation({
        tripId,
        eventId,
        confirmationId: "c-1",
        shopSlug,
        tenantRound,
      }),
  ],
  [
    "releasing",
    (shopSlug: string, eventId: string) =>
      releaseOfflineRollCallConfirmation({
        tripId,
        eventId,
        confirmationId: "c-1",
        shopSlug,
        tenantRound,
      }),
  ],
  [
    "discarding",
    (shopSlug: string, eventId: string) =>
      discardOfflineRollCallReview(tripId, eventId, shopSlug, tenantRound),
  ],
])("%s a review", (_name, act) => {
  it("is refused with no copy, on another shop's copy, and for a tap the copy does not hold", async () => {
    await expect(act("blue-mantis", "reviewed")).rejects.toMatchObject({ code: "shop_changed" });
    const events = [
      reviewed({ reviewConfirmation: { clientEventId: "c-1", status: "boarded", context } }),
    ];
    await saveWith(...events);
    await expect(act("reef-runners", "reviewed")).rejects.toMatchObject({ code: "shop_changed" });
    await expect(act("blue-mantis", "someone-else")).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect(await savedEvents()).toEqual(events);
  });

  it("is refused for a tap that is not in review", async () => {
    const events = [reviewed({ reviewRequired: undefined, rejectionReason: undefined })];
    await saveWith(...events);
    await expect(act("blue-mantis", "reviewed")).rejects.toMatchObject({ code: "not_allowed" });
    expect(await savedEvents()).toEqual(events);
  });

  it("is refused for a tap never in review that still holds a confirmation", async () => {
    const reviewConfirmation = { clientEventId: "c-1", status: "boarded" as const, context };
    const events = [
      reviewed({ reviewRequired: undefined, rejectionReason: undefined, reviewConfirmation }),
    ];
    await saveWith(...events);
    await expect(act("blue-mantis", "reviewed")).rejects.toMatchObject({ code: "not_allowed" });
    expect(await savedEvents()).toEqual(events);
  });
});

it("a settled review keeps its confirmation, which a late release cannot take back", async () => {
  const reviewConfirmation = { clientEventId: "c-1", status: "boarded" as const, context };
  const settled = reviewed({ reviewConfirmation, reviewResolution: "confirmed" });
  await saveWith(settled);
  const review = { tripId, eventId: "reviewed", shopSlug: "blue-mantis", tenantRound };
  const refused = { code: "not_allowed" };
  await expect(
    releaseOfflineRollCallConfirmation({ ...review, confirmationId: "c-1" }),
  ).rejects.toMatchObject(refused);
  await expect(
    prepareOfflineRollCallConfirmation({ ...review, status: "boarded", context }),
  ).rejects.toMatchObject(refused);
  expect(await savedEvents()).toEqual([settled]);
});

it("completes only under the confirmation it prepared", async () => {
  await saveWith(
    reviewed({ reviewConfirmation: { clientEventId: "c-1", status: "boarded", context } }),
  );
  const complete = (confirmationId: string) =>
    completeOfflineRollCallConfirmation({
      tripId,
      eventId: "reviewed",
      confirmationId,
      shopSlug: "blue-mantis",
      tenantRound,
    });
  await expect(complete("c-2")).rejects.toMatchObject({ code: "not_allowed" });
  expect((await complete("c-1")).events[0].reviewResolution).toBe("confirmed");
});

it("discarding one review holds what depended on it, and leaves an unrelated tap as it was", async () => {
  const dependent = reviewed({
    clientEventId: "dependent",
    reviewRequired: undefined,
    rejectionReason: undefined,
    observedEvidenceIds: ["client:reviewed"],
  });
  const worded = { ...dependent, clientEventId: "worded", rejectionReason: "trip_unavailable" };
  const unrelated = reviewed({
    clientEventId: "unrelated",
    reviewRequired: undefined,
    rejectionReason: undefined,
  });
  await saveWith(reviewed(), dependent, worded, unrelated);
  await discardOfflineRollCallReview(tripId, "reviewed", "blue-mantis", tenantRound);
  expect(await savedEvents()).toEqual([
    { ...dependent, reviewRequired: true, rejectionReason: "causal_dependency_unresolved" },
    { ...worded, reviewRequired: true },
    unrelated,
  ]);
});

describe("choosing the meeting day roll call is for", () => {
  const day = { startsAt: "2026-08-01T13:00:00.000Z", endsAt: "2026-08-01T16:30:00.000Z" };

  it("needs a copy", async () => {
    await expect(selectOfflineRollCallDay(tripId, 0)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("takes only a day the course has", async () => {
    await saveOfflineManifest({ ...payload, rollCallMeetingDays: [day, day] });
    for (const wrong of [-1, 2, 0.5])
      await expect(selectOfflineRollCallDay(tripId, wrong)).rejects.toMatchObject({
        code: "not_allowed",
      });
    await selectOfflineRollCallDay(tripId, 1);
    expect((await loadOfflineManifest(tripId))?.selectedRollCallMeetingDay).toBe(1);
  });

  it("knows one day on a copy that lists none", async () => {
    await saveOfflineManifest(payload);
    await expect(selectOfflineRollCallDay(tripId, 1)).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect((await selectOfflineRollCallDay(tripId, 0)).selectedRollCallMeetingDay).toBe(0);
  });
});
