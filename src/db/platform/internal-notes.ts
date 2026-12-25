import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { writeTargetPersonId } from "@/db/people/people";
import { recordNoteLine } from "@/db/platform/operations";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  internalNotes,
  people,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

export async function addInternalNote(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    bookingId: string;
    actorPersonId: string;
    body: string;
  },
) {
  if (![input.shopId, input.tripId, input.bookingId, input.actorPersonId].every(isUuid))
    return null;
  const body = input.body.trim();
  if (!body || body.length > 1_000) return null;
  return db.transaction(async (tx) => {
    const [scope] = await tx
      .select({
        personId: bookings.personId,
        tripId: bookings.tripId,
        diverName: peopleWithRemoved.fullName,
      })
      .from(bookings)
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.tripId, input.tripId),
          eq(bookings.shopId, input.shopId),
          eq(tripsWithDeleted.shopId, input.shopId),
        ),
      )
      .limit(1);
    const [actor] = await tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!scope || !actor) return null;
    const [note] = await tx
      .insert(internalNotes)
      .values({
        shopId: input.shopId,
        bookingId: input.bookingId,
        personId: scope.personId,
        createdByPersonId: input.actorPersonId,
        body,
      })
      .returning();
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: scope.tripId,
      bookingId: input.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_added",
      actor: actor.name,
      diver: scope.diverName,
    });
    return note ?? null;
  });
}

/** A note on the diver record, readable from the diver page and any manifest; context only, never a decision input. */
export async function addDiverNote(
  db: AppDb,
  requested: { shopId: string; personId: string; actorPersonId: string; body: string },
) {
  if (![requested.shopId, requested.personId, requested.actorPersonId].every(isUuid)) return null;
  const body = requested.body.trim();
  if (!body || body.length > 1_000) return null;
  return db.transaction(async (tx) => {
    // A record merged away while a form was open takes the note on the kept one.
    const personId = await writeTargetPersonId(tx, requested.shopId, requested.personId);
    if (!personId) return null;
    const input = { ...requested, personId };
    const [diver] = await tx
      .select({ name: peopleWithRemoved.fullName })
      .from(includingRemoved(peopleWithRemoved))
      .where(
        and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
      )
      .limit(1);
    const [actor] = await tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!diver || !actor) return null;
    const [note] = await tx
      .insert(internalNotes)
      .values({
        shopId: input.shopId,
        personId: input.personId,
        bookingId: null,
        createdByPersonId: input.actorPersonId,
        body,
      })
      .returning();
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      // The seat-shaped handles are both null here, so the subject is the only
      // thing tying this line to the record it was written on.
      subjectPersonId: input.personId,
      code: "note_added",
      actor: actor.name,
      diver: diver.name,
    });
    return note ?? null;
  });
}

/** A soft-deleted booking note (ADR 20260820-every-delete-is-soft); Undo names it by id, never its words in a URL. */
export type DeleteInternalNoteResult = { deleted: true; noteId: string } | { deleted: false };

export async function deleteInternalNote(
  db: AppDb,
  input: { shopId: string; tripId: string; noteId: string; actorPersonId: string },
): Promise<DeleteInternalNoteResult> {
  if (![input.shopId, input.tripId, input.noteId, input.actorPersonId].every(isUuid)) {
    return { deleted: false };
  }
  return db.transaction(async (tx) => {
    const [note] = await tx
      .select({
        // `bookings.id`, not the nullable `internalNotes.bookingId` column —
        // the inner join below already guarantees a match.
        bookingId: bookings.id,
        tripId: bookings.tripId,
        diverName: peopleWithRemoved.fullName,
      })
      .from(internalNotes)
      .innerJoin(bookings, eq(bookings.id, internalNotes.bookingId))
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, internalNotes.personId),
      )
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(bookings.tripId, input.tripId),
          isNull(internalNotes.deletedAt),
        ),
      )
      .limit(1);
    if (!note) return { deleted: false };
    const [actor] = await tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!actor) return { deleted: false };
    const [deleted] = await tx
      .update(internalNotes)
      .set({ deletedAt: nowDate(), deletedByPersonId: input.actorPersonId })
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          isNull(internalNotes.deletedAt),
        ),
      )
      .returning({ id: internalNotes.id });
    if (!deleted) return { deleted: false };
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: note.tripId,
      bookingId: note.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_deleted",
      actor: actor.name,
      diver: note.diverName,
    });
    return { deleted: true, noteId: deleted.id };
  });
}

/** Undo a booking note's delete on this departure; null when absent or the restorer is not live staff here. */
export async function restoreInternalNote(
  db: AppDb,
  input: { shopId: string; tripId: string; noteId: string; actorPersonId: string },
): Promise<{ bookingId: string } | null> {
  if (![input.shopId, input.tripId, input.noteId, input.actorPersonId].every(isUuid)) return null;
  return db.transaction(async (tx) => {
    const [note] = await tx
      .select({
        bookingId: bookings.id,
        tripId: bookings.tripId,
        diverName: peopleWithRemoved.fullName,
      })
      .from(internalNotes)
      .innerJoin(bookings, eq(bookings.id, internalNotes.bookingId))
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, internalNotes.personId),
      )
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.tripId, input.tripId),
          isNotNull(internalNotes.deletedAt),
        ),
      )
      .limit(1);
    if (!note) return null;
    const actor = await liveActorName(tx, input.shopId, input.actorPersonId);
    if (!actor) return null;
    const [restored] = await tx
      .update(internalNotes)
      .set({ deletedAt: null, deletedByPersonId: null })
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          isNotNull(internalNotes.deletedAt),
        ),
      )
      .returning({ id: internalNotes.id });
    if (!restored) return null;
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: note.tripId,
      bookingId: note.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_restored",
      actor: actor,
      diver: note.diverName,
    });
    return { bookingId: note.bookingId };
  });
}

/** Delete a person-scoped note, softly; the caller offers a one-tap Undo by id. */
export async function deleteDiverNote(
  db: AppDb,
  input: { shopId: string; personId: string; noteId: string; actorPersonId: string },
): Promise<boolean> {
  if (![input.shopId, input.personId, input.noteId, input.actorPersonId].every(isUuid)) {
    return false;
  }
  return db.transaction(async (tx) => {
    const [note] = await tx
      .select({ diverName: peopleWithRemoved.fullName })
      .from(internalNotes)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, internalNotes.personId),
      )
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(internalNotes.personId, input.personId),
          isNull(internalNotes.bookingId),
          isNull(internalNotes.deletedAt),
        ),
      )
      .limit(1);
    if (!note) return false;
    const actor = await liveActorName(tx, input.shopId, input.actorPersonId);
    if (!actor) return false;
    const [deleted] = await tx
      .update(internalNotes)
      .set({ deletedAt: nowDate(), deletedByPersonId: input.actorPersonId })
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(internalNotes.personId, input.personId),
          isNull(internalNotes.bookingId),
          isNull(internalNotes.deletedAt),
        ),
      )
      .returning({ id: internalNotes.id });
    if (!deleted) return false;
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      subjectPersonId: input.personId,
      code: "note_deleted",
      actor,
      diver: note.diverName,
    });
    return true;
  });
}

/** Undo a record note's delete; false when absent or the restorer is not live staff here. */
export async function restoreDiverNote(
  db: AppDb,
  input: { shopId: string; personId: string; noteId: string; actorPersonId: string },
): Promise<boolean> {
  if (![input.shopId, input.personId, input.noteId, input.actorPersonId].every(isUuid)) {
    return false;
  }
  return db.transaction(async (tx) => {
    const [note] = await tx
      .select({ diverName: peopleWithRemoved.fullName })
      .from(internalNotes)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, internalNotes.personId),
      )
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(internalNotes.personId, input.personId),
          isNull(internalNotes.bookingId),
          isNotNull(internalNotes.deletedAt),
        ),
      )
      .limit(1);
    if (!note) return false;
    const actor = await liveActorName(tx, input.shopId, input.actorPersonId);
    if (!actor) return false;
    const [restored] = await tx
      .update(internalNotes)
      .set({ deletedAt: null, deletedByPersonId: null })
      .where(
        and(
          eq(internalNotes.id, input.noteId),
          eq(internalNotes.shopId, input.shopId),
          eq(internalNotes.personId, input.personId),
          isNotNull(internalNotes.deletedAt),
        ),
      )
      .returning({ id: internalNotes.id });
    if (!restored) return false;
    await recordNoteLine(tx, {
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      subjectPersonId: input.personId,
      code: "note_restored",
      actor,
      diver: note.diverName,
    });
    return true;
  });
}

/** A live person of this shop's name, for the trail line about their act. */
async function liveActorName(
  tx: DbExecutor,
  shopId: string,
  personId: string,
): Promise<string | null> {
  const [actor] = await tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  return actor?.name ?? null;
}

export async function listBookingNotes(db: AppDb, shopId: string, tripId: string) {
  return db
    .select({ note: internalNotes, authorName: peopleWithRemoved.fullName })
    .from(internalNotes)
    .innerJoin(bookings, eq(bookings.id, internalNotes.bookingId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, internalNotes.createdByPersonId),
    )
    .where(
      and(
        eq(internalNotes.shopId, shopId),
        eq(bookings.tripId, tripId),
        isNull(internalNotes.deletedAt),
      ),
    )
    .orderBy(asc(internalNotes.createdAt), asc(internalNotes.seq));
}

/** Every staff note about one diver, person- and trip-scoped, with booking context as metadata. */
export async function listDiverRecordNotes(db: AppDb, shopId: string, personId: string) {
  return db
    .select({
      note: internalNotes,
      authorName: peopleWithRemoved.fullName,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
    })
    .from(internalNotes)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, internalNotes.createdByPersonId),
    )
    .leftJoin(bookings, eq(bookings.id, internalNotes.bookingId))
    .leftJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(
      and(
        eq(internalNotes.shopId, shopId),
        eq(internalNotes.personId, personId),
        isNull(internalNotes.deletedAt),
      ),
    )
    .orderBy(asc(internalNotes.createdAt), asc(internalNotes.seq));
}

/** Diver notes resolved onto their booking on a trip, never onto a held seat. */
export async function listDiverNotesForTrip(db: AppDb, shopId: string, tripId: string) {
  return db
    .select({ note: internalNotes, authorName: peopleWithRemoved.fullName, bookingId: bookings.id })
    .from(internalNotes)
    .innerJoin(bookings, eq(bookings.personId, internalNotes.personId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, internalNotes.createdByPersonId),
    )
    .where(
      and(
        eq(internalNotes.shopId, shopId),
        isNull(internalNotes.bookingId),
        isNull(internalNotes.deletedAt),
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .orderBy(asc(internalNotes.createdAt), asc(internalNotes.seq));
}
