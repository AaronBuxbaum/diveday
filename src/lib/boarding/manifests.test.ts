import { describe, expect, it } from "vitest";
import {
  boardedAt,
  crewMember,
  notBoardedAt,
  SOLD_AS_DIVER,
  trip,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import type { ManifestDiverInput } from "./manifest-types";
import {
  blockedAtDock,
  buildTripManifest,
  carryForwardNotBoarded,
  isNotBackAboard,
  isRollCallCheckpoint,
  manifestAtCheckpoint,
  maxRecordedDiveNumber,
  rollCallCheckpoints,
  rollCallLabel,
} from "./manifests";

describe("manifestAtCheckpoint", () => {
  const manifests = rollCallCheckpoints(trip.plannedDives).map((checkpoint) =>
    buildTripManifest({ trip, checkpoint, crew: [], divers: [] }),
  );

  it("returns the manifest at a checkpoint the trip has", () => {
    expect(manifestAtCheckpoint(manifests, "after_dive_2")?.checkpoint).toBe("after_dive_2");
    expect(manifestAtCheckpoint(manifests, "departure")?.checkpoint).toBe("departure");
  });

  it("returns null for a checkpoint past the planned dives, or junk", () => {
    expect(manifestAtCheckpoint(manifests, "after_dive_3")).toBeNull();
    expect(manifestAtCheckpoint(manifests, "nonsense")).toBeNull();
    expect(manifestAtCheckpoint([], "departure")).toBeNull();
  });
});

describe("buildTripManifest", () => {
  it("retains every supplied booking and fails closed when its readiness lookup is unavailable", () => {
    const manifest = buildTripManifest({
      trip,
      crew: [crewMember({ id: "crew-dana", fullName: "Dana Reyes", roles: ["captain"] })],
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-ready",
          fullName: "Priya Sharma",
          email: "priya@example.com",
          emergencyContactName: "Asha Sharma",
          emergencyContactPhone: "+1-305-555-0101",
          readiness: { status: "ready", blockers: [] },
          rentalFit: {
            state: "rents" as const,
            items: [
              { kind: "bcd" as const, size: "M" },
              { kind: "wetsuit" as const, size: "5mm M" },
            ],
          },
          nitroxRequested: true,
          checkedIn: true,
          rollCall: {
            state: "boarded",
            occurredAt: new Date("2026-07-20T11:45:00.000Z"),
            recordedByName: "Dana Reyes",
          },
        },
        {
          ...SOLD_AS_DIVER,
          bookingId: "booking-unknown",
          fullName: "Omar Haddad",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          rentalFit: { state: "not_recorded" as const },
          nitroxRequested: false,
          checkedIn: false,
        },
      ],
    });

    expect(manifest.divers).toHaveLength(2);
    expect(manifest.divers[1]?.readiness.blockers).toContainEqual(
      expect.objectContaining({ code: "readiness_unavailable" }),
    );
    expect(manifest.summary).toMatchObject({
      totalDivers: 2,
      ready: 1,
      blocked: 1,
      boarded: 1,
      notBoarded: 0,
      notBackAboard: 0,
      awaiting: 1,
      unaccountedFor: 1,
      overCapacity: 0,
      overBoatCapacity: 0,
      notHere: 0,
      // Rows with no type read as divers, and none is dropped.
      byType: { diver: 2, snorkeler: 0, rider: 0 },
    });
    // Counter check-in and boat roll call are different questions:
    // a diver can be checked in at the counter without being boarded, or
    // vice versa on a walk-in who skipped the counter — the manifest carries
    // both independently rather than conflating them.
    expect(manifest.divers.find((d) => d.bookingId === "booking-ready")?.checkedIn).toBe(true);
    expect(manifest.divers.find((d) => d.bookingId === "booking-unknown")?.checkedIn).toBe(false);
  });

  /**
   * **The blocked figures the head count says, and the ones it leaves out**
   * (dive-domain review of it). `blocked` is the
   * roster's readiness; the count beside "N of M aboard" may only carry the
   * blocked divers inside that total. A blocked diver the crew left ashore or
   * the desk released as not here is settled: counting them read "5 of 5
   * aboard, 3 blocked". One the crew marked aboard anyway is the louder fact.
   */
  it("splits blocked divers into still-to-decide and aboard, and leaves out the settled", () => {
    const blockedDiver = (
      bookingId: string,
      extra: Partial<ManifestDiverInput> = {},
    ): ManifestDiverInput => ({
      ...SOLD_AS_DIVER,
      bookingId,
      fullName: bookingId,
      email: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
      readiness: { status: "blocked", blockers: [] },
      rentalFit: { state: "not_recorded" as const },
      nitroxRequested: false,
      checkedIn: false,
      ...extra,
    });
    const manifest = buildTripManifest({
      trip,
      crew: [],
      divers: [
        blockedDiver("undecided"),
        blockedDiver("aboard", { rollCall: boardedAt() }),
        blockedDiver("left-ashore", { rollCall: notBoardedAt() }),
        blockedDiver("released", { notHere: true }),
        blockedDiver("ready", { readiness: { status: "ready", blockers: [] } }),
        // A crew boarding supersedes the desk release: the person is aboard.
        blockedDiver("reclaimed", { notHere: true, rollCall: boardedAt() }),
      ],
    });
    expect(manifest.summary.blocked).toBe(5);
    expect(blockedAtDock(manifest.divers)).toEqual({ undecided: 1, aboard: 2 });
  });

  /**
   * DOM-H3, at the level the manifest page actually reads. The summary is what
   * feeds the tiles, the progress line, and `completeness` — so the split has to
   * survive all the way through `buildTripManifest`, not just live in a
   * predicate nobody calls.
   */
  it("leaves an after-dive checkpoint incomplete when a diver has not come back", () => {
    const build = (checkpoint: "departure" | "after_dive_1") =>
      buildTripManifest({
        trip,
        checkpoint,
        // The captain has her own result too: the crew half of the checkpoint
        // needs every named crew member accounted for, so this fixture closes
        // it and the assertion below stays about the *divers*.
        crew: [
          crewMember({
            id: "crew-1",
            fullName: "Dana Reyes",
            roles: ["captain"],
            rollCall: boardedAt(),
          }),
        ],
        divers: [
          {
            ...SOLD_AS_DIVER,
            bookingId: "booking-aboard",
            fullName: "Priya Sharma",
            email: null,
            emergencyContactName: null,
            emergencyContactPhone: null,
            readiness: { status: "ready", blockers: [] },
            rentalFit: { state: "own_kit" as const },
            nitroxRequested: false,
            checkedIn: true,
            rollCall: boardedAt(),
          },
          {
            ...SOLD_AS_DIVER,
            bookingId: "booking-missing",
            fullName: "Omar Haddad",
            email: null,
            emergencyContactName: null,
            emergencyContactPhone: null,
            readiness: { status: "ready", blockers: [] },
            rentalFit: { state: "own_kit" as const },
            nitroxRequested: false,
            checkedIn: true,
            rollCall: notBoardedAt("Bo Chen"),
          },
        ],
      });

    // After a dive the same record means "did not return to the boat": every
    // diver has a result, so `awaiting` is 0 — and the checkpoint is still open.
    const afterDive = build("after_dive_1");
    expect(afterDive.summary.awaiting).toBe(0);
    expect(afterDive.summary.notBackAboard).toBe(1);
    expect(afterDive.summary.unaccountedFor).toBe(1);
    expect(afterDive.completeness).toMatchObject({
      complete: false,
      crewAccountedFor: true,
      reason: "divers_not_back_aboard",
    });

    // At the dock the identical record means "never left", which is a diver
    // accounted for — that half of the behaviour is unchanged.
    const departure = build("departure");
    expect(departure.summary.notBackAboard).toBe(0);
    expect(departure.summary.unaccountedFor).toBe(0);
    expect(departure.completeness).toMatchObject({ complete: true, reason: null });
  });

  it("returns a code for every roll-call state, and the after-dive one is its own state", () => {
    // Codes, never sentences: `src/lib` hands back the state and the staff
    // bundle picks the words (`rollCallLabelText`, src/i18n/manifest-labels.ts).
    expect(rollCallLabel("departure", undefined)).toBe("awaiting");
    expect(rollCallLabel("departure", notBoardedAt("Dev Patel"))).toBe("not_boarded");
    expect(rollCallLabel("departure", boardedAt())).toBe("boarded");
    expect(rollCallLabel("after_dive_1", { ...notBoardedAt(), implied: true })).toBe(
      "not_boarded_carried",
    );
    expect(rollCallLabel("after_dive_1", notBoardedAt("Bo Chen"))).toBe("not_back_aboard");
    expect(rollCallLabel("after_dive_2", boardedAt())).toBe("boarded");
  });

  it("carries a departure not-boarded forward until a later result breaks the chain", () => {
    // Not boarded at departure → every later checkpoint defaults to not boarded.
    const carried = carryForwardNotBoarded([notBoardedAt("Ana Ruiz"), undefined, undefined]);
    expect(carried[0]).toMatchObject({ state: "not_boarded", recordedByName: "Ana Ruiz" });
    expect(carried[0]?.implied).toBeUndefined();
    expect(carried[1]).toMatchObject({ state: "not_boarded", implied: true });
    expect(carried[2]).toMatchObject({ state: "not_boarded", implied: true });
  });

  /**
   * DOM-H3, the defect this whole file exists to stop coming back. A
   * `not_boarded` recorded *after a dive* is the missing-diver event — "did not
   * return to the boat" — and carrying it forward as an accounted-for record is
   * what let a later checkpoint close on a diver still in the water.
   */
  it("never carries an after-dive not-boarded forward — a missing diver cannot satisfy a later count", () => {
    const carried = carryForwardNotBoarded([
      boardedAt(),
      notBoardedAt("Bo Chen"),
      undefined,
      undefined,
    ]);
    expect(carried[1]).toMatchObject({ state: "not_boarded", recordedByName: "Bo Chen" });
    // Dives two and three must ask again rather than inheriting an answer.
    expect(carried[2]).toBeUndefined();
    expect(carried[3]).toBeUndefined();
  });

  it("does not carry a boarded result forward, and an explicit later result wins", () => {
    // Boarded is checkpoint-specific: the next list starts awaiting again.
    expect(carryForwardNotBoarded([boardedAt(), undefined])).toEqual([boardedAt(), undefined]);
    // A re-board after leaving stops the carry-forward from that point.
    const reboarded = carryForwardNotBoarded([notBoardedAt(), boardedAt(), undefined]);
    expect(reboarded[1]).toMatchObject({ state: "boarded" });
    expect(reboarded[2]).toBeUndefined();
    // An explicit result at a later checkpoint is never overwritten by the default.
    const explicitLater = carryForwardNotBoarded([notBoardedAt(), notBoardedAt("Cai Wen")]);
    expect(explicitLater[1]).toMatchObject({ recordedByName: "Cai Wen" });
    expect(explicitLater[1]?.implied).toBeUndefined();
  });

  it("splits the two meanings of not_boarded by checkpoint, once, for every reader", () => {
    // Departure: never left the dock. Benign, and accounted for.
    expect(isNotBackAboard("departure", notBoardedAt())).toBe(false);
    // After a dive: did not return to the boat.
    expect(isNotBackAboard("after_dive_1", notBoardedAt())).toBe(true);
    // ...unless it was carried forward from the dock, where it still means
    // "never left" and the diver is still accounted for.
    expect(isNotBackAboard("after_dive_1", { ...notBoardedAt(), implied: true })).toBe(false);
    // Boarded is accounted for anywhere; no result at all never is.
  });

  it("builds bounded departure and after-dive checkpoints", () => {
    expect(rollCallCheckpoints(2)).toEqual(["departure", "after_dive_1", "after_dive_2"]);
    expect(isRollCallCheckpoint("after_dive_2", 2)).toBe(true);
    expect(isRollCallCheckpoint("after_dive_3", 2)).toBe(false);
    // Bounded at both ends, and the bound is load-bearing off this file: the
    // departure log's roster and crew tables are three columns plus one per
    // checkpoint, and they pick their checkpoint width from a two-branch map
    // over that count (`rollCallCheckpointClass`, trips/[id]/log/_components/
    // roll-call-columns.ts), and print more than five as
    // segments of two (`DepartureRoster`). Two to six checkpoints is five to
    // nine columns, so neither has a missing case. Widening this clamp without
    // widening them would put a seventh checkpoint on a sheet sized for six.
    expect(rollCallCheckpoints(1)).toHaveLength(2);
    expect(rollCallCheckpoints(4)).toHaveLength(5);
    expect(rollCallCheckpoints(5)).toHaveLength(6);
    // Clamped, not trusted: the DB check constraint `trips_planned_dives_range`
    // says 1..5 too, so neither end is reachable through the product.
    expect(rollCallCheckpoints(0)).toHaveLength(2);
    expect(rollCallCheckpoints(9)).toHaveLength(6);
    // A checkpoint's word ("Before departure" / "After dive N") is resolved
    // against a message bundle by the caller — see
    // src/i18n/manifest-labels.test.ts's `rollCallCheckpointText` coverage —
    // `RollCallCheckpoint` itself is already the code.
  });

  it("finds the highest recorded dive number, or 0 with no after-dive history", () => {
    const t0 = new Date("2026-06-01T10:00:00Z");
    const boarded = (bookingId: string, checkpoint: string, occurredAt = t0) => ({
      ...SOLD_AS_DIVER,
      bookingId,
      checkpoint,
      status: "boarded",
      occurredAt,
      createdAt: occurredAt,
      seq: 0,
    });

    expect(maxRecordedDiveNumber([])).toBe(0);
    expect(maxRecordedDiveNumber([boarded("b1", "departure")])).toBe(0);
    expect(maxRecordedDiveNumber([boarded("b1", "departure"), boarded("b1", "after_dive_1")])).toBe(
      1,
    );
    expect(
      maxRecordedDiveNumber([
        boarded("b1", "after_dive_1"),
        boarded("b2", "after_dive_3"),
        boarded("b1", "after_dive_2"),
      ]),
    ).toBe(3);
    expect(
      maxRecordedDiveNumber([boarded("b1", "not-a-checkpoint"), boarded("b1", "after_dive_4")]),
    ).toBe(4);
  });

  const mark = (bookingId: string, checkpoint: string, status: string, at: Date, seq = 0) => ({
    ...SOLD_AS_DIVER,
    bookingId,
    checkpoint,
    status,
    occurredAt: at,
    createdAt: at,
    seq,
  });

  it("ignores a checkpoint whose latest event for that diver is a clear — the mis-tap-then-undo case (dive-domain-expert review finding, CR-006)", () => {
    const t0 = new Date("2026-06-01T10:00:00Z");
    const t1 = new Date("2026-06-01T10:05:00Z");

    // b1 was mis-tapped at after_dive_3, then immediately cleared — no diver
    // was ever actually counted there, so it must not block a plannedDives
    // edit down to 2.
    expect(
      maxRecordedDiveNumber([
        mark("b1", "after_dive_3", "boarded", t0),
        mark("b1", "after_dive_3", "cleared", t1, 1),
        mark("b1", "after_dive_2", "boarded", t0),
      ]),
    ).toBe(2);

    expect(
      maxRecordedDiveNumber([
        mark("b1", "after_dive_3", "cleared", t1, 1),
        mark("b1", "after_dive_3", "boarded", t0),
        mark("b1", "after_dive_2", "boarded", t0),
      ]),
    ).toBe(2);

    // But a second diver genuinely boarded at after_dive_3 (never cleared)
    // means dive 3 really did happen — the checkpoint counts.
    expect(
      maxRecordedDiveNumber([
        mark("b1", "after_dive_3", "boarded", t0),
        mark("b1", "after_dive_3", "cleared", t1, 1),
        mark("b2", "after_dive_3", "boarded", t0),
      ]),
    ).toBe(3);
  });
});

/**
 * **A seat the counter released is still a row, and must not read like a diver
 * who is merely late**.
 */
describe("a seat the counter released", () => {
  const seat = (
    bookingId: string,
    extra: Partial<ManifestDiverInput> = {},
  ): ManifestDiverInput => ({
    ...SOLD_AS_DIVER,
    bookingId,
    fullName: bookingId,
    email: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    readiness: { status: "ready", blockers: [] },
    rentalFit: { state: "own_kit" as const },
    nitroxRequested: false,
    checkedIn: false,
    ...extra,
  });

  it("counts a released seat nobody at the boat has spoken for", () => {
    const manifest = buildTripManifest({
      trip,
      crew: [],
      divers: [seat("booking-late"), seat("booking-written-off", { notHere: true })],
    });
    expect(manifest.summary.notHere).toBe(1);
    // A subset of `awaiting`, never a bucket beside it: the desk's statement
    // is not the crew's, so the checkpoint stays open on both names and the
    // count row's entries still sum to the boat.
    expect(manifest.summary.awaiting).toBe(2);
    expect(manifest.summary.unaccountedFor).toBe(2);
    expect(manifest.summary.boarded + manifest.summary.notBoarded + manifest.summary.awaiting).toBe(
      manifest.summary.totalDivers,
    );
    // The flag itself rides onto the row, which is what the chip reads.
    expect(manifest.divers.find((d) => d.bookingId === "booking-written-off")?.notHere).toBe(true);
  });

  it("stops counting one the boat has since answered for, either way", () => {
    // Boarded: the rail overruled the desk and took the released seat back
    // (`reclaimReleasedSeat`), so counting it would subtract a body that is
    // standing on the deck from the head count's denominator.
    const boarded = buildTripManifest({
      trip,
      crew: [],
      divers: [seat("booking-walked-up", { notHere: true, rollCall: boardedAt() })],
    });
    expect(boarded.summary.notHere).toBe(0);
    expect(boarded.summary.boarded).toBe(1);
    // Not boarded: the crew said the same thing the desk did. One statement
    // per row, and the boat's is the one the row already renders — counting
    // both would take the same diver out of the denominator twice, against
    // `ashore` at an after-dive checkpoint.
    const notBoarded = buildTripManifest({
      trip,
      checkpoint: "after_dive_1",
      crew: [],
      divers: [seat("booking-stayed-ashore", { notHere: true, rollCall: notBoardedAt() })],
    });
    expect(notBoarded.summary.notHere).toBe(0);
    expect(notBoarded.summary.notBoarded).toBe(1);
  });

  it("says nothing at all about a manifest with nobody written off", () => {
    // Absent means false, everywhere: a manifest assembled by hand — and every
    // one that existed before the counter could write the status — has no
    // released seats, and the denominator is the whole roster.
    const manifest = buildTripManifest({ trip, crew: [], divers: [seat("booking-one")] });
    expect(manifest.summary.notHere).toBe(0);
    expect(manifest.divers[0]?.notHere).toBeUndefined();
  });
});

/**
 * **"Running late" changes nothing the head count reads**. The line is
 * the diver's own word, carried for the captain to read; it must never
 * become a roll-call result, close or open a checkpoint, or move a count.
 */
describe("a diver who said they are running late", () => {
  const saidAt = new Date("2026-07-20T11:42:00.000Z");
  const seat = (
    bookingId: string,
    extra: Partial<ManifestDiverInput> = {},
  ): ManifestDiverInput => ({
    ...SOLD_AS_DIVER,
    bookingId,
    fullName: bookingId,
    email: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    readiness: { status: "ready", blockers: [] },
    rentalFit: { state: "own_kit" as const },
    nitroxRequested: false,
    checkedIn: false,
    ...extra,
  });
  const roster = (late: boolean) => [
    seat("uncalled", late ? { runningLateAt: saidAt } : {}),
    seat("boarded", { rollCall: boardedAt(), ...(late ? { runningLateAt: saidAt } : {}) }),
    seat("left-ashore", {
      rollCall: notBoardedAt(),
      ...(late ? { runningLateAt: saidAt } : {}),
    }),
    seat("blocked", {
      readiness: { status: "blocked", blockers: [] },
      ...(late ? { runningLateAt: saidAt } : {}),
    }),
    seat("released", { notHere: true, ...(late ? { runningLateAt: saidAt } : {}) }),
  ];

  for (const checkpoint of ["departure", "after_dive_1"] as const) {
    it(`leaves every count, the completeness and each row's result as they were (${checkpoint})`, () => {
      const quiet = buildTripManifest({ trip, checkpoint, crew: [], divers: roster(false) });
      const late = buildTripManifest({ trip, checkpoint, crew: [], divers: roster(true) });
      expect(late.summary).toEqual(quiet.summary);
      expect(late.completeness).toEqual(quiet.completeness);
      expect(late.divers.map((diver) => diver.rollCall)).toEqual(
        quiet.divers.map((diver) => diver.rollCall),
      );
      expect(late.divers.map((diver) => diver.buddyAlert)).toEqual(
        quiet.divers.map((diver) => diver.buddyAlert),
      );
    });
  }

  it("never makes a checkpoint of only late divers complete", () => {
    const manifest = buildTripManifest({
      trip,
      crew: [],
      divers: [seat("a", { runningLateAt: saidAt }), seat("b", { runningLateAt: saidAt })],
    });
    expect(manifest.summary.awaiting).toBe(2);
    expect(manifest.summary.unaccountedFor).toBe(2);
    expect(manifest.completeness.complete).toBe(false);
  });
});
