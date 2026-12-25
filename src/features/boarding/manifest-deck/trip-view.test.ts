import { describe, expect, it } from "vitest";
import {
  diver,
  savedCopy,
  view,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { richEnvelope } from "@/features/boarding/offline-manifest/view-fixtures.test-support";
import {
  canRecordOfflineCrewStatus,
  type OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";
import { identifySavedRollCall } from "@/test/identified-offline-roll-call";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import { offlineTripView } from "./trip-view";

describe("offlineTripView", () => {
  it("counts nobody called as awaiting, and the checkpoint as open", () => {
    const trip = view();
    expect(trip.totalDivers).toBe(2);
    expect(trip.awaiting).toBe(2);
    expect(trip.boarded).toBe(0);
    expect(trip.rollCallComplete).toBe(false);
    expect(trip.missingDivers.map((entry) => entry.bookingId)).toEqual(["b-priya", "b-marcus"]);
  });
});

describe("offlineTripView — the counter", () => {
  it.each([
    ["lists its seats until the boat leaves", 60 * MINUTE_MS, false, ["b-priya", "b-marcus"]],
    ["lists nobody once the boat has gone", -24 * 60 * MINUTE_MS, true, []],
  ])("%s", (_, untilStart, over, seats) => {
    const copy = savedCopy();
    const [manifest] = copy.snapshot.manifests;
    manifest.trip.startsAt = new Date(nowMs() + untilStart).toISOString();
    const trip = offlineTripView(withSavedEnvelope(copy), "departure");
    expect(trip?.counterOver).toBe(over);
    expect(trip?.counterSeats.map((seat) => seat.diver.bookingId)).toEqual(seats);
  });

  it("sinks a finished seat below the ones still to serve", () => {
    const copy = savedCopy();
    const [manifest] = copy.snapshot.manifests;
    manifest.trip.startsAt = new Date(nowMs() + 60 * MINUTE_MS).toISOString();
    const [first] = manifest.divers;
    if (!first) throw new Error("diver missing");
    first.notHere = true;
    const trip = offlineTripView(withSavedEnvelope(copy), "departure");
    expect(trip?.counterSeats.map((seat) => [seat.diver.bookingId, seat.done])).toEqual([
      ["b-marcus", false],
      ["b-priya", true],
    ]);
  });
});

describe("offlineTripView — certified total persons", () => {
  function fullBoat(limit: number | null = 12) {
    const copy = savedCopy();
    const manifest = copy.snapshot.manifests[0];
    if (!manifest) throw new Error("manifest missing");
    manifest.trip.certifiedTotalPersons = limit;
    manifest.trip.certifiedPassengers = 10;
    manifest.divers = Array.from({ length: 10 }, (_, index) => ({
      ...diver(`passenger-${index}`, `Passenger ${index}`),
      participantType: index === 0 ? "snorkeler" : index === 1 ? "rider" : "diver",
      rollCall: {
        state: "boarded",
        occurredAt: copy.snapshot.savedAt,
        recordedByName: "Captain",
      },
    }));
    manifest.crew = Array.from({ length: 3 }, (_, index) => ({
      id: `crew-${index}`,
      fullName: `Crew ${index}`,
      roles: ["captain"],
      rollCall: {
        state: "boarded",
        occurredAt: copy.snapshot.savedAt,
        recordedByName: "Captain",
      },
    }));
    // The summary is deliberately stale: this device's rows and queue decide.
    return copy;
  }

  it("warns for ten passengers of all kinds plus three crew against twelve persons", () => {
    const copy = fullBoat();
    const counted = offlineTripView(withSavedEnvelope(copy), "departure");
    expect(counted?.overTotalPersons).toEqual({ aboard: 13, limit: 12 });
    expect(counted?.boarded).toBe(10);
    expect(canRecordOfflineCrewStatus(copy.snapshot, "crew-0", "boarded", "departure")).toBe(true);
  });

  it("stays quiet at the limit or with no recorded limit", () => {
    expect(offlineTripView(fullBoat(13), "departure")?.overTotalPersons).toBeNull();
    expect(offlineTripView(fullBoat(null), "departure")?.overTotalPersons).toBeNull();
  });

  it("keeps the saved count open when a passenger or crew observation needs review", () => {
    const copy = fullBoat();
    const manifest = copy.snapshot.manifests[0];
    if (!manifest) throw new Error("manifest missing");
    const [passenger] = manifest.divers;
    const [crew] = manifest.crew;
    if (!passenger || !crew) throw new Error("subjects missing");
    passenger.recountRequired = true;
    crew.historicalReviewRequired = true;
    const counted = offlineTripView(withSavedEnvelope(copy), "departure");
    expect(counted?.rollCallComplete).toBe(false);
    expect(counted?.allBoarded).toBe(false);
    copy.events.push({
      clientEventId: crypto.randomUUID(),
      snapshotId: copy.snapshot.snapshotId,
      snapshotSavedAt: copy.snapshot.savedAt,
      tripId: "trip-1",
      bookingId: passenger.bookingId,
      checkpoint: "departure",
      status: "boarded",
      occurredAt: copy.snapshot.savedAt,
      syncStatus: "pending",
      meetingDay: 0,
    });
    expect(offlineTripView(withSavedEnvelope(copy), "departure")?.rollCallComplete).toBe(false);
  });

  it("keeps an opaque opposing ashore tap in the aboard risk count", () => {
    const copy = fullBoat();
    copy.events = [
      {
        clientEventId: crypto.randomUUID(),
        snapshotId: copy.snapshot.snapshotId,
        snapshotSavedAt: copy.snapshot.savedAt,
        tripId: "trip-1",
        crewPersonId: "crew-0",
        checkpoint: "departure",
        status: "not_boarded",
        occurredAt: copy.snapshot.savedAt,
        syncStatus: "pending",
      },
    ];
    const counted = offlineTripView(withSavedEnvelope(copy), "departure");
    expect(counted?.overTotalPersons).toEqual({ aboard: 13, limit: 12 });
    expect(counted?.rollCallComplete).toBe(false);
  });

  it("recounts queued crew and passenger changes, leaving offboard people out", () => {
    const copy = fullBoat();
    const ashore = (
      subject: { bookingId: string } | { crewPersonId: string },
    ): OfflineRollCallEvent => ({
      ...subject,
      clientEventId: crypto.randomUUID(),
      observedEvidenceIds: [identifySavedRollCall(copy.snapshot, subject, "departure", 0)],
      meetingDay: 0,
      snapshotId: copy.snapshot.snapshotId,
      snapshotSavedAt: copy.snapshot.savedAt,
      tripId: "trip-1",
      checkpoint: "departure",
      status: "not_boarded",
      occurredAt: "2026-08-01T12:30:00.000Z",
      syncStatus: "pending",
    });
    copy.events = [ashore({ crewPersonId: "crew-0" })];
    expect(offlineTripView(withSavedEnvelope(copy), "departure")?.overTotalPersons).toBeNull();
    copy.events = [ashore({ bookingId: "passenger-0" })];
    expect(offlineTripView(withSavedEnvelope(copy), "departure")?.overTotalPersons).toBeNull();
    copy.events = [];
    expect(offlineTripView(withSavedEnvelope(copy), "departure")?.overTotalPersons).toEqual({
      aboard: 13,
      limit: 12,
    });
  });
});

/**
 * **The after-dive readiness word on the offline copy**. The
 * live roll call keeps a blocked person's readiness on their row after a dive
 * when nobody boarded them earlier — a `boarded` there would be their first —
 * and the copy a captain reads with no signal must say the same. It reads
 * this device's own taps too, not only what the copy was saved with.
 */
describe("offlineTripView — blocked at the rail after a dive", () => {
  const boardedAtDock: OfflineRollCallEvent = {
    clientEventId: "event-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "diver-priya",
    checkpoint: "departure",
    status: "boarded",
    occurredAt: "2026-08-01T12:58:00.000Z",
    syncStatus: "pending",
  };

  it("marks a blocked diver nobody boarded at the dock", () => {
    const view = offlineTripView(richEnvelope("trip-1", { readiness: "blocked" }), "after_dive_1");
    expect(view?.blockedAtRail).toEqual([true]);
  });

  it("does not mark the same diver once this device boarded them at the dock", () => {
    const view = offlineTripView(
      richEnvelope("trip-1", { readiness: "blocked" }, { events: [boardedAtDock] }),
      "after_dive_1",
    );
    expect(view?.blockedAtRail).toEqual([false]);
  });

  it("reads earlier by checkpoint order, not by where the copy lists it", () => {
    const envelope = richEnvelope("trip-1", { readiness: "blocked" }, { events: [boardedAtDock] });
    const [dock, ...afterDives] = envelope.snapshot.manifests;
    const [last, ...earlier] = [...afterDives].reverse();
    const reversed: typeof envelope = {
      ...envelope,
      snapshot: { ...envelope.snapshot, manifests: [last, ...earlier, dock] },
    };
    expect(offlineTripView(withSavedEnvelope(reversed), "after_dive_1")?.blockedAtRail).toEqual([
      false,
    ]);
  });

  it("does not mark a ready diver, and marks a blocked one at the dock", () => {
    expect(offlineTripView(richEnvelope("trip-1"), "after_dive_1")?.blockedAtRail).toEqual([false]);
    expect(
      offlineTripView(richEnvelope("trip-1", { readiness: "blocked" }), "departure")?.blockedAtRail,
    ).toEqual([true]);
  });
});

/**
 * **A medical block after a dive, offline**: the same predicate
 * the live roll call reads (`medicalHoldAfterDive`), off this device's own
 * taps as well as the saved copy, so the two never disagree.
 */
describe("offlineTripView — a medical block after a dive", () => {
  const boardedAtDock: OfflineRollCallEvent = {
    clientEventId: "event-1",
    snapshotId: "snap-trip-1",
    snapshotSavedAt: "2026-08-01T12:00:00.000Z",
    tripId: "trip-1",
    bookingId: "diver-priya",
    checkpoint: "departure",
    status: "boarded",
    occurredAt: "2026-08-01T12:58:00.000Z",
    syncStatus: "pending",
  };
  function medicallyBlocked(events: OfflineRollCallEvent[]) {
    const envelope = richEnvelope("trip-1", { readiness: "blocked" }, { events });
    for (const manifest of envelope.snapshot.manifests) {
      for (const diver of manifest.divers) {
        if (diver.readiness.status === "blocked") {
          diver.readiness.blockers = [
            { code: "medical_not_cleared", text: "Physician did not clear" },
          ];
        }
      }
    }
    return envelope;
  }

  it("names it for a diver this device boarded over it at the dock", () => {
    const view = offlineTripView(medicallyBlocked([boardedAtDock]), "after_dive_1");
    expect(view?.medicalHold).toEqual(["medical_not_cleared"]);
    expect(view?.blockedAtRail).toEqual([false]);
  });

  it("stays quiet at the dock and for a diver nobody boarded, where Blocked speaks", () => {
    expect(offlineTripView(medicallyBlocked([boardedAtDock]), "departure")?.medicalHold).toEqual([
      null,
    ]);
    const unboarded = offlineTripView(medicallyBlocked([]), "after_dive_1");
    expect(unboarded?.medicalHold).toEqual([null]);
    expect(unboarded?.blockedAtRail).toEqual([true]);
  });

  it("gives way to the not-back alarm", () => {
    const notBack: OfflineRollCallEvent = {
      ...boardedAtDock,
      clientEventId: "event-2",
      checkpoint: "after_dive_1",
      status: "not_boarded",
      occurredAt: "2026-08-01T14:10:00.000Z",
    };
    expect(
      offlineTripView(medicallyBlocked([boardedAtDock, notBack]), "after_dive_1")?.medicalHold,
    ).toEqual([null]);
  });
});
