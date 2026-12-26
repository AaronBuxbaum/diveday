import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { activityEvents, bookings, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { anonymizeDiver } from "@/features/records/anonymize";
import { activityLine } from "@/i18n/activity-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { ACTIVITY_REDACTED } from "@/lib/records/activity";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { insertShop } from "@/test/rows";
import {
  addDiverNote,
  addInternalNote,
  deleteDiverNote,
  deleteInternalNote,
  listBookingNotes,
  listDiverNotesForTrip,
  listDiverRecordNotes,
  restoreInternalNote,
} from "./internal-notes";
import { listTripActivity, pagedDiverActivity, recordDiverSelfCancel } from "./operations";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/** The notes written on the diver record itself, not on one of their bookings. */
async function personScopedNotes(db: AppDb, shopId: string, personId: string) {
  const notes = await listDiverRecordNotes(db, shopId, personId);
  return notes.filter((row) => row.note.bookingId === null);
}

describe("staff-only operational context", () => {
  it("saves a private booking note before boarding and records a plain-language activity event", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    await expect(
      addInternalNote(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId: rosterEntry.booking.id,
        actorPersonId: actor.person.id,
        body: "  Prefers the shaded bench during setup.  ",
      }),
    ).resolves.toMatchObject({ body: "Prefers the shaded bench during setup." });

    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(1);
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "note_added",
      params: { actor: actor.person.fullName, diver: rosterEntry.person.fullName },
    });
  });

  it("reads a same-instant trail newest-first, whatever order the heap returns", async () => {
    // Adding then deleting a note writes two events. Under the frozen test
    // clock they carry the *identical* `occurred_at`, so time alone cannot
    // order them and Postgres is free to hand back whichever row it reaches
    // first — which changes the moment anything moves rows on disk. A VACUUM
    // does exactly that, and it flipped this list in the visual baseline:
    // "deleted a private note" rendered above the "added" it followed.
    //
    // A database of its own, not the file's shared transaction: VACUUM refuses
    // to run inside a transaction block (src/test/db.ts, "When NOT to use this").
    const { db, shop } = await seededShopContext();
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    const note = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Bring the spare mask strap.",
    });
    if (!note) throw new Error("expected the note to be created");
    await deleteInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      noteId: note.id,
      actorPersonId: actor.person.id,
    });

    const trail = await listTripActivity(db, shop.id, trip.id);
    const [newest, next] = trail;
    // Both share an instant, so this passes only because `seq` breaks the tie.
    expect(newest?.occurredAt).toEqual(next?.occurredAt);
    expect(newest?.code).toBe("note_deleted");
    expect(next?.code).toBe("note_added");

    // And it survives the rows physically moving, which is the whole point.
    await db.execute(sql`vacuum full activity_events`);
    expect((await listTripActivity(db, shop.id, trip.id)).map((row) => row.code)).toEqual(
      trail.map((row) => row.code),
    );
  });

  it("refuses blank notes and cross-shop booking access", async () => {
    const { db, shop } = ctx;
    const [actor] = await listStaff(db, shop.id);
    if (!actor) throw new Error("expected seeded staff");
    await expect(
      addInternalNote(db, {
        shopId: shop.id,
        tripId: "00000000-0000-4000-8000-000000000099",
        bookingId: "00000000-0000-4000-8000-000000000099",
        actorPersonId: actor.person.id,
        body: "note",
      }),
    ).resolves.toBeNull();
    await expect(
      addInternalNote(db, {
        shopId: shop.id,
        tripId: "not-a-uuid",
        bookingId: "not-a-uuid",
        actorPersonId: actor.person.id,
        body: "note",
      }),
    ).resolves.toBeNull();
    await expect(
      addInternalNote(db, {
        shopId: shop.id,
        tripId: "00000000-0000-4000-8000-000000000099",
        bookingId: "00000000-0000-4000-8000-000000000099",
        actorPersonId: actor.person.id,
        body: "   ",
      }),
    ).resolves.toBeNull();
  });

  it("keeps the matched diver's notes off a held seat, and the seat's own notes on it (issue #1690)", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");
    await addDiverNote(db, {
      shopId: shop.id,
      personId: rosterEntry.person.id,
      actorPersonId: actor.person.id,
      body: "Panicked on a deep dive last season; keep them shallow.",
    });
    const seatNote = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Asked at the desk for a later pickup.",
    });
    if (!seatNote) throw new Error("expected the booking note to be created");
    await db
      .update(bookings)
      .set({
        identityUnconfirmedAt: nowDate(),
        identityBookedAs: "Kai Quillfeather",
      })
      .where(eq(bookings.id, rosterEntry.booking.id));

    const personNotes = await listDiverNotesForTrip(db, shop.id, trip.id);
    expect(personNotes.some((row) => row.bookingId === rosterEntry.booking.id)).toBe(false);
    expect(await listBookingNotes(db, shop.id, trip.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ note: expect.objectContaining({ id: seatNote.id }) }),
      ]),
    );
  });

  it("shares a diver note between the diver record and a trip manifest", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    const note = await addDiverNote(db, {
      shopId: shop.id,
      personId: rosterEntry.person.id,
      actorPersonId: actor.person.id,
      body: "  First boat dive since certification; keep the briefing unhurried.  ",
    });
    expect(note).toMatchObject({
      personId: rosterEntry.person.id,
      bookingId: null,
      body: "First boat dive since certification; keep the briefing unhurried.",
    });
    if (!note) throw new Error("expected the diver note to be created");

    expect(await personScopedNotes(db, shop.id, rosterEntry.person.id)).toHaveLength(1);
    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(0);
    expect(await listDiverNotesForTrip(db, shop.id, trip.id)).toEqual([
      expect.objectContaining({
        bookingId: rosterEntry.booking.id,
        authorName: actor.person.fullName,
      }),
    ]);

    const bookingNote = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Bring their preferred mask from the desk bin.",
    });
    if (!bookingNote) throw new Error("expected the booking note to be created");
    const recordNotes = await listDiverRecordNotes(db, shop.id, rosterEntry.person.id);
    expect(recordNotes).toHaveLength(2);
    expect(recordNotes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          note: expect.objectContaining({ id: note.id, bookingId: null }),
          tripId: null,
          tripTitle: null,
        }),
        expect.objectContaining({
          note: expect.objectContaining({ id: bookingNote.id, bookingId: rosterEntry.booking.id }),
          tripId: trip.id,
          tripTitle: trip.title,
        }),
      ]),
    );
  });

  it("deletes a diver note without touching booking-scoped notes", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    const note = await addDiverNote(db, {
      shopId: shop.id,
      personId: rosterEntry.person.id,
      actorPersonId: actor.person.id,
      body: "Remove after the trip.",
    });
    if (!note) throw new Error("expected note to be created");

    await expect(
      deleteDiverNote(db, {
        shopId: shop.id,
        personId: rosterEntry.person.id,
        noteId: note.id,
        actorPersonId: actor.person.id,
      }),
    ).resolves.toBe(true);
    expect(await personScopedNotes(db, shop.id, rosterEntry.person.id)).toHaveLength(0);
    expect(
      (await listTripActivity(db, shop.id, trip.id)).some((row) =>
        Object.values(row.params).some((value) => value.includes(note.body)),
      ),
    ).toBe(false);
  });

  it("deletes a private booking note and records a plain-language activity event", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    const note = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Needs a size-large wetsuit.",
    });
    if (!note) throw new Error("expected note to be created");

    await expect(
      deleteInternalNote(db, {
        shopId: shop.id,
        tripId: trip.id,
        noteId: note.id,
        actorPersonId: actor.person.id,
      }),
    ).resolves.toEqual({
      deleted: true,
      noteId: note.id,
    });
    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(0);
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "note_deleted",
      params: { actor: actor.person.fullName, diver: rosterEntry.person.fullName },
    });
  });

  it("restores the deleted note by its id, as the same row with the same words", async () => {
    // Regression for the roster's delete-then-undo flow (docs/design/principles.md
    // §7): `deleteInternalNoteAction` reads this return value straight into the
    // redirect that drives the toast, and `restoreInternalNoteAction` names the
    // note by that id; a URL never carries the words.
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    const note = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Bring a spare mask for their kid.",
    });
    if (!note) throw new Error("expected note to be created");

    const result = await deleteInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      noteId: note.id,
      actorPersonId: actor.person.id,
    });
    if (!result.deleted) throw new Error("expected the note to be deleted");
    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(0);

    // The delete is soft and its Undo names the note: the same row
    // comes back, never a new one written from text a URL carried.
    expect(result.noteId).toBe(note.id);
    const restored = await restoreInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      noteId: result.noteId,
      actorPersonId: actor.person.id,
    });
    expect(restored).toEqual({ bookingId: note.bookingId });
    const notesAfterRestore = await listBookingNotes(db, shop.id, trip.id);
    expect(notesAfterRestore).toHaveLength(1);
    expect(notesAfterRestore[0]?.note.body).toBe("Bring a spare mask for their kid.");
  });

  it("never restores a note through another shop's id or another trip's page", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const trip = trips.find((row) => row.booked > 0);
    const otherTrip = trips.find((row) => row.id !== trip?.id);
    if (!trip || !otherTrip) throw new Error("expected two trips");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");
    const note = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Allergic to latex.",
    });
    if (!note) throw new Error("expected note to be created");
    await deleteInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      noteId: note.id,
      actorPersonId: actor.person.id,
    });
    const other = await insertShop(db, {
      name: "Elsewhere",
      slug: `elsewhere-${crypto.randomUUID().slice(0, 8)}`,
      timezone: "UTC",
    });

    const attempts = [
      { shopId: other.id, tripId: trip.id },
      { shopId: shop.id, tripId: otherTrip.id },
    ];
    for (const attempt of attempts) {
      expect(
        await restoreInternalNote(db, {
          ...attempt,
          noteId: note.id,
          actorPersonId: actor.person.id,
        }),
      ).toBeNull();
    }
    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(0);
  });

  it("refuses to delete a note that doesn't exist or belongs to another shop", async () => {
    const { db, shop } = ctx;
    const otherShopId = "99999999-8888-4777-8666-555555555555";
    const [actor] = await listStaff(db, shop.id);
    if (!actor) throw new Error("expected seeded staff");

    await expect(
      deleteInternalNote(db, {
        shopId: shop.id,
        tripId: "00000000-0000-4000-8000-000000000099",
        noteId: "00000000-0000-4000-8000-000000000099",
        actorPersonId: actor.person.id,
      }),
    ).resolves.toEqual({ deleted: false });
    await expect(
      deleteInternalNote(db, {
        shopId: shop.id,
        tripId: "not-a-uuid",
        noteId: "not-a-uuid",
        actorPersonId: actor.person.id,
      }),
    ).resolves.toEqual({ deleted: false });

    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    if (!rosterEntry) throw new Error("expected a seeded booking");
    const note = await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Cross-shop deletion attempt target.",
    });
    if (!note) throw new Error("expected note to be created");

    await expect(
      deleteInternalNote(db, {
        shopId: otherShopId,
        tripId: trip.id,
        noteId: note.id,
        actorPersonId: actor.person.id,
      }),
    ).resolves.toEqual({ deleted: false });
    expect(await listBookingNotes(db, shop.id, trip.id)).toHaveLength(1);
  });
});

/**
 * The same append-only table the Guests tab reads, filtered to one person
 * instead of one departure — the question a staffer at the counter actually
 * has. Three things make a line theirs: it happened to a seat of theirs, they
 * did it, or it is about them. That set is not a choice made here; it is the
 * predicate `anonymizeDiver` redacts under, so what a shop can read and what an
 * erasure destroys are the same set by construction.
 */
describe("a diver's own activity trail", () => {
  /** The seeded cast's headline diver — `seed/diver-trail.ts` gives her the longest. */
  async function seededDiver(db: AppDb, shopId: string, fullName: string) {
    const [row] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, fullName)));
    if (!row) throw new Error(`seeded person ${fullName} missing`);
    return row.id;
  }

  it("reads one person's lines newest first, a page at a time", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");

    const first = await pagedDiverActivity(db, shop.id, priya, { pageSize: 3 });
    expect(first.rows).toHaveLength(3);
    expect(first.total).toBeGreaterThan(3);
    expect(first.page).toBe(1);
    const times = first.rows.map((row) => row.occurredAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // Every line is about her by name — the seeded desk trail's own shape.
    for (const row of first.rows) expect(Object.values(row.params)).toContain("Priya Sharma");

    // Page two is the next slice, not the same one again.
    const second = await pagedDiverActivity(db, shop.id, priya, { page: 2, pageSize: 3 });
    expect(second.page).toBe(2);
    expect(second.rows.map((row) => row.id)).not.toEqual(first.rows.map((row) => row.id));
    expect(second.total).toBe(first.total);
  });

  it("lands a request past the end on the last real page, never on an empty one", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");

    const far = await pagedDiverActivity(db, shop.id, priya, { page: 99, pageSize: 3 });
    expect(far.page).toBe(far.pageCount);
    expect(far.rows.length).toBeGreaterThan(0);
  });

  it("carries what a person did, not only what was done about them", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
    const [actor] = await listStaff(db, shop.id);
    if (!rosterEntry || !actor) throw new Error("expected seeded people");

    await addInternalNote(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: rosterEntry.booking.id,
      actorPersonId: actor.person.id,
      body: "Bringing their own computer.",
    });

    // The staffer's own trail — a divemaster's work across every boat they ran,
    // which is the other half of what this table records.
    const theirs = await pagedDiverActivity(db, shop.id, actor.person.id);
    expect(
      theirs.rows.some(
        (row) => row.code === "note_added" && row.params.actor === actor.person.fullName,
      ),
    ).toBe(true);

    const seated = await pagedDiverActivity(db, shop.id, rosterEntry.person.id);
    const line = seated.rows.find((row) => row.bookingId === rosterEntry.booking.id);
    expect(line).toMatchObject({ code: "note_added", subjectPersonId: null });
  });

  it("never reaches another shop's trail through the same person id", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");
    const otherShopId = "99999999-8888-4777-8666-555555555555";

    expect((await pagedDiverActivity(db, shop.id, priya)).total).toBeGreaterThan(0);
    expect(await pagedDiverActivity(db, otherShopId, priya)).toMatchObject({
      total: 0,
      rows: [],
    });

    // A malformed id is an empty trail, never a raised `invalid input syntax
    // for type uuid` — which Postgres would turn into a 500 on a page whose
    // own notFound() is two lines further down.
    expect(await pagedDiverActivity(db, shop.id, "not-a-uuid")).toMatchObject({
      total: 0,
      rows: [],
    });
  });

  /**
   * The reader does no redaction of its own, and must not: an erased person's
   * lines are rewritten to `[redacted]` once, inside the erasure transaction
   * (`src/features/records/anonymize/`). A read-time filter would be a second, weaker copy
   * of that rule — and the weaker copy is the one that gets forgotten. This
   * asserts the outcome the staffer sees either way.
   */
  it("still reads redacted once the person has been erased", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");
    const owner = await seededDiver(db, shop.id, "Dana Reyes");
    expect((await pagedDiverActivity(db, shop.id, priya)).total).toBeGreaterThan(0);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: priya,
      actorPersonId: owner,
    });
    expect(erased.ok).toBe(true);

    const after = await pagedDiverActivity(db, shop.id, priya, { pageSize: 50 });
    expect(after.rows.length).toBeGreaterThan(0);
    for (const row of after.rows) expect(row).toMatchObject(ACTIVITY_REDACTED);
  });

  /**
   * The reported failure: a note written on a diver's record hangs off no seat
   * and is written by a staffer, so neither of the two seat-shaped handles
   * claims it — it landed on the trail of whoever wrote it and never on the
   * record it was written on. `subject_person_id` is what claims it now.
   */
  it("puts a note written on a diver's record on that diver's trail, and on the writer's", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");
    const [actor] = await listStaff(db, shop.id);
    if (!actor) throw new Error("expected seeded staff");

    const before = await pagedDiverActivity(db, shop.id, priya, { pageSize: 100 });
    const note = await addDiverNote(db, {
      shopId: shop.id,
      personId: priya,
      actorPersonId: actor.person.id,
      body: "Keeps her own logbook; ask before writing in it.",
    });
    if (!note) throw new Error("expected the diver note to be created");

    const added = {
      code: "note_added",
      params: { actor: actor.person.fullName, diver: "Priya Sharma" },
    };
    const after = await pagedDiverActivity(db, shop.id, priya, { pageSize: 100 });
    expect(after.total).toBe(before.total + 1);
    expect(after.rows[0]).toMatchObject(added);
    // Still on the writer's own trail too — the actor handle is unchanged.
    const writersTrail = await pagedDiverActivity(db, shop.id, actor.person.id, { pageSize: 100 });
    expect(
      writersTrail.rows.some(
        (row) => row.code === added.code && row.params.diver === added.params.diver,
      ),
    ).toBe(true);

    // The matching delete line lands on the same record, not only on the writer's.
    await expect(
      deleteDiverNote(db, {
        shopId: shop.id,
        personId: priya,
        noteId: note.id,
        actorPersonId: actor.person.id,
      }),
    ).resolves.toBe(true);
    const afterDelete = await pagedDiverActivity(db, shop.id, priya, { pageSize: 100 });
    expect(afterDelete.rows[0]).toMatchObject({
      code: "note_deleted",
      params: { actor: actor.person.fullName, diver: "Priya Sharma" },
    });
  });

  /**
   * The pairing, proven rather than restored: whatever handle claims a line for
   * a person, an erasure of that person destroys its wording. The row inserted
   * here is reachable **only** through `subject_person_id` — a different actor,
   * no booking, and a message that never spells her name, so the erasure
   * sweep's fuzzy name pass cannot reach it either. Drop the subject clause
   * from that sweep and this fails while the reader still hands the line back.
   */
  it("destroys every line the trail claims, whichever handle claims it", async () => {
    const { db, shop } = ctx;
    const priya = await seededDiver(db, shop.id, "Priya Sharma");
    const owner = await seededDiver(db, shop.id, "Dana Reyes");
    const [actor] = await listStaff(db, shop.id);
    if (!actor) throw new Error("expected seeded staff");

    await addDiverNote(db, {
      shopId: shop.id,
      personId: priya,
      actorPersonId: actor.person.id,
      body: "Prefers the second wave.",
    });
    const subjectOnly = {
      code: "record_exported",
      params: { actor: "A staffer", diver: "Priya Sharma" },
    };
    await db.insert(activityEvents).values({
      shopId: shop.id,
      actorPersonId: owner,
      subjectPersonId: priya,
      ...subjectOnly,
    });

    const claimed = await pagedDiverActivity(db, shop.id, priya, { pageSize: 200 });
    expect(claimed.rows.some((row) => row.code === subjectOnly.code)).toBe(true);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: priya,
      actorPersonId: owner,
    });
    expect(erased.ok).toBe(true);

    const after = await pagedDiverActivity(db, shop.id, priya, { pageSize: 200 });
    expect(after.total).toBe(claimed.total);
    for (const row of after.rows) expect(row).toMatchObject(ACTIVITY_REDACTED);
  });
});

describe("a diver's own cancellation on the departure's trail (UX review 2026-10-11, item 19)", () => {
  it("names the seat's own diver, and says when the card was refunded", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("expected a seat");

    await db.transaction((tx) =>
      recordDiverSelfCancel(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        refunded: true,
      }),
    );
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "seat_self_refunded",
      params: { actor: entry.person.fullName },
      // Whose seat, by record, so erasure reaches the line.
      subjectPersonId: entry.person.id,
    });

    await db.transaction((tx) =>
      recordDiverSelfCancel(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        refunded: false,
      }),
    );
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "seat_self_cancelled",
    });
  });

  it("does not name a person for a seat whose identity is held for review (#2467)", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("expected a seat");
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, entry.booking.id));

    await db.transaction((tx) =>
      recordDiverSelfCancel(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        refunded: false,
      }),
    );
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "seat_holder_cancelled",
    });
    await db.transaction((tx) =>
      recordDiverSelfCancel(tx, {
        shopId: shop.id,
        bookingId: entry.booking.id,
        refunded: true,
      }),
    );
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "seat_holder_refunded",
    });
    // The words never carry the matched person's name, in either language.
    const [latest] = await listTripActivity(db, shop.id, trip.id);
    if (!latest) throw new Error("expected a line");
    for (const locale of ["en-US", "es-ES"] as const) {
      expect(activityLine(staffTranslator(locale), latest)).not.toContain(entry.person.fullName);
    }
  });

  it("names the lead and the seat when a party seat went with the lead's cancel (batch 6 item 10)", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 1);
    if (!trip) throw new Error("expected a trip with two seats");
    const [lead, seat] = await getTripRoster(db, shop.id, trip.id);
    if (!lead || !seat) throw new Error("expected two seats");

    await db.transaction((tx) =>
      recordDiverSelfCancel(tx, {
        shopId: shop.id,
        bookingId: seat.booking.id,
        refunded: false,
        party: { leadBookingId: lead.booking.id, seatName: "Milo Ortiz" },
      }),
    );
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "party_seat_self_cancelled",
      params: { actor: lead.person.fullName, diver: "Milo Ortiz" },
    });
  });

  it("still records the diver's act when the shop called the departure off first (#2471)", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("expected a seat");
    await db
      .update(tripsWithDeleted)
      .set({ status: "cancelled", cancelledAt: nowDate() })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(
      await db.transaction((tx) =>
        recordDiverSelfCancel(tx, {
          shopId: shop.id,
          bookingId: entry.booking.id,
          refunded: true,
        }),
      ),
    ).not.toBeNull();
    expect((await listTripActivity(db, shop.id, trip.id))[0]).toMatchObject({
      code: "seat_self_refunded",
      params: { actor: entry.person.fullName },
    });
  });

  it("writes nothing on a departure since deleted, and says so with a null (#2471)", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("expected a seat");
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, trip.id));

    // A deleted departure is off every trail a staffer reads, so the line has
    // nowhere to be seen; the caller logs the null instead of dropping it.
    expect(
      await db.transaction((tx) =>
        recordDiverSelfCancel(tx, {
          shopId: shop.id,
          bookingId: entry.booking.id,
          refunded: false,
        }),
      ),
    ).toBeNull();
  });

  it("writes nothing for a booking that is not this shop's", async () => {
    const { db, shop } = ctx;
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((row) => row.booked > 0);
    if (!trip) throw new Error("expected a booked trip");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("expected a seat");
    const before = (await listTripActivity(db, shop.id, trip.id)).length;
    expect(
      await db.transaction((tx) =>
        recordDiverSelfCancel(tx, {
          shopId: "00000000-0000-4000-8000-000000000000",
          bookingId: entry.booking.id,
          refunded: true,
        }),
      ),
    ).toBeNull();
    expect(await listTripActivity(db, shop.id, trip.id)).toHaveLength(before);
  });
});
