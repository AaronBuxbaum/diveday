import { describe, expect, it } from "vitest";
import { withSavedMark } from "@/test/saved-roll-call-evidence";
import { crewSnapshot, snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import {
  latestOfflineCrewRollCall,
  latestOfflineRollCall,
} from "./offline-manifest-latest-records";
import {
  canRecordOfflineStatus,
  isOfflineManifestExpired,
  offlineManifestAge,
  offlineManifestExpiresAt,
  offlineManifestFreshness,
  offlineRollCallReference,
} from "./offline-manifests";

describe("offline manifest policy", () => {
  it("labels freshness without hiding an old snapshot", () => {
    const saved = new Date("2026-07-20T11:00:00.000Z");
    expect(offlineManifestFreshness(saved, new Date("2026-07-20T11:10:00.000Z"))).toBe("current");
    expect(offlineManifestFreshness(saved, new Date("2026-07-20T13:00:00.000Z"))).toBe("aging");
    expect(offlineManifestFreshness(saved, new Date("2026-07-20T20:00:00.000Z"))).toBe("stale");
  });

  it("turns from current to aging after 15 minutes, and stale after four hours", () => {
    const saved = new Date("2026-07-20T11:00:00.000Z");
    const minute = 60_000;
    const at = (ms: number) => offlineManifestFreshness(saved, new Date(saved.getTime() + ms));
    expect(at(15 * minute)).toBe("current");
    expect(at(15 * minute + 1)).toBe("aging");
    expect(at(240 * minute)).toBe("aging");
    expect(at(240 * minute + 1)).toBe("stale");
    expect(at(-minute)).toBe("current");
  });

  it("reports an age as a unit and a magnitude, floored the way an '… ago' reads", () => {
    const saved = new Date("2026-07-20T11:00:00.000Z");
    const at = (iso: string) => offlineManifestAge(saved, new Date(iso));

    expect(at("2026-07-20T11:16:00.000Z")).toEqual({ unit: "minute", value: 16 });
    // 59m59s is still "59 minutes", not an hour that has not happened yet.
    expect(at("2026-07-20T11:59:59.000Z")).toEqual({ unit: "minute", value: 59 });
    expect(at("2026-07-20T15:00:00.000Z")).toEqual({ unit: "hour", value: 4 });
    // 1h59m floors down to one hour, never up to two.
    expect(at("2026-07-20T12:59:00.000Z")).toEqual({ unit: "hour", value: 1 });
    expect(at("2026-07-20T12:00:00.000Z")).toEqual({ unit: "hour", value: 1 });
    expect(at("2026-07-21T10:59:59.000Z")).toEqual({ unit: "hour", value: 23 });
    expect(at("2026-07-21T11:00:00.000Z")).toEqual({ unit: "day", value: 1 });
    expect(at("2026-07-23T11:00:00.000Z")).toEqual({ unit: "day", value: 3 });
    // A clock that has gone backwards on the device reports no age at all
    // rather than a negative one the formatter would render as the future.
    expect(at("2026-07-20T10:00:00.000Z")).toEqual({ unit: "minute", value: 0 });
  });

  it("expires at the earlier privacy boundary", () => {
    const saved = new Date("2026-07-20T11:00:00.000Z");
    expect(offlineManifestExpiresAt(saved, new Date("2026-07-20T16:00:00.000Z"))).toEqual(
      new Date("2026-07-27T16:00:00.000Z"),
    );
    expect(offlineManifestExpiresAt(saved, new Date("2026-09-20T16:00:00.000Z"))).toEqual(
      new Date("2026-08-03T11:00:00.000Z"),
    );
  });

  it("treats a snapshot as expired only once its expiresAt has actually passed", () => {
    const saved = snapshot();
    expect(saved.expiresAt).toBe("2026-07-27T16:00:00.000Z");
    expect(isOfflineManifestExpired(saved, new Date("2026-07-27T15:59:59.000Z"))).toBe(false);
    expect(isOfflineManifestExpired(saved, new Date("2026-07-27T16:00:00.000Z"))).toBe(true);
    expect(isOfflineManifestExpired(saved, new Date("2026-08-01T00:00:00.000Z"))).toBe(true);
  });

  it("never lets a snapshot board a missing or blocked diver at departure", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "ready", "boarded", "departure")).toBe(true);
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "departure")).toBe(false);
    expect(canRecordOfflineStatus(saved, "blocked", "not_boarded", "departure")).toBe(true);
    expect(canRecordOfflineStatus(saved, "missing", "not_boarded", "departure")).toBe(false);
  });

  it("still allows boarding a not-ready diver after a numbered dive as a pure headcount", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "departure")).toBe(false);
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "after_dive_1")).toBe(true);
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "after_dive_2")).toBe(true);
    expect(canRecordOfflineStatus(saved, "blocked", "boarded", "departure")).toBe(false);
  });

  it("never lets an unknown bookingId board at any checkpoint", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "missing", "boarded", "after_dive_1")).toBe(false);
    expect(canRecordOfflineStatus(saved, "missing", "not_boarded", "after_dive_1")).toBe(false);
  });

  // DOM-L4: the roster came from `manifests[0]` no matter
  // which checkpoint was asked about, while `latestOfflineRollCall` right
  // beside it already looked the checkpoint up. Identical per-checkpoint diver
  // lists hid it. Here they diverge — a booking on the departure manifest only,
  // and one on the after-dive manifests only — and the two answers must follow
  // the checkpoint asked about, not whichever manifest happens to be first.
  //
  // **No production path produces a diverging roster today**: `getTripManifests`
  // maps one manifest per checkpoint over the same diver list. This is what
  // stops that mattering when it changes, not a description of a state the
  // product currently reaches — do not read it as licence to write code that
  // assumes the lists differ.
  it("reads the roster from the checkpoint's own manifest, not the first one", () => {
    const saved = snapshot();
    const departure = saved.manifests.find((manifest) => manifest.checkpoint === "departure");
    const afterDive1 = saved.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
    if (!departure || !afterDive1) throw new Error("fixture lost a checkpoint");
    const diver = (bookingId: string) => ({
      ...departure.divers[0],
      bookingId,
      fullName: bookingId,
    });
    departure.divers.push(diver("departure-only"));
    afterDive1.divers.push(diver("after-dive-only"));

    // Off the departure manifest by the time dive 1 ends: refused there, which
    // is the fail-closed direction. `manifests[0]` said yes.
    expect(canRecordOfflineStatus(saved, "departure-only", "boarded", "departure")).toBe(true);
    expect(canRecordOfflineStatus(saved, "departure-only", "boarded", "after_dive_1")).toBe(false);

    // And the reverse: someone the after-dive manifest carries is boardable
    // there even though the departure manifest never held them.
    expect(canRecordOfflineStatus(saved, "after-dive-only", "boarded", "after_dive_1")).toBe(true);
    expect(canRecordOfflineStatus(saved, "after-dive-only", "boarded", "departure")).toBe(false);

    // Neither refusal reaches the alarm: both are real people on this copy, so
    // "did not come back" stays recordable at every checkpoint.
    expect(canRecordOfflineStatus(saved, "departure-only", "not_boarded", "after_dive_1")).toBe(
      true,
    );
    expect(canRecordOfflineStatus(saved, "after-dive-only", "not_boarded", "departure")).toBe(true);
  });

  // A checkpoint the snapshot does not carry at all — a trip whose planned-dive
  // count shrank after the copy was saved, or a hand-edited URL. The two
  // directions part company here, and the asymmetry is the safety property
  //: boarding needs the checkpoint's own
  // list and refuses without it, while "this person did not come back" is true
  // regardless of which list the copy happens to hold and must never be refused
  // — a crew member who cannot log a missing diver has been silenced.
  it("refuses to board at a checkpoint the snapshot has no manifest for, but never refuses the alarm", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "ready", "boarded", "after_dive_3")).toBe(false);
    expect(canRecordOfflineStatus(saved, "ready", "not_boarded", "after_dive_3")).toBe(true);
    // Still nobody, though: an unknown booking is refused in both directions,
    // because there is no person behind the id to be missing.
    expect(canRecordOfflineStatus(saved, "missing", "not_boarded", "after_dive_3")).toBe(false);
  });

  it("exposes a pending device statement and its exact undo identity", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-1",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: "2026-07-20T11:05:00.000Z",
          syncStatus: "pending",
        },
      ],
      "ready",
      "departure",
    );
    expect(latest).toMatchObject({
      state: "boarded",
      occurredAt: "2026-07-20T11:05:00.000Z",
      pending: true,
      implied: false,
      local: true,
      // Which of this device's queued events the row is showing — the id a
      // retraction of it has to name (ADR
      // 20260815-an-offline-retraction-names-its-target).
      clientEventId: "event-1",
    });
  });

  // Dive-domain-expert review (docs/product/features/story-backlog.md, Sal): the old
  // implementation filtered out rejected events *before* picking "the
  // latest," so a rejected correction fell through to an older, superseded
  // local event instead of the snapshot's own server value — reasserting the
  // stale write reconciliation was supposed to overrule. A diver marked
  // "boarded" then corrected to "not_boarded," where the correction is
  // rejected on sync (e.g. another device's write landed first), must never
  // keep reading "boarded".
  it("falls back to the snapshot value, not a superseded local event, when the latest attempt was rejected", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-older-applied",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: "2026-07-20T11:00:00.000Z",
          syncStatus: "applied",
        },
        {
          clientEventId: "event-newer-rejected",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "departure",
          status: "not_boarded",
          occurredAt: "2026-07-20T11:10:00.000Z",
          syncStatus: "rejected",
        },
      ],
      "ready",
      "departure",
    );
    // No server-side rollCall recorded for "ready" in the fixture snapshot,
    // so the correct fallback is undefined — never the older "boarded" event.
    expect(latest).toBeUndefined();
  });

  /*
   * The other half of that rule, and the half it was missing (ADR
   * 20260815-a-rejected-correction-may-not-silence-a-missing-diver): the
   * snapshot fallback is right about *optimism* and wrong about the alarm.
   *
   * Crew mark a diver not back aboard after dive 1; they queue a correction to
   * boarded; the server rejects it. Falling through to the snapshot — which
   * holds nothing for that diver at an after-dive checkpoint — took the
   * loudest row the product has off the screen and replaced it with
   * "awaiting", on the device the crew is holding.
   */
  it("keeps a recorded not-back-aboard on screen when the correction is rejected after a dive", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-missing",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          occurredAt: "2026-07-20T14:00:00.000Z",
          syncStatus: "applied",
        },
        {
          clientEventId: "event-correction-rejected",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "boarded",
          occurredAt: "2026-07-20T14:05:00.000Z",
          syncStatus: "rejected",
        },
      ],
      "ready",
      "after_dive_1",
    );
    expect(latest).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      pending: false,
      implied: false,
      local: true,
      // The rescued event, not the rejected one on top of it: a retraction
      // aimed at this row would name the mark the crew can actually see.
      clientEventId: "event-missing",
    });
  });

  /**
   * The device side of a refused compare-and-set (ADR
   * 20260815-an-offline-retraction-names-its-target), and the reason refusing is
   * safe rather than merely conservative-sounding.
   *
   * The crew tapped undo on their own mark; the server refused, because a second
   * device had said something about that diver since. That refusal has to leave
   * the loudest row the product has *on the screen the crew is holding* — a
   * retraction that comes back rejected and takes the alarm with it would be the
   * same silence ADR 20260815-a-rejected-correction-may-not-silence-a-missing-diver
   * exists to prevent, reached by a different door.
   *
   * The alarm survives on the rescue that was already there. What the refusal
   * *changes* is what the row then says about itself: it stops claiming to be
   * this device's own statement (`local`) and stops naming an event to retract
   * (`clientEventId`), because the server has just said in so many words that
   * the statement standing is somebody else's. Without that the row keeps
   * offering "Tap 'Not back aboard' again to undo" and every tap queues another
   * retraction the server refuses identically — an undo that can never succeed,
   * under copy promising it will. A crew that
   * taps the loudest row's undo three times into silence is a crew that stops
   * trusting the control.
   */
  it("keeps the alarm on screen when a retraction of it is refused, and stops offering that undo", () => {
    const saved = snapshot();
    const alarm = {
      clientEventId: "event-missing",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      bookingId: "ready",
      checkpoint: "after_dive_1" as const,
      status: "not_boarded" as const,
      note: null,
      occurredAt: "2026-07-20T14:00:00.000Z",
      syncStatus: "applied" as const,
    };
    const refusedRetraction = {
      ...alarm,
      clientEventId: "event-undo",
      status: "cleared" as const,
      retractsClientEventId: "event-missing",
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "rejected" as const,
      rejectionReason: "retraction_superseded",
    };
    expect(
      latestOfflineRollCall(saved, [alarm, refusedRetraction], "ready", "after_dive_1"),
    ).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      pending: false,
      implied: false,
      // Not `local` any more, which is what switches the line under the row to
      // "Recorded on another device or on the live manifest. Undo it there,
      // not here." That sentence is now literally true.
      local: false,
      clientEventId: undefined,
    });
    // The crew half of the same composition, because the two halves of one head
    // count must not disagree about whether somebody is still in the water.
    const crewSaved = crewSnapshot();
    const crewAlarm = {
      ...alarm,
      snapshotId: crewSaved.snapshotId,
      snapshotSavedAt: crewSaved.savedAt,
      bookingId: undefined,
      crewPersonId: "crew-dana",
    };
    const crewRefused = {
      ...crewAlarm,
      clientEventId: "event-crew-undo",
      status: "cleared" as const,
      retractsClientEventId: "event-missing",
      occurredAt: "2026-07-20T14:05:00.000Z",
      syncStatus: "rejected" as const,
      rejectionReason: "retraction_superseded",
    };
    expect(
      latestOfflineCrewRollCall(crewSaved, [crewAlarm, crewRefused], "crew-dana", "after_dive_1"),
    ).toMatchObject({ state: "not_boarded", local: false, clientEventId: undefined });
  });

  /**
   * The refusal at **`departure`**, where it is a different act. After a dive `not_boarded` means
   * *did not come back*
   * and holding it keeps a count open. At the dock it means *never left*, which
   * is **accounted for** and carries forward to every later checkpoint — so a
   * refusal that leaves the dock mark standing does not hold one count open, it
   * closes three.
   *
   * The sequence, with no malice and no bug in any step: the tablet marks Priya
   * ashore at the dock and syncs it; Priya turns up late and the desk boards her
   * on the live manifest; the crew tap to take their mark back; the server
   * refuses, correctly, because the desk's sighting is what stands. Left there,
   * this device would read Priya "not boarded · carried" after dive 1 and print
   * roll call complete — about somebody who is in the water.
   *
   * So a `retraction_superseded` refusal reads the row down to **awaiting**
   * wherever the value it would otherwise leave standing is not itself an alarm.
   * Awaiting is the fail-open answer (ADR
   * 20260815-a-rejected-correction-may-not-silence-a-missing-diver's own
   * reasoning, one door along): the count stays open, the crew are asked again,
   * and nothing on this copy claims a person is accounted for on the strength of
   * a statement the server has moved past.
   */
  it("reads a superseded dock retraction down to awaiting, so nothing carries forward", () => {
    const saved = snapshot();
    // The snapshot came home carrying this device's own dock mark, which is
    // exactly the value the server has since moved past.
    for (const manifest of saved.manifests) {
      const diver = manifest.divers.find((entry) => entry.bookingId === "ready");
      if (!diver) throw new Error("fixture lost a diver");
      diver.rollCall =
        manifest.checkpoint === "departure"
          ? {
              state: "not_boarded",
              occurredAt: "2026-07-20T11:30:00.000Z",
              recordedByName: "Dana Divemaster",
            }
          : undefined;
    }
    const dock = {
      clientEventId: "event-dock",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      bookingId: "ready",
      checkpoint: "departure" as const,
      status: "not_boarded" as const,
      note: null,
      occurredAt: "2026-07-20T11:30:00.000Z",
      syncStatus: "applied" as const,
    };
    const refused = {
      ...dock,
      clientEventId: "event-dock-undo",
      status: "cleared" as const,
      retractsClientEventId: "event-dock",
      occurredAt: "2026-07-20T11:45:00.000Z",
      syncStatus: "rejected" as const,
      rejectionReason: "retraction_superseded",
    };
    const events = [dock, refused];
    expect(latestOfflineRollCall(saved, events, "ready", "departure")).toBeUndefined();
    // And nothing carries: the after-dive checkpoints stay open rather than
    // reading "ashore, accounted for" about a diver who is aboard.
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")).toBeUndefined();
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_2")).toBeUndefined();

    // Crew are read down the same way, through the same function.
    const crewSaved = crewSnapshot();
    const crewEvents = events.map((event) => ({
      ...event,
      bookingId: undefined,
      crewPersonId: "crew-dana",
      snapshotId: crewSaved.snapshotId,
      snapshotSavedAt: crewSaved.savedAt,
    }));
    expect(
      latestOfflineCrewRollCall(crewSaved, crewEvents, "crew-dana", "departure"),
    ).toBeUndefined();
    expect(
      latestOfflineCrewRollCall(crewSaved, crewEvents, "crew-dana", "after_dive_1"),
    ).toBeUndefined();
  });

  /**
   * The one direction the rule above may never run. A refusal reads a row down
   * to awaiting because awaiting is fail-open — but a stated "did not come back"
   * is the one value where *silence is the failure*, so it stands regardless of
   * where it came from. Here the snapshot holds the alarm and this device has no
   * local event to rescue; the refusal must leave the alarm exactly where it is.
   */
  it("never reads an alarm down to awaiting, whoever recorded it", () => {
    const saved = snapshot();
    const afterDive = saved.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
    const diver = afterDive?.divers.find((entry) => entry.bookingId === "ready");
    if (!diver) throw new Error("fixture lost a diver");
    diver.rollCall = {
      state: "not_boarded",
      occurredAt: "2026-07-20T14:20:00.000Z",
      recordedByName: "Sal Ortiz",
    };
    withSavedMark(diver);
    const refused = {
      clientEventId: "event-undo",
      snapshotId: saved.snapshotId,
      snapshotSavedAt: saved.savedAt,
      tripId: "trip-1",
      bookingId: "ready",
      checkpoint: "after_dive_1" as const,
      status: "cleared" as const,
      retractsClientEventId: "event-somebody-elses",
      note: null,
      occurredAt: "2026-07-20T14:30:00.000Z",
      syncStatus: "rejected" as const,
      rejectionReason: "retraction_superseded",
    };
    expect(latestOfflineRollCall(saved, [refused], "ready", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      local: false,
    });
  });

  // A refused missing statement remains evidence; it must not revive optimism.
  it("preserves a refused alarm as conflicting evidence rather than reviving aboard", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-optimistic",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "boarded",
          occurredAt: "2026-07-20T14:00:00.000Z",
          syncStatus: "applied",
        },
        {
          clientEventId: "event-alarm-rejected",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          occurredAt: "2026-07-20T14:05:00.000Z",
          syncStatus: "rejected",
        },
      ],
      "ready",
      "after_dive_1",
    );
    expect(latest).toMatchObject({ state: "not_boarded", evidenceConflict: true, local: false });
  });

  it("retains an opaque alarm opposed by a later saved sighting with unknown order", () => {
    const saved = snapshot();
    const afterDive1 = saved.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
    const diver = afterDive1?.divers.find((entry) => entry.bookingId === "ready");
    if (!diver) throw new Error("fixture lost a diver");
    diver.rollCall = {
      state: "boarded",
      occurredAt: "2026-07-20T14:03:00.000Z",
      recordedByName: "Sal Ortiz",
    };
    withSavedMark(diver);
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-earlier-alarm",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          occurredAt: "2026-07-20T14:00:00.000Z",
          syncStatus: "applied",
        },
        {
          clientEventId: "event-later-rejected",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "after_dive_1",
          status: "boarded",
          occurredAt: "2026-07-20T14:05:00.000Z",
          syncStatus: "rejected",
        },
      ],
      "ready",
      "after_dive_1",
    );
    expect(latest).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      implied: false,
      evidenceConflict: true,
      local: false,
    });
  });

  // At `departure` the rule stays symmetric, deliberately (same ADR). A
  // `not_boarded` recorded at the dock means "never got on the boat" — benign,
  // accounted for, and carried forward — so there is no alarm for a rejection
  // to silence, and preferring a superseded local event there would re-assert
  // stale optimism against the one checkpoint where the server's refusal is
  // most likely to be a readiness fact this device cannot see.
  it("still falls back to the snapshot at departure, where not boarded is not an alarm", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-dock-ashore",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "departure",
          status: "not_boarded",
          occurredAt: "2026-07-20T11:00:00.000Z",
          syncStatus: "applied",
        },
        {
          clientEventId: "event-dock-rejected",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "ready",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: "2026-07-20T11:10:00.000Z",
          syncStatus: "rejected",
        },
      ],
      "ready",
      "departure",
    );
    expect(latest).toBeUndefined();
  });

  it("carries a device-recorded departure not-boarded forward to a later checkpoint", () => {
    const saved = snapshot();
    const events = [
      {
        clientEventId: "event-dock",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        bookingId: "ready",
        checkpoint: "departure" as const,
        status: "not_boarded" as const,
        note: null,
        occurredAt: "2026-07-20T11:30:00.000Z",
        syncStatus: "applied" as const,
      },
    ];
    expect(latestOfflineRollCall(saved, events, "ready", "departure")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T11:30:00.000Z",
      pending: false,
      implied: false,
      local: true,
      clientEventId: "event-dock",
    });
    // The carried copies name the dock event too, and that is inert rather than
    // a licence: `rollCallRowState`'s `recordedNotBoarded` is false for an
    // `implied` result, so no control offers a retraction here — and one aimed
    // here anyway would be refused by the server, whose newest-event lookup is
    // scoped to *this* checkpoint, where the dock event is not.
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T11:30:00.000Z",
      pending: false,
      implied: true,
      local: true,
      clientEventId: "event-dock",
    });
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_2")).toMatchObject({
      state: "not_boarded",
      occurredAt: "2026-07-20T11:30:00.000Z",
      pending: false,
      implied: true,
      local: true,
      clientEventId: "event-dock",
    });
  });

  // The interaction with what the snapshot already baked in, and the direction
  // that matters: an explicit result on this device breaks the chain the
  // *server* carried, so the later checkpoints reopen rather than reading a
  // stale "ashore, accounted for" about somebody who is now in the water.
  it("stops carrying when the device says the diver boarded at departure after all", () => {
    const saved = snapshot();
    for (const manifest of saved.manifests) {
      const diver = manifest.divers.find((entry) => entry.bookingId === "ready");
      if (!diver) throw new Error("fixture lost a diver");
      diver.rollCall = {
        state: "not_boarded",
        occurredAt: "2026-07-20T11:02:00.000Z",
        recordedByName: "Dana Divemaster",
        implied: manifest.checkpoint !== "departure",
      };
      withSavedMark(diver);
    }
    const events = [
      {
        clientEventId: "event-made-it",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        bookingId: "ready",
        checkpoint: "departure" as const,
        status: "boarded" as const,
        note: null,
        occurredAt: "2026-07-20T11:40:00.000Z",
        syncStatus: "pending" as const,
      },
    ];
    expect(latestOfflineRollCall(saved, events, "ready", "departure")?.state).toBe("boarded");
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")).toBeUndefined();
  });

  // A local undo names its exact target. An older saved alarm with no causal
  // identity cannot be silently assumed to be that same target from its clock.
  it("takes back exactly the named local alarm while retaining opaque saved evidence", () => {
    const saved = snapshot();
    const afterDive1 = saved.manifests.find((manifest) => manifest.checkpoint === "after_dive_1");
    const diver = afterDive1?.divers.find((entry) => entry.bookingId === "ready");
    if (!diver) throw new Error("fixture lost a diver");
    diver.rollCall = {
      state: "not_boarded",
      occurredAt: "2026-07-20T14:00:00.000Z",
      recordedByName: "Dana Divemaster",
    };
    withSavedMark(diver);
    const events = [
      {
        clientEventId: "event-mistap",
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        bookingId: "ready",
        checkpoint: "after_dive_1" as const,
        status: "not_boarded" as const,
        note: null,
        occurredAt: "2026-07-20T14:10:00.000Z",
        syncStatus: "applied" as const,
      },
      {
        clientEventId: "event-retraction",
        retractsClientEventId: "event-mistap",
        observedEvidenceIds: ["client:event-mistap"],
        snapshotId: saved.snapshotId,
        snapshotSavedAt: saved.savedAt,
        tripId: "trip-1",
        bookingId: "ready",
        checkpoint: "after_dive_1" as const,
        status: "cleared" as const,
        note: null,
        occurredAt: "2026-07-20T14:11:00.000Z",
        syncStatus: "pending" as const,
      },
    ];
    expect(latestOfflineRollCall(saved, events, "ready", "after_dive_1")).toMatchObject({
      state: "not_boarded",
      recordedByName: "Dana Divemaster",
      local: false,
    });
  });

  // A retraction is never refused: it takes nobody onto a boat, and a crew
  // that cannot unsay a mis-tap stops tapping the control at all.
  it("allows a retraction for anyone on the copy, at any checkpoint", () => {
    const saved = snapshot();
    expect(canRecordOfflineStatus(saved, "blocked", "cleared", "departure")).toBe(true);
    expect(canRecordOfflineStatus(saved, "ready", "cleared", "after_dive_3")).toBe(true);
    // Still nobody, though — an id this copy has never heard of names no one.
    expect(canRecordOfflineStatus(saved, "missing", "cleared", "departure")).toBe(false);
  });

  it("treats a device-recorded not-boarded as explicit, never carried", () => {
    const saved = snapshot();
    const latest = latestOfflineRollCall(
      saved,
      [
        {
          clientEventId: "event-2",
          snapshotId: saved.snapshotId,
          snapshotSavedAt: saved.savedAt,
          tripId: "trip-1",
          bookingId: "blocked",
          checkpoint: "departure",
          status: "not_boarded",
          occurredAt: "2026-07-20T11:06:00.000Z",
          syncStatus: "pending",
        },
      ],
      "blocked",
      "departure",
    );
    expect(latest?.implied).toBe(false);
  });
});

describe("offlineRollCallReference", () => {
  it.each([
    ["the seat", { bookingId: "seat-1", crewPersonId: "crew-1" }, "seat-1"],
    ["the crew member", { crewPersonId: "crew-1" }, "crew-1"],
    ["the mark itself when it names nobody", {}, "mark-1"],
  ])("quotes %s", (_case, subject, reference) => {
    expect(offlineRollCallReference({ clientEventId: "mark-1", ...subject })).toBe(reference);
  });
});
