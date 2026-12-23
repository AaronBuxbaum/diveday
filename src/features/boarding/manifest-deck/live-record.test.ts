// @vitest-environment jsdom
import { offlineSyncRequest } from "@/test/offline-sync-request";
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineRollCall,
  loadOfflineManifest,
  saveOfflineManifest,
} from "@/features/boarding/offline";
import { payload } from "@/features/boarding/offline/store.test-support";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import { rollCallIntentKey } from "@/lib/boarding/roll-call-causality";
import { callArgs } from "@/test/mock-calls";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { type LiveTap, liveObservedEvidence, liveRollCallForm, recordLiveTap } from "./live-record";
import type { RollCallAction, RollCallResult } from "./roll-call-answer";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());

const manifest = payload.manifests[0];
const tripId = manifest.trip.id;
const nora = { bookingId: manifest.divers[0].bookingId };
const sal = { crewPersonId: manifest.crew[0].id };

const refusedLate = vi.fn();
const sentTogether = vi.fn();
const heard = { refusedLate, sentTogether };

beforeEach(() => {
  vi.mocked(requestBackgroundFlush).mockReset();
  refusedLate.mockReset();
  sentTogether.mockReset();
});

afterEach(async () => {
  vi.useRealTimers();
  server.resetHandlers();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("diveday-offline-manifests");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

function answering(answer: RollCallResult | Error = null) {
  return vi.fn<RollCallAction>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

function tap(action: RollCallAction, over: Partial<LiveTap> = {}): LiveTap {
  return {
    tripId,
    shopSlug: "blue-mantis",
    checkpoint: "departure",
    subject: nora,
    statement: { status: "boarded" },
    clientEventId: "00000000-0000-4000-8000-00000000000a",
    observedEvidenceIds: [],
    context: undefined,
    action,
    ...over,
  };
}

const queued = async () => (await loadOfflineManifest(tripId))?.events ?? [];

describe("a tap DiveDay answers", () => {
  it("is on this phone before it is sent, and marked sent once DiveDay has it", async () => {
    await saveOfflineManifest(payload);
    const before: unknown[] = [];
    const action = vi.fn<RollCallAction>(async () => {
      before.push(...(await queued()).map((event) => event.syncStatus));
      return {
        ok: true,
        eventId: "server-1",
        status: "boarded",
        observedAt: "2026-08-01T12:31:00.000Z",
        snapshotRevision: 7,
      };
    });
    expect(await recordLiveTap(tap(action), heard)).toEqual({
      ok: true,
      observedAt: "2026-08-01T12:31:00.000Z",
      eventId: "00000000-0000-4000-8000-00000000000a",
      pending: false,
    });
    expect(before).toEqual(["pending"]);
    expect(await queued()).toMatchObject([
      { syncStatus: "applied", syncedAtRevision: 7, storedOccurredAt: "2026-08-01T12:31:00.000Z" },
    ]);
    expect(requestBackgroundFlush).not.toHaveBeenCalled();
  });

  it.each(["not_ready", "boat_full", "superseded", "error"] as const)(
    "takes a %s refusal at its word and leaves nothing on the phone to send again",
    async (reason) => {
      await saveOfflineManifest(payload);
      expect(await recordLiveTap(tap(answering({ ok: false, reason })), heard)).toEqual({
        ok: false,
        reason,
      });
      expect(await queued()).toEqual([]);
      expect(requestBackgroundFlush).not.toHaveBeenCalled();
    },
  );

  it("reads an answer that says nothing as an error", async () => {
    expect(await recordLiveTap(tap(answering(null)), heard)).toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("waits as long as it takes on a phone that could not keep the tap", async () => {
    let settle: (value: RollCallResult) => void = () => {};
    const { promise: asked, resolve: heardAsk } = Promise.withResolvers<void>();
    const action: RollCallAction = () => {
      heardAsk();
      return new Promise((resolve) => {
        settle = resolve;
      });
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const outcome = recordLiveTap(tap(action), heard);
    await asked;
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    settle({ ok: false, reason: "boat_full" });
    expect(await outcome).toEqual({ ok: false, reason: "boat_full" });
  });

  it("still records on a phone that holds no copy of the trip", async () => {
    const action = answering({ ok: true, eventId: "server-1", status: "boarded" });
    expect(await recordLiveTap(tap(action), heard)).toMatchObject({ ok: true, pending: false });
    expect(action).toHaveBeenCalledTimes(1);
  });
});

describe("a tap with no answer", () => {
  it.each([
    ["the request never landed", new Error("Failed to fetch")],
    ["the reply was lost", { ok: false, reason: "unanswered" } as const],
  ])("waits on this phone when %s", async (_name, answer) => {
    await saveOfflineManifest(payload);
    expect(await recordLiveTap(tap(answering(answer)), heard)).toMatchObject({
      ok: true,
      pending: true,
    });
    expect(await queued()).toMatchObject([
      { clientEventId: "00000000-0000-4000-8000-00000000000a", syncStatus: "pending" },
    ]);
    expect(requestBackgroundFlush).toHaveBeenCalledTimes(1);
  });

  it("is a refusal, never a receipt, when the phone could not keep it either", async () => {
    expect(await recordLiveTap(tap(answering(new Error("Failed to fetch"))), heard)).toEqual({
      ok: false,
      reason: "error",
    });
    expect(requestBackgroundFlush).not.toHaveBeenCalled();
  });

  it("names a blocked diver as not ready when only this phone's copy could say so", async () => {
    await saveOfflineManifest({
      ...payload,
      manifests: [
        {
          ...manifest,
          divers: [{ ...manifest.divers[0], readiness: { status: "blocked", blockers: [] } }],
        },
      ],
    });
    expect(await recordLiveTap(tap(answering(new Error("Failed to fetch"))), heard)).toEqual({
      ok: false,
      reason: "not_ready",
    });
    expect(await queued()).toEqual([]);
  });

  it("never calls a ready diver blocked because this phone's copy was saved before they booked", async () => {
    await saveOfflineManifest({
      ...payload,
      manifests: [{ ...manifest, divers: manifest.divers.slice(1) }],
    });
    expect(await recordLiveTap(tap(answering(new Error("Failed to fetch"))), heard)).toEqual({
      ok: false,
      reason: "error",
    });
    expect(await queued()).toEqual([]);
  });
});

describe("a tap kept and sent under one id", () => {
  it("names the same meeting day on the phone as it sent DiveDay, so the later sync is the same event", async () => {
    // The copy was saved on day one of a two-day trip; the live page is on day two.
    const days = [
      { startsAt: "2026-08-01T12:00:00.000Z", endsAt: "2026-08-01T20:00:00.000Z" },
      { startsAt: "2026-08-02T12:00:00.000Z", endsAt: "2026-08-02T20:00:00.000Z" },
    ];
    await saveOfflineManifest({ ...payload, rollCallMeetingDay: 0, rollCallMeetingDays: days });
    const action = answering({ ok: false, reason: "unanswered" });
    const context: LiveTap["context"] = {
      meetingDay: 1,
      conflict: false,
      orderingUnknown: false,
      unknownMeetingDay: false,
      observedEvidenceIds: [],
      evidence: [],
    };
    await recordLiveTap(tap(action, { context }), heard);
    const sent = callArgs(action)[1];
    const [kept] = await queued();
    expect(
      rollCallIntentKey({
        checkpoint: "departure",
        status: "boarded",
        observedEvidenceIds: JSON.parse(String(sent.get("observedEvidenceIds"))),
        reconcilesEvidence: sent.get("reconcilesEvidence") === "true",
        meetingDay: Number(sent.get("meetingDay")),
      }),
    ).toBe(rollCallIntentKey(kept ?? { status: "none" }));
  });
});

describe("a tap DiveDay answers late", () => {
  async function late(answer: RollCallResult) {
    await saveOfflineManifest(payload);
    let settle: (value: RollCallResult) => void = () => {};
    const { promise: asked, resolve: heardAsk } = Promise.withResolvers<void>();
    const action: RollCallAction = () => {
      heardAsk();
      return new Promise((resolve) => {
        settle = resolve;
      });
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const outcome = recordLiveTap(tap(action), heard);
    const moved = vi.fn();
    void outcome.then(moved);
    await asked;
    vi.advanceTimersByTime(5_999);
    await new Promise((resolve) => setImmediate(resolve));
    expect(moved).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    const receipt = await outcome;
    vi.useRealTimers();
    settle(answer);
    return receipt;
  }

  it("lets the crew go on, then marks the kept tap sent", async () => {
    expect(await late({ ok: true, eventId: "server-1", status: "boarded" })).toMatchObject({
      ok: true,
      pending: true,
    });
    await vi.waitFor(async () => expect(await queued()).toMatchObject([{ syncStatus: "applied" }]));
    expect(refusedLate).not.toHaveBeenCalled();
  });

  it("says so when the late answer is a refusal, and withdraws the tap", async () => {
    expect(await late({ ok: false, reason: "not_ready" })).toMatchObject({
      ok: true,
      pending: true,
    });
    await vi.waitFor(() => expect(refusedLate).toHaveBeenCalledExactlyOnceWith("not_ready"));
    expect(await queued()).toEqual([]);
  });

  it("keeps the tap waiting, unannounced, when the late answer is silence", async () => {
    await late({ ok: false, reason: "unanswered" });
    await vi.waitFor(() => expect(requestBackgroundFlush).toHaveBeenCalled());
    expect(await queued()).toMatchObject([{ syncStatus: "pending" }]);
    expect(refusedLate).not.toHaveBeenCalled();
  });
});

describe("a tap made while earlier ones wait", () => {
  async function withOneWaiting() {
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, {
      ...sal,
      checkpoint: "departure",
      status: "boarded",
      clientEventId: "00000000-0000-4000-8000-000000000001",
    });
  }

  /** DiveDay's answer to the group, one verdict a tap. */
  function answerGroup(verdicts: Record<string, { status: "rejected"; reason: string }> = {}) {
    const sent: string[][] = [];
    server.use(
      http.post("*/api/offline-manifests/sync", async ({ request }) => {
        const body = offlineSyncRequest(await request.json());
        sent.push(body.events.map((event) => event.clientEventId));
        return HttpResponse.json(
          withRefreshedSyncFrame(
            payload,
            {
              results: body.events.map(({ clientEventId }) => ({
                clientEventId,
                ...(verdicts[clientEventId] ?? { status: "applied" as const }),
              })),
            },
            { events: body.events },
          ),
        );
      }),
    );
    return sent;
  }

  it("never keeps the crew waiting, and goes with them in the order they were made", async () => {
    await withOneWaiting();
    const sent = answerGroup();
    const action = answering({ ok: true, eventId: "unused", status: "boarded" });
    expect(await recordLiveTap(tap(action), heard)).toMatchObject({ ok: true, pending: true });
    await vi.waitFor(() => expect(sentTogether).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([
      ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-00000000000a"],
    ]);
    expect((await queued()).map((event) => event.syncStatus)).toEqual(["applied", "applied"]);
    expect(action).not.toHaveBeenCalled();
    expect(refusedLate).not.toHaveBeenCalled();
  });

  it.each([
    ["not_ready", "not_ready"],
    ["boat_full", "boat_full"],
    ["trip_unavailable", "error"],
  ] as const)(
    "says why when DiveDay refuses this one of the group as %s",
    async (reason, heardAs) => {
      await withOneWaiting();
      answerGroup({
        "00000000-0000-4000-8000-00000000000a": { status: "rejected", reason },
      });
      await recordLiveTap(tap(answering(new Error("not asked"))), heard);
      await vi.waitFor(() => expect(refusedLate).toHaveBeenCalledExactlyOnceWith(heardAs));
      expect(sentTogether).toHaveBeenCalledTimes(1);
    },
  );

  it("waits with them when there is still no signal", async () => {
    await withOneWaiting();
    server.use(http.post("*/api/offline-manifests/sync", () => HttpResponse.error()));
    expect(await recordLiveTap(tap(answering(new Error("not asked"))), heard)).toMatchObject({
      ok: true,
      pending: true,
    });
    await vi.waitFor(() => expect(requestBackgroundFlush).toHaveBeenCalledTimes(1));
    expect(await queued()).toHaveLength(2);
    expect(sentTogether).not.toHaveBeenCalled();
  });
});

describe("taking a mark back", () => {
  const undoOther = {
    statement: { status: "cleared" as const, retractsEventId: "server-event" },
  };

  it("asks DiveDay alone about another phone's mark, which this phone never held", async () => {
    await saveOfflineManifest(payload);
    const action = answering({ ok: true, eventId: "server-1", status: "cleared" });
    expect(await recordLiveTap(tap(action, undoOther), heard)).toMatchObject({ pending: false });
    expect(callArgs(action)[1].get("retractsEventId")).toBe("server-event");
    expect(await queued()).toEqual([]);
  });

  it("never says another phone's mark is taken back without an answer", async () => {
    await saveOfflineManifest(payload);
    expect(
      await recordLiveTap(tap(answering(new Error("Failed to fetch")), undoOther), heard),
    ).toEqual({ ok: false, reason: "error" });
    expect(await queued()).toEqual([]);
  });

  it("keeps this phone's own undo until there is signal", async () => {
    await saveOfflineManifest(payload);
    await recordLiveTap(
      tap(answering({ ok: true, eventId: "server-1", status: "boarded" })),
      heard,
    );
    const undo = tap(answering(new Error("Failed to fetch")), {
      clientEventId: "00000000-0000-4000-8000-00000000000b",
      statement: {
        status: "cleared",
        retractsClientEventId: "00000000-0000-4000-8000-00000000000a",
      },
    });
    expect(await recordLiveTap(undo, heard)).toMatchObject({ ok: true, pending: true });
    expect(await queued()).toMatchObject([
      { status: "boarded", syncStatus: "applied" },
      {
        status: "cleared",
        syncStatus: "pending",
        retractsClientEventId: "00000000-0000-4000-8000-00000000000a",
      },
    ]);
  });
});

describe("liveRollCallForm", () => {
  const context: LiveTap["context"] = {
    meetingDay: 1,
    conflict: false,
    orderingUnknown: false,
    unknownMeetingDay: false,
    observedEvidenceIds: ["server:one"],
    evidence: [],
    liveRecountProof: { snapshotId: "snap", witness: "seen", meetingDay: 1 },
  };

  it("names one diver and carries what the crew saw", () => {
    const form = liveRollCallForm(
      tap(answering(), {
        context,
        observedEvidenceIds: ["server:one"],
        note: "Swam to the other boat",
        observedAt: "2026-08-01T12:20:00.000Z",
      }),
    );
    expect(Object.fromEntries(form)).toEqual({
      bookingId: nora.bookingId,
      status: "boarded",
      clientEventId: "00000000-0000-4000-8000-00000000000a",
      observedEvidenceIds: '["server:one"]',
      meetingDay: "1",
      liveRecountProof: '{"snapshotId":"snap","witness":"seen","meetingDay":1}',
      reconcilesEvidence: "false",
      observedAt: "2026-08-01T12:20:00.000Z",
      note: "Swam to the other boat",
    });
  });

  it("names a crew member by person, and sends no observation time with a retraction", () => {
    const form = liveRollCallForm(
      tap(answering(), {
        subject: sal,
        statement: { status: "cleared", retractsClientEventId: "mine" },
        observedAt: "2026-08-01T12:20:00.000Z",
      }),
    );
    expect(Object.fromEntries(form)).toEqual({
      personId: sal.crewPersonId,
      status: "cleared",
      clientEventId: "00000000-0000-4000-8000-00000000000a",
      reconcilesEvidence: "false",
      retractsClientEventId: "mine",
    });
  });

  it("says a blocked diver is aboard only as a physical fact", () => {
    const form = liveRollCallForm(
      tap(answering(), {
        statement: { status: "boarded", physicalPresenceOnly: true, reconcilesEvidence: true },
      }),
    );
    expect(form.get("physicalPresenceOnly")).toBe("true");
    expect(form.get("reconcilesEvidence")).toBe("true");
  });
});

describe("liveObservedEvidence", () => {
  it("adds the mark an undo names, once", () => {
    expect(liveObservedEvidence(["server:a"], { status: "boarded" })).toEqual(["server:a"]);
    const undo = { status: "cleared" as const, retractsClientEventId: "mine" };
    expect(liveObservedEvidence(["server:a"], undo)).toEqual(["server:a", "client:mine"]);
    expect(liveObservedEvidence(["client:mine"], undo)).toEqual(["client:mine"]);
  });
});
