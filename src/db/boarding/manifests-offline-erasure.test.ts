import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved, rollCallEventsBothSubjects, shops } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import { signOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  getTripManifest,
  recordCrewRollCall,
  recordRollCall,
  withheldOfflineRollCallNoteDisposition,
} from "./manifests";

const context = fileScopedShopContext();

async function fixture() {
  const { db, shop } = context;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((candidate) => candidate.title.startsWith("Two-Tank Reef — Molasses"));
  if (!trip) throw new Error("demo reef trip missing");
  const [erased, other] = await getTripRoster(db, shop.id, trip.id);
  const owner = (await listStaff(db, shop.id)).find((entry) => entry.roles.includes("owner"));
  const manifest = await getTripManifest(db, shop.id, trip.id);
  const crew = manifest?.crew[0];
  if (!erased || !other || !owner || !crew) throw new Error("roll-call fixture missing");
  if (erased.booking.personId === other.booking.personId) {
    throw new Error("roll-call fixture needs two different divers");
  }
  const issuedEpoch = shop.offlineErasureEpoch;
  /** A sync from a saved copy; by default one saved before anything below was erased. */
  const savedCopy = (epoch = issuedEpoch) => {
    const snapshotId = randomUUID();
    const occurredAt = nowDate();
    return {
      source: "offline" as const,
      clientEventId: randomUUID(),
      offlineSnapshotSavedAt: new Date(occurredAt.getTime() - 1_000),
      offlineSnapshotId: snapshotId,
      offlineErasureEpochToken: signOfflineErasureEpoch({
        shopId: shop.id,
        tripId: trip.id,
        snapshotId,
        epoch,
        snapshotRevision: 1,
      }),
      occurredAt,
    };
  };
  const eraseDiver = async () => {
    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: erased.booking.personId,
      actorPersonId: owner.person.id,
    });
    expect(result).toMatchObject({ ok: true, alreadyAnonymized: false });
  };
  const diverNote = async (clientEventId: string) => {
    const [event] = await db
      .select({
        note: rollCallEventsBothSubjects.note,
        status: rollCallEventsBothSubjects.status,
        occurredAt: rollCallEventsBothSubjects.occurredAt,
      })
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.clientEventId, clientEventId));
    return event;
  };
  const crewNote = async (clientEventId: string) => {
    const [event] = await db
      .select({
        note: rollCallEventsBothSubjects.note,
        status: rollCallEventsBothSubjects.status,
        occurredAt: rollCallEventsBothSubjects.occurredAt,
      })
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.clientEventId, clientEventId));
    return event;
  };
  return {
    db,
    shop,
    trip,
    erased,
    other,
    owner: owner.person,
    crew,
    savedCopy,
    eraseDiver,
    diverNote,
    crewNote,
  };
}

/**
 * Erasure removes the erased person's own data (ADR 20260802-diver-data-erasure), so a stale
 * offline note is dropped only when it is
 * that person's own: their roll-call note, or their own crew row.
 */
describe("offline roll-call notes after erasure", () => {
  it("refuses a withheld-note check by an inactive actor and needs no token for an empty note", async () => {
    const f = await fixture();
    const input = {
      shopId: f.shop.id,
      tripId: f.trip.id,
      snapshotId: randomUUID(),
      recordedByPersonId: f.owner.id,
      bookingId: f.other.booking.id,
    };
    expect(await withheldOfflineRollCallNoteDisposition(f.db, { ...input, note: null })).toEqual({
      ok: true,
    });
    expect(
      await withheldOfflineRollCallNoteDisposition(f.db, {
        ...input,
        recordedByPersonId: f.other.booking.personId,
        note: "synthetic note",
      }),
    ).toEqual({ ok: false });
  });

  it("keeps a withheld note for an unaffected subject after another person's erasure", async () => {
    const f = await fixture();
    const snapshot = f.savedCopy();
    await f.eraseDiver();
    expect(
      await withheldOfflineRollCallNoteDisposition(f.db, {
        shopId: f.shop.id,
        tripId: f.trip.id,
        recordedByPersonId: f.owner.id,
        snapshotId: snapshot.offlineSnapshotId,
        token: snapshot.offlineErasureEpochToken,
        bookingId: f.other.booking.id,
        note: "synthetic note",
      }),
    ).toEqual({ ok: true });
    expect(
      await withheldOfflineRollCallNoteDisposition(f.db, {
        shopId: f.shop.id,
        tripId: f.trip.id,
        recordedByPersonId: f.owner.id,
        snapshotId: snapshot.offlineSnapshotId,
        token: snapshot.offlineErasureEpochToken,
        crewPersonId: f.crew.id,
        note: "synthetic note",
      }),
    ).toEqual({ ok: true });
    expect(
      await withheldOfflineRollCallNoteDisposition(f.db, {
        shopId: f.shop.id,
        tripId: f.trip.id,
        recordedByPersonId: f.owner.id,
        snapshotId: snapshot.offlineSnapshotId,
        token: snapshot.offlineErasureEpochToken,
        note: "synthetic note",
      }),
    ).toEqual({ ok: true, noteDisposition: "discarded_erasure_cutoff" });
  });

  it("discards a withheld note for an erased crew member after an epoch change", async () => {
    const f = await fixture();
    const snapshot = f.savedCopy();
    await f.db
      .update(peopleWithRemoved)
      .set({ anonymizedAt: nowDate(), deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, f.crew.id));
    await f.db
      .update(shops)
      .set({ offlineErasureEpoch: f.shop.offlineErasureEpoch + 1 })
      .where(eq(shops.id, f.shop.id));
    expect(
      await withheldOfflineRollCallNoteDisposition(f.db, {
        shopId: f.shop.id,
        tripId: f.trip.id,
        recordedByPersonId: f.owner.id,
        snapshotId: snapshot.offlineSnapshotId,
        token: snapshot.offlineErasureEpochToken,
        crewPersonId: f.crew.id,
        note: "synthetic note",
      }),
    ).toEqual({ ok: true, noteDisposition: "discarded_erasure_cutoff" });
  });
  it("drops a pre-erasure note on the erased diver's own booking and keeps the mark", async () => {
    const f = await fixture();
    await f.eraseDiver();
    const sync = f.savedCopy();

    const result = await recordRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: f.erased.booking.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Seen at the ladder.",
    });

    expect(result).toMatchObject({ ok: true, noteDisposition: "discarded_erasure_cutoff" });
    expect(await f.diverNote(sync.clientEventId)).toEqual({
      note: null,
      status: "not_boarded",
      occurredAt: sync.occurredAt,
    });
  });

  it("keeps a note written on a copy saved after the erasure, even on the erased diver's booking", async () => {
    const f = await fixture();
    await f.eraseDiver();
    const [current] = await f.db
      .select({ epoch: shops.offlineErasureEpoch })
      .from(shops)
      .where(eq(shops.id, f.shop.id));
    if (!current) throw new Error("shop missing");
    const sync = f.savedCopy(current.epoch);

    const result = await recordRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: f.erased.booking.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Seen at the ladder.",
    });

    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty("noteDisposition");
    expect(await f.diverNote(sync.clientEventId)).toMatchObject({ note: "Seen at the ladder." });
  });

  it("keeps a pre-erasure note on another diver when somebody else was erased", async () => {
    const f = await fixture();
    await f.eraseDiver();
    const sync = f.savedCopy();

    const result = await recordRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: f.other.booking.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Last seen at the mooring line.",
    });

    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty("noteDisposition");
    expect(await f.diverNote(sync.clientEventId)).toEqual({
      note: "Last seen at the mooring line.",
      status: "not_boarded",
      occurredAt: sync.occurredAt,
    });
  });

  it("keeps a pre-erasure crew note when the erased person is somebody else", async () => {
    const f = await fixture();
    await f.eraseDiver();
    const sync = f.savedCopy();

    const result = await recordCrewRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      personId: f.crew.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Last seen at the mooring line.",
    });

    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty("noteDisposition");
    expect(await f.crewNote(sync.clientEventId)).toEqual({
      note: "Last seen at the mooring line.",
      status: "not_boarded",
      occurredAt: sync.occurredAt,
    });
  });

  it("drops a pre-erasure note on an erased crew member's own row and keeps the mark", async () => {
    const f = await fixture();
    // `anonymizeDiver` refuses a current staff member, so this writes what a
    // committed erasure of this person leaves behind: the record marked and
    // the shop's epoch advanced in the same commit.
    await f.db
      .update(peopleWithRemoved)
      .set({ anonymizedAt: nowDate(), deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, f.crew.id));
    await f.db
      .update(shops)
      .set({ offlineErasureEpoch: f.shop.offlineErasureEpoch + 1 })
      .where(eq(shops.id, f.shop.id));
    const sync = f.savedCopy();

    const result = await recordCrewRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      personId: f.crew.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Seen at the ladder.",
    });

    expect(result).toMatchObject({ ok: true, noteDisposition: "discarded_erasure_cutoff" });
    expect(await f.crewNote(sync.clientEventId)).toEqual({
      note: null,
      status: "not_boarded",
      occurredAt: sync.occurredAt,
    });
  });

  it("still drops a note whose snapshot token does not verify", async () => {
    const f = await fixture();
    const sync = { ...f.savedCopy(), offlineErasureEpochToken: "not-a-signed-epoch" };

    const result = await recordRollCall(f.db, {
      shopId: f.shop.id,
      tripId: f.trip.id,
      bookingId: f.other.booking.id,
      recordedByPersonId: f.owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      ...sync,
      note: "Last seen at the mooring line.",
    });

    expect(result).toMatchObject({ ok: true, noteDisposition: "discarded_unverified_snapshot" });
    expect((await f.diverNote(sync.clientEventId))?.note).toBeNull();
  });
});

describe("a withheld note judged against the saved copy it came from", () => {
  it("is kept while nobody has been erased since that copy", async () => {
    const f = await fixture();
    const snapshot = f.savedCopy();
    const input = {
      shopId: f.shop.id,
      tripId: f.trip.id,
      recordedByPersonId: f.owner.id,
      snapshotId: snapshot.offlineSnapshotId,
      note: "synthetic note",
    };
    const kept = { ...input, token: snapshot.offlineErasureEpochToken };
    expect(await withheldOfflineRollCallNoteDisposition(f.db, kept)).toEqual({ ok: true });
    expect(await withheldOfflineRollCallNoteDisposition(f.db, input)).toEqual({
      ok: true,
      noteDisposition: "discarded_unverified_snapshot",
    });
  });
});
