import { and, count, eq, ne, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { crewMarks, rollCallEventsBothSubjects, tripAssignments } from "@/db/schema";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { compareMarkOrder } from "@/lib/boarding/roll-call";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { instance, record } from "@/test/narrow";
import { ensureTripAssignment } from "@/test/rows";
import { getTripManifest, recordCrewRollCall, recordRollCall } from "./manifests";
import { CLIENT_EVENT_CONFLICT } from "./offline-replay";
import { isNewerMark, newestMarkFirst, oldestMarkFirst } from "./roll-call-order";
import {
  asCrewMark,
  asSeatMark,
  countRollCallMarks,
  crewSubject,
  markKindIs,
  markSubjectId,
  splitRollCallRows,
} from "./roll-call-subject";

/**
 * **Seat and crew are one ledger**: `roll_call_events` holds
 * both halves of a head count behind `subject_kind`. These are the ways that
 * could go wrong — a row about nobody, a crew tap counted as a diver, a device
 * id that names one half answered as the other — each refused or kept apart.
 */

const ctx = fileScopedShopContext();
const MINUTE_MS = 60_000;

async function reefWithCrew(db: AppDb, shopId: string) {
  const trips = await upcomingTripsWithCounts(db, shopId, new Date(0));
  const reef = trips.find((trip) => trip.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [seat] = await getTripRoster(db, shopId, reef.id);
  if (!seat) throw new Error("demo reef trip has nobody on it");
  const [staff] = await listStaff(db, shopId);
  if (!staff) throw new Error("demo staff missing");
  await ensureTripAssignment(db, { shopId: shopId, tripId: reef.id, personId: staff.person.id });
  return { tripId: reef.id, bookingId: seat.booking.id, staffId: staff.person.id };
}

/** One insert in its own savepoint, so a refusal does not abort the test's transaction. */
async function refusal(db: AppDb, row: SeedRollCallEvidenceInput) {
  try {
    await db.transaction(async (tx) => {
      await seedRollCallEvidence(tx, row);
    });
  } catch (error) {
    const { cause } = instance(error, Error);
    return cause ? (record(cause).constraint ?? "unknown") : "unknown";
  }
  return null;
}

function offlineEvent(clientEventId: string) {
  const savedAt = new Date(nowMs() - 10 * MINUTE_MS);
  return {
    source: "offline" as const,
    clientEventId,
    offlineSnapshotSavedAt: savedAt,
    occurredAt: new Date(savedAt.getTime() + MINUTE_MS),
  };
}

describe("a roll-call mark names exactly one subject", () => {
  it("refuses a seat mark with no booking, or one that also names a crew member", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const base = { shopId: shop.id, tripId, recordedByPersonId: staffId, occurredAt: nowDate() };
    expect(await refusal(db, { ...base, status: "boarded" })).toBe("roll_call_events_subject");
    expect(
      await refusal(db, { ...base, bookingId, crewPersonId: staffId, status: "boarded" }),
    ).toBe("roll_call_events_subject");
  });

  it("refuses a crew mark left at the seat default, or one that names a booking", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const base = { shopId: shop.id, tripId, recordedByPersonId: staffId, occurredAt: nowDate() };
    // Fixtures that name no kind mean a seat, so a crew mark that forgot to
    // say `crew` is refused here.
    expect(await refusal(db, { ...base, crewPersonId: staffId, status: "boarded" })).toBe(
      "roll_call_events_subject",
    );
    expect(await refusal(db, { ...base, subjectKind: "crew", status: "boarded" })).toBe(
      "roll_call_events_subject",
    );
    expect(
      await refusal(db, {
        ...base,
        ...crewSubject(staffId),
        bookingId,
        status: "boarded",
      }),
    ).toBe("roll_call_events_subject");
  });

  it("refuses a row that names no subject kind at all", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const row = {
      shopId: shop.id,
      tripId,
      bookingId,
      recordedByPersonId: staffId,
      status: "boarded" as const,
      statementStatus: "boarded" as const,
      causalFrontier: ["evidence"],
      occurredAt: nowDate(),
    };
    // The refused insert runs in a savepoint so the shared test transaction survives it.
    await expect(
      db.transaction(async (tx) => {
        // @ts-expect-error `subjectKind` is required: the table has no default.
        await tx.insert(rollCallEventsBothSubjects).values(row);
      }),
    ).rejects.toMatchObject({
      cause: { code: "23502", column: "subject_kind" },
    });
    await db.insert(rollCallEventsBothSubjects).values({ ...row, subjectKind: "seat" });
  });

  it("keeps each half's evidence on its own half", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const at = nowDate();
    const seat = {
      shopId: shop.id,
      tripId,
      bookingId,
      recordedByPersonId: staffId,
      occurredAt: at,
    };
    const crew = {
      shopId: shop.id,
      tripId,
      ...crewSubject(staffId),
      recordedByPersonId: staffId,
      occurredAt: at,
    };
    // A crew member has no readiness to snapshot, and no card evidence.
    expect(await refusal(db, { ...crew, status: "boarded", readinessStatus: "ready" })).toBe(
      "roll_call_events_readiness_snapshot_shape",
    );
    expect(
      await refusal(db, {
        ...crew,
        status: "boarded",
        certificationSnapshot: [],
        certificationSnapshotStartedAt: at,
        certificationSnapshotCapturedAt: at,
      }),
    ).toBe("roll_call_events_certification_snapshot_shape");
    expect(
      await refusal(db, {
        ...crew,
        status: "boarded",
        source: "offline",
        offlineSnapshotSavedAt: at,
      }),
    ).toBe("roll_call_events_offline_snapshot_seat_only");
    // And a diver's seat never carries a crew credential observation.
    expect(
      await refusal(db, {
        ...seat,
        status: "boarded",
        credentialSnapshot: [],
        credentialSnapshotStartedAt: at,
        credentialSnapshotCapturedAt: at,
      }),
    ).toBe("roll_call_events_credential_snapshot_shape");
    // The well-formed rows of both kinds go in.
    expect(await refusal(db, { ...seat, status: "boarded", readinessStatus: "ready" })).toBeNull();
    expect(await refusal(db, { ...crew, status: "boarded" })).toBeNull();
  });
});

describe("the two halves of one head count stay apart", () => {
  it("never counts a crew tap as a diver, nor a diver's tap as crew", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const before = await getTripManifest(db, shop.id, tripId);
    if (!before) throw new Error("reef manifest missing");

    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId,
        personId: staffId,
        recordedByPersonId: staffId,
        status: "boarded",
      }),
    ).resolves.toMatchObject({ ok: true });
    const crewOnly = await getTripManifest(db, shop.id, tripId);
    expect(crewOnly?.summary.boarded).toBe(before.summary.boarded);
    expect(crewOnly?.summary.awaiting).toBe(before.summary.awaiting);
    expect(crewOnly?.completeness.crewCounts.crewAwaiting).toBe(
      before.completeness.crewCounts.crewAwaiting - 1,
    );

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId,
        bookingId,
        recordedByPersonId: staffId,
        status: "not_boarded",
      }),
    ).resolves.toMatchObject({ ok: true });
    const both = await getTripManifest(db, shop.id, tripId);
    expect(both?.summary.notBoarded).toBe(before.summary.notBoarded + 1);
    expect(both?.completeness.crewCounts.crewAwaiting).toBe(
      crewOnly?.completeness.crewCounts.crewAwaiting,
    );
  });

  it("counts one shop's marks of one half, less any it is told to leave out", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const seats = await countRollCallMarks(db, shop.id, "seat");
    const crew = await countRollCallMarks(db, shop.id, "crew");
    const mark = {
      shopId: shop.id,
      tripId,
      recordedByPersonId: staffId,
      status: "boarded" as const,
    };
    await seedRollCallEvidence(db, [
      { ...mark, bookingId, occurredAt: nowDate() },
      { ...mark, bookingId, checkpoint: "after_dive_1", occurredAt: nowDate() },
      { ...mark, ...crewSubject(staffId), occurredAt: nowDate() },
    ]);
    expect(await countRollCallMarks(db, shop.id, "seat")).toBe(seats + 2);
    expect(await countRollCallMarks(db, shop.id, "crew")).toBe(crew + 1);
    expect(await countRollCallMarks(db, crypto.randomUUID(), "seat")).toBe(0);
    const elsewhere = ne(rollCallEventsBothSubjects.tripId, tripId);
    const [here] = await db
      .select({ n: count() })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, tripId),
          eq(rollCallEventsBothSubjects.subjectKind, "seat"),
        ),
      );
    expect(await countRollCallMarks(db, shop.id, "seat", elsewhere)).toBe(
      seats + 2 - (here?.n ?? 0),
    );
  });

  it("refuses a crew replay under an id a seat mark already holds, and writes nothing", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const shared = offlineEvent(crypto.randomUUID());
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId,
        bookingId,
        recordedByPersonId: staffId,
        status: "not_boarded",
        ...shared,
      }),
    ).resolves.toMatchObject({ ok: true });

    const crewReplay = await recordCrewRollCall(db, {
      shopId: shop.id,
      tripId,
      personId: staffId,
      recordedByPersonId: staffId,
      status: "boarded",
      ...shared,
    });

    // Never `duplicate`: that would mark the crew tap applied when nothing
    // about the crew member was written.
    expect(crewReplay).toEqual({ ok: false, reason: CLIENT_EVENT_CONFLICT });
    const crewRows = await db
      .select({ id: rollCallEventsBothSubjects.id })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, tripId),
          eq(rollCallEventsBothSubjects.crewPersonId, staffId),
        ),
      );
    expect(crewRows).toEqual([]);
  });

  it("refuses a seat replay under an id a crew mark already holds", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const shared = offlineEvent(crypto.randomUUID());
    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId,
        personId: staffId,
        recordedByPersonId: staffId,
        status: "boarded",
        ...shared,
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId,
        bookingId,
        recordedByPersonId: staffId,
        status: "boarded",
        ...shared,
      }),
    ).resolves.toEqual({ ok: false, reason: CLIENT_EVENT_CONFLICT });
    const seatRows = await db
      .select({ id: rollCallEventsBothSubjects.id })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, tripId),
          eq(rollCallEventsBothSubjects.bookingId, bookingId),
        ),
      );
    expect(seatRows).toEqual([]);
  });

  it("answers a crew replay of its own crew mark as a duplicate", async () => {
    const { db, shop } = ctx;
    const { tripId, staffId } = await reefWithCrew(db, shop.id);
    const mark = {
      shopId: shop.id,
      tripId,
      personId: staffId,
      recordedByPersonId: staffId,
      status: "boarded" as const,
      ...offlineEvent(crypto.randomUUID()),
    };
    const first = await recordCrewRollCall(db, mark);
    expect(first).toMatchObject({ ok: true });
    await expect(recordCrewRollCall(db, mark)).resolves.toMatchObject({
      ok: true,
      duplicate: true,
    });
  });
});

describe("an after-dive count with a diver still down", () => {
  it("stays open on the diver, however many crew are back", async () => {
    const { db, shop } = ctx;
    const { tripId, bookingId, staffId } = await reefWithCrew(db, shop.id);
    const at = nowDate();
    const seat = { shopId: shop.id, tripId, bookingId, recordedByPersonId: staffId };
    const assigned = await db
      .select({ personId: tripAssignments.personId })
      .from(tripAssignments)
      .where(eq(tripAssignments.tripId, tripId));
    await seedRollCallEvidence(db, [
      { ...seat, status: "boarded", checkpoint: "departure", occurredAt: at },
      { ...seat, status: "not_boarded", checkpoint: "after_dive_1", occurredAt: at },
      ...assigned.flatMap(({ personId }) =>
        (["departure", "after_dive_1"] as const).map((checkpoint) => ({
          shopId: shop.id,
          tripId,
          ...crewSubject(personId),
          recordedByPersonId: staffId,
          status: "boarded" as const,
          checkpoint,
          occurredAt: at,
        })),
      ),
    ]);
    const manifest = await getTripManifest(db, shop.id, tripId, "after_dive_1");
    // Every crew member back is not a diver back: the seat still reads missing.
    expect(manifest?.completeness.crewCounts).toMatchObject({
      crewAwaiting: 0,
      crewNotBackAboard: 0,
    });
    expect(manifest?.summary.notBackAboard).toBe(1);
    expect(manifest?.completeness.complete).toBe(false);
  });
});

describe("reading a row by its subject", () => {
  const row = (subjectKind: "seat" | "crew", bookingId: string | null, crew: string | null) => ({
    subjectKind,
    bookingId,
    crewPersonId: crew,
  });

  it("names the subject of each kind", () => {
    expect(markSubjectId(row("seat", "b", null))).toBe("b");
    expect(markSubjectId(row("crew", null, "p"))).toBe("p");
  });

  it("throws rather than keying anybody under a missing id", () => {
    expect(() => markSubjectId(row("seat", null, "p"))).toThrow(/seat mark with no subject/);
    expect(() => markSubjectId(row("crew", "b", null))).toThrow(/crew mark with no subject/);
  });

  it("refuses to read one half as the other", () => {
    expect(() => asSeatMark(row("crew", null, "p"))).toThrow(/crew mark read as a seat/);
    expect(() => asCrewMark(row("seat", "b", null))).toThrow(/seat mark read as crew/);
  });

  it("splits a mixed read by kind, never by which id happens to be set", () => {
    const { seats, crew } = splitRollCallRows([
      row("seat", "b1", null),
      row("crew", null, "p1"),
      row("seat", "b2", null),
    ]);
    expect(seats.map((seat) => seat.bookingId)).toEqual(["b1", "b2"]);
    expect(crew.map((member) => member.crewPersonId)).toEqual(["p1"]);
    expect(() => splitRollCallRows([row("seat", null, "p")])).toThrow();
  });
});

describe("the order of roll-call marks (one helper, src/db/boarding/roll-call-order.ts)", () => {
  // One instant, one transaction: only `seq` still says which tap came last.
  async function twoTapsInOneInstant() {
    const { db, shop } = ctx;
    const { tripId, staffId } = await reefWithCrew(db, shop.id);
    const at = new Date("2026-07-21T13:30:00.000Z");
    const base = {
      shopId: shop.id,
      tripId,
      ...crewSubject(staffId),
      recordedByPersonId: staffId,
      checkpoint: "after_dive_1" as const,
      occurredAt: at,
      createdAt: at,
    };
    // The second insert is the later tap: "not back aboard" after "boarded".
    await seedRollCallEvidence(db, { ...base, status: "boarded" });
    await seedRollCallEvidence(db, { ...base, status: "not_boarded" });
    const scope = and(eq(crewMarks.shopId, shop.id), eq(crewMarks.tripId, tripId));
    return { db, scope };
  }

  it("puts the later of two same-instant taps first, so a missing crew member stays missing", async () => {
    const { db, scope } = await twoTapsInOneInstant();
    const newest = await db
      .select()
      .from(crewMarks)
      .where(scope)
      .orderBy(...newestMarkFirst(crewMarks));
    const oldest = await db
      .select()
      .from(crewMarks)
      .where(scope)
      .orderBy(...oldestMarkFirst(crewMarks));
    expect(newest.map((row) => row.status)).toEqual(["not_boarded", "boarded"]);
    expect(oldest.map((row) => row.status)).toEqual(["boarded", "not_boarded"]);
    expect([...newest].sort(compareMarkOrder).map((row) => row.status)).toEqual([
      "boarded",
      "not_boarded",
    ]);
  });

  it("finds no newer mark only for the standing one", async () => {
    const { db, scope } = await twoTapsInOneInstant();
    const newer = alias(crewMarks, "newer");
    const newerMark = db
      .select({ id: newer.id })
      .from(newer)
      .where(
        and(
          eq(newer.tripId, crewMarks.tripId),
          eq(newer.crewPersonId, crewMarks.crewPersonId),
          isNewerMark(newer, crewMarks),
        ),
      );
    const standing = await db
      .select({ status: crewMarks.status })
      .from(crewMarks)
      .where(and(scope, notExists(newerMark)));
    expect(standing).toEqual([{ status: "not_boarded" }]);
  });
});

describe("markKindIs", () => {
  it("names the table it is given, so it holds inside a query on an alias", () => {
    const older = alias(rollCallEventsBothSubjects, "older");
    const query = ctx.db
      .select({ id: older.id })
      .from(older)
      .where(markKindIs(older, "seat"))
      .toSQL();
    expect(query.sql).toContain(`"older"."subject_kind" = 'seat'`);
  });
});
