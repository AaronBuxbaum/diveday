// file-length-ok: over the limit when the rule was set
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { writeTargetPersonId } from "@/db/people/people";
import { inLongList } from "@/db/platform/query-helpers";
import {
  activityEvents,
  bookings,
  includingDeleted,
  includingRemoved,
  internalNotes,
  people,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { startReadMark } from "@/db/trips/trip-read-marks";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import { seatName } from "@/lib/bookings/held-seat";
import { isUuid } from "@/lib/platform/uuid";
import {
  catchUpKind,
  DESK_ONLY_CODES,
  type DeskOnlyCode,
  type SystemReason,
} from "@/lib/records/activity";
import type { RosterChangeCode } from "@/lib/safety/incident-export";
import { nowDate } from "@/lib/time/clock";
import { offsetPage, PAGE_SIZE } from "./paging";

/** A line of the shop's trail, not a desk-only line (the crew's 30-day handoff); every trail, log and export reads through this. */
function onTheTrail() {
  return notInArray(activityEvents.code, [...DESK_ONLY_CODES]);
}

/** The one recorder for a possible desk line; gives the actor a read mark only if they had none (never moved by an act). */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function recordActivityRow(
  db: DbExecutor,
  values: Omit<typeof activityEvents.$inferInsert, "audience">,
): Promise<typeof activityEvents.$inferSelect | null> {
  const occurredAt = values.occurredAt ?? nowDate();
  const [row] = await db
    .insert(activityEvents)
    .values({ ...values, occurredAt })
    .returning();
  if (!row) return null;
  if (row.tripId && row.actorPersonId && catchUpKind(row.code, row.params)) {
    await startReadMark(db, {
      shopId: row.shopId,
      tripId: row.tripId,
      personId: row.actorPersonId,
      seq: row.seq,
      now: occurredAt,
    });
  }
  return row;
}

/** A desk-only line for the catch-up strip, codes only; the diver is `subjectPersonId`, joined at read. */
export async function recordDeskLine(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    code: DeskOnlyCode;
    bookingId?: string | null;
    /** The diver the line is about; null for the two trip-wide codes. */
    subjectPersonId?: string | null;
    /** Who did it, when a person did — null for a diver acting on their own link. */
    actorPersonId?: string | null;
    occurredAt?: Date;
  },
): Promise<void> {
  await recordActivityRow(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    code: input.code,
    bookingId: input.bookingId ?? null,
    subjectPersonId: input.subjectPersonId ?? null,
    actorPersonId: input.actorPersonId ?? null,
    occurredAt: input.occurredAt,
  });
}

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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: scope.tripId,
      bookingId: input.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_added",
      params: { actor: actor.name, diver: scope.diverName },
      occurredAt: nowDate(),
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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      // The seat-shaped handles are both null here, so the subject is the only
      // thing tying this line to the record it was written on.
      subjectPersonId: input.personId,
      code: "note_added",
      params: { actor: actor.name, diver: diver.name },
      occurredAt: nowDate(),
    });
    return note ?? null;
  });
}

/** Record-scoped codes this writer files: only those taking exactly an actor and a diver name. */
export type DiverActivityCode =
  | "identity_confirmed"
  | "identity_split_off"
  | "identity_repointed_off"
  | "identity_repointed_onto"
  | "medical_clearance_opened"
  | "diver_medical_form_opened"
  | "medical_diver_form_accepted"
  | "medical_diver_form_not_used"
  | "medical_answers_read"
  | "medical_alert_read"
  | "medical_alert_saved_offline"
  | "medical_alert_printed"
  | "medical_alert_emergency_read"
  | "date_of_birth_cleared_as_adult"
  | "record_exported"
  | "dispute_sheet_printed"
  | "running_late_from_message"
  | "waiver_seal_acknowledged"
  | "waiver_counter_code_shown"
  | "waiver_counter_guardian_confirmed"
  | "waiver_link_copied"
  | "waiver_answers_after_signing";

/** One subject-only line on the diver-record trail (as `addDiverNote` writes); trip and booking handles null. */
export async function recordDiverActivity(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    actorPersonId: string;
    code: DiverActivityCode;
    /** The departure, in params rather than `trip_id`, so the line stays off the trip's feed and exports. */
    departureId?: string;
    /** The release a diver-sent form sits on, so `recordMedicalEvaluation` can check this staffer opened it. */
    waiverRecordId?: string;
    /** The counter code a guardian check was given for. */
    linkId?: string;
  },
): Promise<boolean> {
  const [diver] = await db
    .select({ name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .limit(1);
  const [actor] = await db
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!diver || !actor) return false;
  await db.insert(activityEvents).values({
    shopId: input.shopId,
    tripId: null,
    bookingId: null,
    actorPersonId: input.actorPersonId,
    subjectPersonId: input.personId,
    code: input.code,
    params: {
      actor: actor.name,
      diver: diver.name,
      ...(input.departureId ? { departure: input.departureId } : {}),
      ...(input.waiverRecordId ? { record: input.waiverRecordId } : {}),
      ...(input.linkId ? { link: input.linkId } : {}),
    },
    occurredAt: nowDate(),
  });
  return true;
}

/** One `medical_answers_read` line per exported diver, awaited before the ZIP is served; live people and staff only. */
export async function recordMedicalAnswersExported(
  db: DbExecutor,
  input: { shopId: string; actorPersonId: string; personIds: readonly string[] },
): Promise<void> {
  if (input.personIds.length === 0) return;
  const [actor] = await db
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!actor) throw new Error("The export's reader is not a staffer of this shop.");
  const divers = await db
    .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, input.shopId),
        inLongList(peopleWithRemoved.id, input.personIds),
      ),
    );
  // Chunked: one statement binds eight values per row, and a shop with
  // thousands of answered divers must not fail the export for ever at 65,535.
  const occurredAt = nowDate();
  for (let from = 0; from < divers.length; from += 2000) {
    await db.insert(activityEvents).values(
      divers.slice(from, from + 2000).map((diver) => ({
        shopId: input.shopId,
        tripId: null,
        bookingId: null,
        actorPersonId: input.actorPersonId,
        subjectPersonId: diver.id,
        code: "medical_answers_read" as const,
        params: { actor: actor.name, diver: diver.name },
        occurredAt,
      })),
    );
  }
}

/**
 * A scheduled backup carried medical answers: one system line on the shop's trail per run, and one on each diver's
 * trail the first time (`scheduled_backup`). The platform backup writes neither: it is DiveDay's own DR copy.
 */
export async function recordScheduledBackupMedicalAnswers(
  db: DbExecutor,
  input: { shopId: string; personIds: readonly string[]; deliveryId: string },
): Promise<void> {
  const unique = [...new Set(input.personIds)];
  if (unique.length === 0) return;
  const occurredAt = nowDate();
  await db.insert(activityEvents).values({
    shopId: input.shopId,
    actorPersonId: null,
    systemReason: "scheduled_backup",
    code: "scheduled_backup_medical_answers",
    params: { count: String(unique.length), delivery: input.deliveryId },
    occurredAt,
  });
  const told = await db
    .select({ id: activityEvents.subjectPersonId })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.shopId, input.shopId),
        eq(activityEvents.code, "scheduled_backup_holds_medical_answers"),
        inLongList(activityEvents.subjectPersonId, unique),
      ),
    );
  const already = new Set(told.map((row) => row.id));
  const divers = await db
    .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.shopId, input.shopId), inLongList(peopleWithRemoved.id, unique)),
    );
  const first = divers.filter((diver) => !already.has(diver.id));
  // Chunked as `recordMedicalAnswersExported` is, for the same bind limit.
  for (let from = 0; from < first.length; from += 2000) {
    await db.insert(activityEvents).values(
      first.slice(from, from + 2000).map((diver) => ({
        shopId: input.shopId,
        actorPersonId: null,
        systemReason: "scheduled_backup" as const,
        subjectPersonId: diver.id,
        code: "scheduled_backup_holds_medical_answers" as const,
        params: { diver: diver.name },
        occurredAt,
      })),
    );
  }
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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: note.tripId,
      bookingId: note.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_deleted",
      params: { actor: actor.name, diver: note.diverName },
      occurredAt: nowDate(),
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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: note.tripId,
      bookingId: note.bookingId,
      actorPersonId: input.actorPersonId,
      code: "note_restored",
      params: { actor: actor, diver: note.diverName },
      occurredAt: nowDate(),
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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      subjectPersonId: input.personId,
      code: "note_deleted",
      params: { actor, diver: note.diverName },
      occurredAt: nowDate(),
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
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      tripId: null,
      bookingId: null,
      actorPersonId: input.actorPersonId,
      subjectPersonId: input.personId,
      code: "note_restored",
      params: { actor, diver: note.diverName },
      occurredAt: nowDate(),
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

/** A trip's trail, newest first, by time then `seq` (`occurred_at` ties; `id` is random). */
export async function listTripActivity(db: AppDb, shopId: string, tripId: string) {
  return db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.shopId, shopId), eq(activityEvents.tripId, tripId), onTheTrail()))
    .orderBy(desc(activityEvents.occurredAt), desc(activityEvents.seq))
    .limit(50);
}

/** How many lines of a diver's trail the record shows at a time. */
export const DIVER_ACTIVITY_PAGE_SIZE = PAGE_SIZE.section;

/**
 * Everything about one person, paged: their seats' events, their acts, and lines about them. Exactly the predicate
 * `anonymizeDiver` redacts under (`src/features/records/anonymize/`): a clause is added to both or neither. Desk-only
 * lines are excluded ({@link onTheTrail}). Scoped by `shopId` on events and the booking subquery; `seq` breaks ties.
 */
export async function pagedDiverActivity(
  db: AppDb,
  shopId: string,
  personId: string,
  options: { page?: number; pageSize?: number } = {},
) {
  // A malformed uuid makes Postgres raise, not select nothing: guard it.
  const usable = isUuid(shopId) && isUuid(personId);
  const theirs = and(
    eq(activityEvents.shopId, shopId),
    onTheTrail(),
    or(
      inArray(
        activityEvents.bookingId,
        db
          .select({ id: bookings.id })
          .from(bookings)
          .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, personId))),
      ),
      eq(activityEvents.actorPersonId, personId),
      eq(activityEvents.subjectPersonId, personId),
    ),
  );
  return offsetPage({
    page: options.page,
    pageSize: options.pageSize ?? DIVER_ACTIVITY_PAGE_SIZE,
    countRows: async () => {
      if (!usable) return 0;
      const [row] = await db
        .select({ count: count() })
        // biome-ignore lint/plugin/eventScope: `theirs` opens with activityEvents.shopId
        .from(activityEvents)
        .where(theirs);
      return row?.count ?? 0;
    },
    fetchRows: async (offset, limit) =>
      usable
        ? await db
            .select()
            // biome-ignore lint/plugin/eventScope: `theirs` opens with activityEvents.shopId
            .from(activityEvents)
            .where(theirs)
            .orderBy(desc(activityEvents.occurredAt), desc(activityEvents.seq))
            .limit(limit)
            .offset(offset)
        : [],
  });
}

/** A roster-changing line (`ROSTER_CHANGE_CODES`), written with whose seat or crew place by record, for erasure. */
export type RosterTripActivityEntry =
  | {
      code: Exclude<
        RosterChangeCode,
        | CrewChangeCode
        | "seat_self_cancelled"
        | "seat_self_refunded"
        | "booking_turned_away"
        | "seat_moved_away"
      >;
      diver: string;
    }
  | { code: "seat_moved_away"; diver: string; turnedAway?: "yes" }
  | { code: "booking_turned_away"; diver: string; reason: TurnAwayReason }
  | { code: CrewChangeCode; crew: string }
  | { code: "seat_self_cancelled" | "seat_self_refunded" };

type CrewChangeCode = "crew_assigned" | "crew_removed";

/** A seat change named by `recordSeatChange`, which reads the name itself. */
export type SeatChangeCode = Exclude<
  Extract<RosterTripActivityEntry, { diver: string }>["code"],
  "booking_turned_away"
>;

type OtherTripActivityEntry =
  | {
      code: "identity_confirmed" | "identity_split" | "identity_repointed" | "departure_offered";
      diver: string;
    }
  | {
      code: "participant_type_changed";
      diver: string;
      from: "diver" | "snorkeler" | "rider";
      type: "diver" | "snorkeler" | "rider";
      /** Whether the change cleared, or was written past, a certification check. */
      certCheck: "none" | "cleared" | "overridden";
      /** The certification blocker codes the seat stopped facing, comma-joined; empty for none. */
      cleared: string;
      atSea: "yes" | "no";
    }
  | {
      code:
        | "blowout_called"
        | "series_cancelled"
        | "booking_link_requested"
        | "seat_claimed"
        // A held seat's own cancel names nobody but "the diver on
        // this seat", and its actor is a guess: not a roster line the log prints.
        | "seat_holder_cancelled"
        | "seat_holder_refunded"
        | "incident_report_filed"
        | "incident_report_addendum_added"
        | "incident_draft_discarded"
        | "incident_legal_hold_set"
        | "incident_legal_hold_released"
        | "missing_diver_alert_raised"
        | "missing_diver_found"
        | "departure_note_sent";
    }
  | { code: "dive_not_made" | "dive_not_made_undone"; dive: string }
  | { code: "session_level_followed_course"; from: string; to: string };

type TripActivityInput = {
  shopId: string;
  tripId: string;
  actorPersonId: string;
  /** The seat a line is about, so erasure by booking reaches it, split-off held seats included. */
  bookingId?: string;
} & (
  | {
      entry: RosterTripActivityEntry;
      /** Whose seat or crew place it was: required, so no roster line is a bare name. */
      subjectPersonId: string;
    }
  | {
      entry: OtherTripActivityEntry;
      /** The diver a line is about when no booking carries them (`activity_events.subject_person_id`). */
      subjectPersonId?: string;
    }
);

export async function recordTripActivity(db: DbExecutor, input: TripActivityInput) {
  const entry = input.entry;
  const [scope] = await db
    .select({ actorName: peopleWithRemoved.fullName })
    .from(trips)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, input.actorPersonId))
    .where(
      and(
        eq(trips.id, input.tripId),
        eq(trips.shopId, input.shopId),
        eq(peopleWithRemoved.shopId, input.shopId),
      ),
    )
    .limit(1);
  if (!scope) return null;
  const { code: _code, ...names } = entry;
  return recordActivityRow(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    actorPersonId: input.actorPersonId,
    bookingId: input.bookingId ?? null,
    subjectPersonId: input.subjectPersonId ?? null,
    code: entry.code,
    params: { actor: scope.actorName, ...names },
    occurredAt: nowDate(),
  });
}

/** A seat change on the trail, named from the seat (a held seat by its booked name), in the caller's transaction. */
export async function recordSeatChange(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    actorPersonId: string;
    bookingId: string;
    code: SeatChangeCode;
    /** A seat moved away after the desk turned it away here (`seat_moved_away` only). */
    turnedAway?: boolean;
  },
) {
  const [seat] = await db
    .select({
      personId: bookings.personId,
      fullName: peopleWithRemoved.fullName,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!seat) return null;
  const { code, turnedAway } = input;
  const diver = seatName(seat.fullName, seat);
  const movedOut = code === "seat_moved_away" && turnedAway;
  return recordTripActivity(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    actorPersonId: input.actorPersonId,
    bookingId: input.bookingId,
    subjectPersonId: seat.personId,
    entry: movedOut ? { code, diver, turnedAway: "yes" } : { code, diver },
  });
}

export async function staffRemovedSeat(
  db: DbExecutor,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [removed] = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .innerJoin(
      bookings,
      and(eq(bookings.id, activityEvents.bookingId), eq(bookings.shopId, activityEvents.shopId)),
    )
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        eq(activityEvents.bookingId, bookingId),
        eq(activityEvents.code, "booking_removed"),
        or(
          isNull(bookings.seatReopenedAt),
          gte(activityEvents.occurredAt, bookings.seatReopenedAt),
        ),
      ),
    )
    .limit(1);
  return removed !== undefined;
}

/** A system-written line: no actor, `system_reason` instead; null for another shop's departure. */
export async function recordSystemTripActivity(
  db: DbExecutor,
  input: { shopId: string; tripId: string; reason: SystemReason },
) {
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.id, input.tripId), eq(tripsWithDeleted.shopId, input.shopId)))
    .limit(1);
  if (!trip) return null;
  const [event] = await db
    .insert(activityEvents)
    .values({
      shopId: input.shopId,
      tripId: input.tripId,
      actorPersonId: null,
      systemReason: input.reason,
      code: "departure_called_off_automatically",
      params: { reason: input.reason },
      occurredAt: nowDate(),
    })
    .returning();
  return event ?? null;
}

/** A diver gave up their seat from their prep link, and whether the refund went; on that seat's departure, shop-scoped. */
export async function recordDiverSelfCancel(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    refunded: boolean;
    /** A party seat cancelled with its lead's booking. */
    party?: { leadBookingId: string; seatName: string };
  },
) {
  const [booking] = await db
    .select({
      tripId: bookings.tripId,
      personId: bookings.personId,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!booking) return null;
  if (input.party) {
    const [lead] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.id, input.party.leadBookingId), eq(bookings.shopId, input.shopId)))
      .limit(1);
    if (!lead) return null;
    return recordTripActivity(db, {
      shopId: input.shopId,
      tripId: booking.tripId,
      actorPersonId: lead.personId,
      subjectPersonId: booking.personId,
      entry: {
        code: input.refunded ? "party_seat_self_refunded" : "party_seat_self_cancelled",
        diver: input.party.seatName,
      },
    });
  }
  // A held seat's line says "the diver on this seat", never the matched name.
  if (booking.identityUnconfirmedAt !== null) {
    return recordTripActivity(db, {
      shopId: input.shopId,
      tripId: booking.tripId,
      actorPersonId: booking.personId,
      entry: { code: input.refunded ? "seat_holder_refunded" : "seat_holder_cancelled" },
    });
  }
  return recordTripActivity(db, {
    shopId: input.shopId,
    tripId: booking.tripId,
    actorPersonId: booking.personId,
    subjectPersonId: booking.personId,
    entry: { code: input.refunded ? "seat_self_refunded" : "seat_self_cancelled" },
  });
}
