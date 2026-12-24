import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineRollCall,
  loadOfflineManifest,
  OfflineManifestError,
} from "@/features/boarding/offline";
import { savedCopy } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { offlineRollCallInput, queueRollCallOnPhone, refusedRollCallTaps } from "./queue-roll-call";

vi.mock("@/features/boarding/offline", async (original) => ({
  ...(await original<typeof import("@/features/boarding/offline")>()),
  loadOfflineManifest: vi.fn(),
  appendOfflineRollCall: vi.fn(),
}));

const load = vi.mocked(loadOfflineManifest);
const append = vi.mocked(appendOfflineRollCall);

const context = (meetingDay: number) => ({
  meetingDay,
  observedEvidenceIds: [],
  conflict: false,
  orderingUnknown: false,
  unknownMeetingDay: false,
  evidence: [],
});

/** A two-checkpoint copy whose diver and crew rows each carry their own saved day. */
function twoCheckpoints() {
  const envelope = savedCopy();
  const dock = envelope.snapshot.manifests[0];
  if (!dock) throw new Error("fixture missing manifest");
  const [first] = dock.divers;
  const [crew] = dock.crew;
  if (!first || !crew) throw new Error("fixture missing rows");
  first.rollCallContext = context(1);
  crew.rollCallContext = context(2);
  const afterDive = structuredClone(dock);
  afterDive.checkpoint = "after_dive_1";
  const [later] = afterDive.divers;
  const [laterCrew] = afterDive.crew;
  if (!later || !laterCrew) throw new Error("fixture missing rows");
  later.rollCallContext = context(3);
  laterCrew.rollCallContext = context(4);
  envelope.snapshot.manifests = [afterDive, dock];
  return { envelope, bookingId: first.bookingId, crewPersonId: crew.id };
}

function event(clientEventId: string): OfflineRollCallEvent {
  return {
    clientEventId,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "b-priya",
    checkpoint: "departure",
    status: "boarded",
    occurredAt: "2026-08-01T12:01:00.000Z",
    syncStatus: "pending",
  };
}

function withEvents(events: OfflineRollCallEvent[]): OfflineManifestEnvelope {
  const next = savedCopy();
  next.events = events;
  return next;
}

beforeEach(() => {
  load.mockReset();
  append.mockReset();
});

describe("offlineRollCallInput", () => {
  it("takes a diver's saved day from the checkpoint tapped, off the diver's own row", () => {
    const { envelope, bookingId } = twoCheckpoints();
    const input = offlineRollCallInput(
      envelope,
      { bookingId },
      { status: "boarded" },
      "departure",
      undefined,
    );
    expect(input).toMatchObject({
      bookingId,
      status: "boarded",
      checkpoint: "departure",
      meetingDay: 1,
      snapshotId: "snap-trip-1",
      snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    });
  });

  it("takes a crew member's saved day off the crew row", () => {
    const { envelope, crewPersonId } = twoCheckpoints();
    const input = offlineRollCallInput(
      envelope,
      { crewPersonId },
      { status: "not_boarded" },
      "after_dive_1",
      "picked up north",
    );
    expect(input).toMatchObject({
      crewPersonId,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      meetingDay: 4,
      note: "picked up north",
    });
  });
});

describe("queueRollCallOnPhone", () => {
  const tap = {
    tripId: "trip-1",
    checkpoint: "departure" as const,
    statement: { status: "boarded" as const },
    clientEventId: "live-1",
    observedEvidenceIds: ["server:seen-on-the-page"],
  };

  it("queues nothing with no copy on the phone", async () => {
    load.mockResolvedValue(null);
    expect(await queueRollCallOnPhone({ ...tap, subject: { bookingId: "b-priya" } })).toEqual({
      ok: false,
      reason: "no_copy",
    });
    expect(append).not.toHaveBeenCalled();
  });

  it("queues the tap under the live attempt's id, and hands back the newest event", async () => {
    load.mockResolvedValue(savedCopy());
    append.mockResolvedValue(withEvents([event("oldest"), event("older"), event("live-1")]));
    const outcome = await queueRollCallOnPhone({
      ...tap,
      subject: { bookingId: "b-priya" },
    });
    expect(append).toHaveBeenCalledWith(
      "trip-1",
      expect.objectContaining({
        bookingId: "b-priya",
        status: "boarded",
        clientEventId: "live-1",
        observedEvidenceIds: ["server:seen-on-the-page"],
      }),
    );
    expect(outcome).toEqual({ ok: true, event: event("live-1"), waiting: 3 });
  });

  it("counts only the taps still to send", async () => {
    load.mockResolvedValue(savedCopy());
    append.mockResolvedValue(
      withEvents([{ ...event("sent"), syncStatus: "applied" }, event("live-1")]),
    );
    expect(await queueRollCallOnPhone({ ...tap, subject: { bookingId: "b-priya" } })).toMatchObject(
      {
        waiting: 1,
      },
    );
  });

  it("calls a store answer without the tap an error", async () => {
    load.mockResolvedValue(savedCopy());
    append.mockResolvedValue(withEvents([]));
    expect(await queueRollCallOnPhone({ ...tap, subject: { bookingId: "b-priya" } })).toEqual({
      ok: false,
      reason: "error",
    });
  });

  it.each([
    [new OfflineManifestError("unavailable"), "no_copy"],
    [new OfflineManifestError("not_allowed"), "error"],
    [new OfflineManifestError("expired"), "error"],
    [new Error("disk full"), "error"],
    [Object.assign(new Error("not the store's"), { code: "not_allowed" }), "error"],
  ] as const)("reads a refusal of %s as %s", async (error, reason) => {
    load.mockResolvedValue(savedCopy());
    append.mockRejectedValue(error);
    expect(await queueRollCallOnPhone({ ...tap, subject: { bookingId: "b-priya" } })).toEqual({
      ok: false,
      reason,
    });
  });

  it.each([
    ["holds as blocked", "blocked", "b-priya", "blocked"],
    ["holds as ready", "ready", "b-priya", "error"],
    ["never held", "blocked", "b-booked-later", "error"],
  ] as const)("reads a refusal of a diver the copy %s", async (_, status, bookingId, reason) => {
    const copy = savedCopy();
    for (const diver of copy.snapshot.manifests[0]?.divers ?? []) diver.readiness.status = status;
    load.mockResolvedValue(copy);
    append.mockRejectedValue(new OfflineManifestError("not_allowed"));
    expect(await queueRollCallOnPhone({ ...tap, subject: { bookingId } })).toEqual({
      ok: false,
      reason,
    });
  });
});

it("counts a tap as refused when DiveDay rejected it or left it for review", () => {
  const events = [
    anOfflineRollCallEvent({ clientEventId: "waiting", syncStatus: "pending" }),
    anOfflineRollCallEvent({ clientEventId: "sent", syncStatus: "applied" }),
    anOfflineRollCallEvent({ clientEventId: "rejected", syncStatus: "rejected" }),
    anOfflineRollCallEvent({
      clientEventId: "for-review",
      syncStatus: "pending",
      reviewRequired: true,
    }),
  ];
  expect([...refusedRollCallTaps(events)]).toEqual(["rejected", "for-review"]);
});
