import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import { readReviewContext } from "./read-review-context";
import { payload } from "./view-fixtures.test-support";

const tenant = { shopSlug: "blue-mantis", round: 3 };

function event(overrides: Partial<OfflineRollCallEvent> = {}): OfflineRollCallEvent {
  return {
    clientEventId: "event-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "seat-1",
    checkpoint: "after_dive_1",
    status: "boarded",
    occurredAt: "2026-08-01T14:00:00.000Z",
    syncStatus: "pending",
    ...overrides,
  };
}

const witnessed = () => event({ rollCallWitness: "witness-1", meetingDay: 0 });

function json(body: unknown, ok = true) {
  return new Response(JSON.stringify(body), { status: ok ? 200 : 500 });
}

function answer(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("readReviewContext", () => {
  it("reads the current roster for the verified tenant, and asks no identity without a witness", async () => {
    const current = payload("trip-1", "Two-Tank Reef");
    const fetchMock = answer(json({ current }));
    const onIdentity = vi.fn();
    await expect(
      readReviewContext(event(), tenant, async () => tenant, onIdentity),
    ).resolves.toEqual(current);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/offline-manifests/review?tripId=trip-1");
    expect(onIdentity).not.toHaveBeenCalled();
  });

  it("names the witnessed diver before the roster, from the identity answer", async () => {
    const current = payload("trip-1", "Two-Tank Reef");
    const fetchMock = answer(
      json({ name: "Ready Diver", sameAssignment: true }),
      json({ current }),
    );
    const onIdentity = vi.fn();
    await readReviewContext(witnessed(), tenant, async () => tenant, onIdentity);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/offline-manifests/review/identity");
    expect(onIdentity).toHaveBeenCalledWith("Ready Diver", true);
  });

  it("reads a malformed identity answer as no name and a different assignment", async () => {
    answer(json({ name: 5, sameAssignment: "yes" }), json({ current: payload("trip-1", "T") }));
    const onIdentity = vi.fn();
    await readReviewContext(witnessed(), tenant, async () => tenant, onIdentity);
    expect(onIdentity).toHaveBeenCalledWith(null, false);
  });

  it("reads an identity answer that is no object the same way", async () => {
    answer(json("Ready Diver"), json({ current: payload("trip-1", "T") }));
    const onIdentity = vi.fn();
    await readReviewContext(witnessed(), tenant, async () => tenant, onIdentity);
    expect(onIdentity).toHaveBeenCalledWith(null, false);
  });

  it("stops when no shop is verified once the roster answers", async () => {
    answer(json({ current: payload("trip-1", "T") }));
    const gone = vi.fn().mockRejectedValue(new Error("no verified tenant"));
    await expect(readReviewContext(event(), tenant, gone, vi.fn())).rejects.toThrow(
      "no verified tenant",
    );
  });

  it("stops when the identity read fails, before the roster is asked", async () => {
    const fetchMock = answer(json({}, false));
    await expect(
      readReviewContext(witnessed(), tenant, async () => tenant, vi.fn()),
    ).rejects.toThrow("identity unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a roster read that failed", async () => {
    answer(json({}, false));
    await expect(readReviewContext(event(), tenant, async () => tenant, vi.fn())).rejects.toThrow(
      "review unavailable",
    );
  });

  it("refuses an answer that arrives after the tenant changed, or names no roster or another shop", async () => {
    const current = payload("trip-1", "Two-Tank Reef");
    for (const [reviewTenant, body] of [
      [async () => ({ ...tenant, round: 4 }), { current }],
      [async () => ({ ...tenant, shopSlug: "reef-runners" }), { current }],
      [async () => tenant, {}],
      [async () => tenant, { current: { ...current, shop: { ...current.shop, slug: "x" } } }],
    ] as const) {
      answer(json(body));
      await expect(readReviewContext(event(), tenant, reviewTenant, vi.fn())).rejects.toThrow(
        "tenant changed",
      );
    }
  });

  it("refuses an identity answer that arrives after the tenant changed", async () => {
    answer(json({ name: "Ready Diver", sameAssignment: true }));
    const onIdentity = vi.fn();
    await expect(
      readReviewContext(witnessed(), tenant, async () => ({ ...tenant, round: 4 }), onIdentity),
    ).rejects.toThrow("tenant changed");
    expect(onIdentity).not.toHaveBeenCalled();
  });
});
