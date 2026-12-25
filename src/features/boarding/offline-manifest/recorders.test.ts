import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendOfflineRollCall, OfflineManifestError } from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { mustExist } from "@/lib/platform/must-exist";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { type DeviceWriteEvent, deviceWritesReducer, NO_DEVICE_WRITES } from "./device-writes";
import { offlineRecorders } from "./recorders";
import { savedCopy } from "./section-fixtures.test-support";

vi.mock("@/features/boarding/offline", async (original) => ({
  ...(await original<typeof import("@/features/boarding/offline")>()),
  appendOfflineRollCall: vi.fn(),
  appendOfflineChecklistCheck: vi.fn(),
  appendOfflineArrival: vi.fn(),
}));

const t = offlineManifestTranslator("en-US");
const append = vi.mocked(appendOfflineRollCall);

const tapped = () => ({
  ...savedCopy(),
  events: [anOfflineRollCallEvent({ bookingId: "b-priya" })],
});

function recorders({
  expired = false,
  checkpoint = "after_dive_1" as const,
  envelope = savedCopy(),
} = {}) {
  const spies = {
    setNoteDrafts: vi.fn(),
    dispatchWrites: vi.fn<(event: DeviceWriteEvent) => void>(),
    dispatchSaved: vi.fn(),
    setMessage: vi.fn(),
    reconcile: vi.fn(async () => {}),
  };
  const taps = offlineRecorders({
    t,
    tripId: "trip-1",
    envelope,
    checkpoint,
    expired,
    noteDrafts: { "b-priya": "  surfaced north  " },
    ...spies,
  });
  return { taps, spies };
}

/** The busy roll-call row once the tap's last event has run on a page where `current` is busy. */
function busyAfterTap(dispatch: { mock: { calls: [DeviceWriteEvent][] } }, current: string) {
  const last = mustExist(dispatch.mock.calls.at(-1), "the tap's last event")[0];
  const writing = { busy: { ...NO_DEVICE_WRITES.busy, booking: current }, active: 1 };
  return deviceWritesReducer(writing, last).busy.booking;
}

beforeEach(() => {
  append.mockReset();
  vi.stubGlobal("navigator", { onLine: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("offlineRecorders' roll-call tap", () => {
  it("queues nothing on an expired copy, and says why", async () => {
    const { taps, spies } = recorders({ expired: true });
    await taps.record({ bookingId: "b-priya" }, { status: "not_boarded" });
    expect(append).not.toHaveBeenCalled();
    expect(spies.setMessage).toHaveBeenCalledWith(
      t("shared.offlineManifest.single.record.expiredCannotRecord"),
    );
  });

  it("carries the row's sentence on a not-aboard after a dive, and clears the draft once it went", async () => {
    append.mockResolvedValue(tapped());
    const { taps, spies } = recorders();
    await taps.record({ bookingId: "b-priya" }, { status: "not_boarded" });
    expect(append).toHaveBeenCalledWith(
      "trip-1",
      expect.objectContaining({
        bookingId: "b-priya",
        status: "not_boarded",
        note: "surfaced north",
      }),
    );
    expect(spies.setNoteDrafts).toHaveBeenCalledTimes(1);
    expect(spies.setMessage).toHaveBeenCalledWith(t("shared.offlineManifest.single.record.saved"));
    expect(busyAfterTap(spies.dispatchWrites, "b-priya")).toBeNull();
  });

  it("says the store's refusal in its own words and keeps the draft", async () => {
    append.mockRejectedValue(new OfflineManifestError("not_allowed"));
    const { taps, spies } = recorders();
    await taps.record({ bookingId: "b-priya" }, { status: "not_boarded" });
    expect(spies.setMessage).toHaveBeenCalledWith(
      t("shared.offlineManifest.single.record.notAllowed"),
    );
    expect(spies.setNoteDrafts).not.toHaveBeenCalled();
    expect(busyAfterTap(spies.dispatchWrites, "b-priya")).toBeNull();
  });
});

/**
 * Captain review S2: on a link that carries nothing a sync takes its whole
 * deadline, and each tap held its row busy for it while the mark was already
 * safe on the phone. Counting a boat back aboard, every name froze.
 */
describe("offlineRecorders on a link that answers nothing", () => {
  beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));

  it("frees the row once the tap is on the phone, without waiting for the sync", async () => {
    append.mockResolvedValue(tapped());
    const { taps, spies } = recorders();
    spies.reconcile.mockImplementation(() => new Promise<void>(() => {}));

    await taps.record({ bookingId: "b-priya" }, { status: "boarded" });

    expect(spies.reconcile).toHaveBeenCalledTimes(1);
    expect(busyAfterTap(spies.dispatchWrites, "b-priya")).toBeNull();
    expect(spies.setMessage).toHaveBeenLastCalledWith(
      t("shared.offlineManifest.single.record.saved"),
    );
  });

  it("clears only its own row, never the one tapped after it", async () => {
    append.mockResolvedValue(tapped());
    const { taps, spies } = recorders();

    await taps.record({ bookingId: "b-priya" }, { status: "boarded" });

    expect(busyAfterTap(spies.dispatchWrites, "b-ben")).toBe("b-ben");
  });
});

it("captures known queued predecessors even beside an unnameable older saved statement", async () => {
  const envelope = savedCopy();
  envelope.snapshot.manifests[0].checkpoint = "after_dive_1";
  const row = envelope.snapshot.manifests
    .find((item) => item.checkpoint === "after_dive_1")
    ?.divers.find((item) => item.bookingId === "b-priya");
  if (!row) throw new Error("fixture missing diver");
  row.rollCall = {
    state: "boarded",
    occurredAt: envelope.snapshot.savedAt,
    recordedByName: "Older crew",
  };
  const clientEventId = "10000000-0000-4000-8000-000000000001";
  envelope.events.push({
    clientEventId,
    snapshotId: envelope.snapshot.snapshotId,
    snapshotSavedAt: envelope.snapshot.savedAt,
    tripId: "trip-1",
    bookingId: "b-priya",
    checkpoint: "after_dive_1",
    status: "boarded",
    meetingDay: 0,
    occurredAt: envelope.snapshot.savedAt,
    syncStatus: "pending",
    observedEvidenceIds: [],
  });
  append.mockResolvedValue(envelope);
  const { taps } = recorders({ envelope });
  await taps.record({ bookingId: "b-priya" }, { status: "boarded" });
  expect(append).toHaveBeenCalledWith(
    "trip-1",
    expect.objectContaining({
      observedEvidenceIds: [`client:${clientEventId}`],
      meetingDay: undefined,
    }),
  );
});

it("does not invent day zero for an older multi-day copy without a captured server day", async () => {
  const envelope = savedCopy();
  envelope.snapshot.manifests[0].checkpoint = "after_dive_1";
  envelope.snapshot.rollCallDayBoundaries = ["2026-08-02T00:00:00.000Z"];
  append.mockResolvedValue(envelope);
  const { taps } = recorders({ envelope });
  await taps.record({ bookingId: "b-priya" }, { status: "not_boarded" });
  expect(append).toHaveBeenCalledWith(
    "trip-1",
    expect.objectContaining({ meetingDay: undefined, observedEvidenceIds: [] }),
  );
});

it("captures the displayed selected day without reusing the previous day's positive evidence", async () => {
  const envelope = savedCopy();
  envelope.snapshot.manifests[0].checkpoint = "after_dive_1";
  envelope.snapshot.rollCallDayBoundaries = ["2026-08-02T00:00:00.000Z"];
  envelope.snapshot.rollCallMeetingDay = 0;
  envelope.snapshot.selectedRollCallMeetingDay = 1;
  const row = envelope.snapshot.manifests[0].divers[0];
  row.rollCallContext = {
    meetingDay: 0,
    conflict: false,
    orderingUnknown: false,
    unknownMeetingDay: false,
    observedEvidenceIds: ["server:10000000-0000-4000-8000-000000000001"],
    evidence: [
      {
        id: "server:10000000-0000-4000-8000-000000000001",
        status: "boarded",
        recordedByName: "Earlier crew",
        occurredAt: envelope.snapshot.savedAt,
        note: null,
        meetingDay: 0,
      },
    ],
  };
  append.mockResolvedValue(envelope);
  const { taps } = recorders({ envelope });
  await taps.record({ bookingId: row.bookingId }, { status: "not_boarded" });
  expect(append).toHaveBeenCalledWith(
    "trip-1",
    expect.objectContaining({ meetingDay: 1, observedEvidenceIds: [] }),
  );
});
