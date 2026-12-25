import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rollCallEventsBothSubjects } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff } from "@/db/trips/trips";
import { canonicalRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { effectiveCausalRows, scopedCausalEvidence } from "./roll-call-causal-evidence";

const base = {
  shopId: "shop",
  tripId: "trip",
  subjectKind: "diver",
  bookingId: "seat",
  crewPersonId: null,
  checkpoint: "after_dive_1",
  meetingDay: null,
  clientEventId: null,
  statementStatus: "boarded",
  observedEvidenceIds: null,
  reconcilesEvidence: false,
  retractsEventId: null,
  seq: 1,
} as const;

type Mark = Parameters<typeof scopedCausalEvidence>[0][number];

const mark = (over: Partial<Mark> & { id: string }): Mark => ({ ...base, ...over });

describe("scopedCausalEvidence", () => {
  it("names the phone's own id for a mark taken back, and nothing for one that takes none back", () => {
    const [, undo] = scopedCausalEvidence(
      [
        mark({ id: "first", clientEventId: "phone-1" }),
        mark({ id: "undo", statementStatus: "cleared", retractsEventId: "first" }),
      ],
      "after_dive_1",
    );
    expect(undo?.retracts).toBe("client:phone-1");
    const [first] = scopedCausalEvidence([mark({ id: "first" })], "after_dive_1");
    expect(first?.retracts).toBeUndefined();
  });

  it("keeps an observed mark from a day before only when it was a missing diver", () => {
    const observing = (yesterday: Partial<Mark>) =>
      scopedCausalEvidence(
        [
          mark({ id: "yesterday", meetingDay: 0, ...yesterday }),
          mark({
            id: "today",
            meetingDay: 1,
            observedEvidenceIds: ["server:yesterday", "not-synced"],
          }),
        ],
        "after_dive_1",
      )[1]?.observed;
    expect(observing({ statementStatus: "boarded" })).toEqual(["not-synced"]);
    expect(observing({ statementStatus: "not_boarded" })).toEqual([
      "server:yesterday",
      "not-synced",
    ]);
  });

  it("puts a mark that names no day on the day it is told", () => {
    const observed = (fallbackDay: number) =>
      scopedCausalEvidence(
        [
          mark({ id: "undated" }),
          mark({ id: "dated", meetingDay: 1, observedEvidenceIds: ["server:undated"] }),
        ],
        "after_dive_1",
        fallbackDay,
      )[1]?.observed;
    expect(observed(1)).toEqual(["server:undated"]);
    expect(observed(0)).toEqual([]);
    const undatedObserver = scopedCausalEvidence(
      [
        mark({ id: "dated", meetingDay: 1 }),
        mark({ id: "undated", observedEvidenceIds: ["server:dated"] }),
      ],
      "after_dive_1",
      1,
    );
    expect(undatedObserver[1]?.observed).toEqual(["server:dated"]);
  });
});

describe("effectiveCausalRows", () => {
  const ctx = fileScopedShopContext();

  async function boardedMark() {
    const { db, shop } = ctx;
    const trip = await insertTrip(db, shop.id);
    const diver = await insertPerson(db, shop.id);
    const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    const [written] = await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: seat.id,
      recordedByPersonId: staff.person.id,
      status: "boarded",
      checkpoint: "after_dive_1",
      occurredAt: nowDate(),
    });
    if (!written) throw new Error("mark not written");
    const [event] = await db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.id, written.id));
    if (!event) throw new Error("mark missing");
    return { ...event, meetingDay: null };
  }

  it("folds each day's newest mark from the ones it was told of, and leaves out the rest", async () => {
    const boarded = await boardedMark();
    const undo = {
      ...boarded,
      id: "undo",
      clientEventId: null,
      seq: boarded.seq + 1,
      status: "boarded" as const,
      statementStatus: "cleared" as const,
      observedEvidenceIds: [canonicalRollCallEvidenceId(boarded)],
      retractsEventId: boarded.id,
    };
    const rows = [boarded, undo].map((event) => ({ event, day: 0 }));
    const both = effectiveCausalRows(rows, () => true);
    expect(both.map(({ event }) => [event.id, event.status])).toEqual([
      [boarded.id, "boarded"],
      ["undo", "cleared"],
    ]);
    const first = effectiveCausalRows(rows, (event) => event.id === boarded.id);
    expect(first.map(({ event }) => [event.id, event.status])).toEqual([[boarded.id, "boarded"]]);
  });

  it("keeps a mark that names no day on the day its trip is told", async () => {
    const undated = await boardedMark();
    const dated = { ...undated, id: "dated", clientEventId: null, seq: undated.seq + 1 };
    const statuses = (day: number) =>
      effectiveCausalRows(
        [
          { event: { ...undated, statementStatus: "not_boarded" as const }, day },
          { event: { ...dated, meetingDay: 1, observedEvidenceIds: [] }, day: 1 },
        ],
        () => true,
      ).map(({ event }) => event.evidenceConflict);
    expect(statuses(1)).toEqual([undated.evidenceConflict, true]);
    expect(statuses(0)).toEqual([false, false]);
  });
});
