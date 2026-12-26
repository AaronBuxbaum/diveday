import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { markBookingId, markCrewPersonId } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDeskLine } from "@/db/platform/operations";
import { inLongList } from "@/db/platform/query-helpers";
import { asBoolean } from "@/db/platform/sql-values";
import {
  bookings,
  crewMarks,
  diveSites,
  executedDives,
  includingRemoved,
  people,
  peopleWithRemoved,
  seatMarks,
  tripDives,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { deskCountsDiveDay, seatCanBeDiveDay } from "@/db/trips/dive-days";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import { standingResultMeansSailed } from "@/lib/boarding/roll-call";
import { FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS } from "@/lib/safety/fly-safe";
import { isMarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { PLAN_CHANGE_NOTE_MAX, type PlanChangeReason } from "@/lib/trips/plan-change";

const observedWord = (value: unknown) =>
  typeof value === "string" && value.length <= 120 ? value : undefined;

export type ExecutedDiveInput = {
  shopId: string;
  tripId: string;
  diveNumber: number;
  actualSiteId?: string | null;
  enteredAt?: Date | null;
  exitedAt?: Date | null;
  maxDepthMeters?: number | null;
  observedConditions?: Record<string, unknown> | null;
  notRecorded?: string[];
  /** One species seen, a `MARINE_LIFE_CATALOG` slug; null clears it (the upsert replaces the row). Unknown slugs are dropped. */
  observedSpeciesSlug?: string | null;
  observedSpeciesEntries?: { slug: string | null; name: string | null }[];
  /** Keep the stored species: the form drew no picker (ADR 20261005-optional-shop-features). A new row starts with none. */
  keepObservedSpecies?: boolean;
  /** Why the actual site is not the planned one; null clears it. */
  planChangeReason?: PlanChangeReason | null;
  /** A short staff-only note beside the reason; a note without a reason is refused (D27). */
  planChangeNote?: string | null;
  recordedByPersonId: string;
};

export async function listExecutedDives(db: DbExecutor, shopId: string, tripId: string) {
  return db
    .select({
      executed: executedDives,
      actualSite: diveSites,
      recorder: { id: peopleWithRemoved.id, name: peopleWithRemoved.fullName },
    })
    .from(executedDives)
    .innerJoin(trips, eq(trips.id, executedDives.tripId))
    .leftJoin(diveSites, eq(diveSites.id, executedDives.actualSiteId))
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, executedDives.recordedByPersonId),
    )
    .where(
      and(
        eq(executedDives.shopId, shopId),
        eq(executedDives.tripId, tripId),
        eq(trips.shopId, shopId),
        isNull(executedDives.deletedAt),
      ),
    )
    .orderBy(asc(executedDives.diveNumber));
}

/**
 * Which people had a dive day at this shop in the local days before a departure: DAN's multi-day preflight clause
 * (`src/lib/safety/fly-safe.ts`). Calendar days in the shop's zone, never hours. A booking on a departure that ran is
 * the evidence, not a log row, and a standing roll-call result that they sailed outranks a later desk cancellation
 * (`standingResultMeansSailed`): erring that way costs hours ashore, the other hands a two-day diver single-day
 * advice. Fixed queries per departure. Shared rule: `src/db/trips/dive-days.ts`.
 */
export async function peopleWhoDivedBefore(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
  departureStartsAt: Date,
  timeZone: string,
): Promise<Set<string>> {
  return (await diveDaysBefore(db, shopId, personIds, departureStartsAt, timeZone)).dived;
}

/** Plus who sailed on a departure marked past no-decompression limits (H-20260916-may-diveday-assert-about), seat by seat. */
export async function diveDaysBefore(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
  departureStartsAt: Date,
  timeZone: string,
): Promise<{ dived: Set<string>; decompression: Set<string> }> {
  const seats = personIds.map((personId) => ({ personId, startsAt: departureStartsAt }));
  const days = await diveDaysBeforeEach(db, shopId, seats, timeZone);
  const peopleWith = (day: "dived" | "decompression") =>
    new Set(personIds.filter((_, index) => days[index]?.[day]));
  return { dived: peopleWith("dived"), decompression: peopleWith("decompression") };
}

export async function diveDaysBeforeEach(
  db: DbExecutor,
  shopId: string,
  seats: readonly { personId: string; startsAt: Date }[],
  timeZone: string,
): Promise<{ dived: boolean; decompression: boolean }[]> {
  // No people: skip the round trip.
  if (seats.length === 0) return [];

  // A superset in SQL with two days of slack (offsets reach ±14h); the calendar comparison in `calendar-date.ts` decides.
  const slack = (FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS + 2) * 24 * HOUR_MS;
  const starts = seats.map((seat) => seat.startsAt.getTime());
  const rows = await db
    .select({
      personId: bookings.personId,
      bookingId: bookings.id,
      tripId: tripsWithDeleted.id,
      startsAt: tripsWithDeleted.startsAt,
      exceedsNoDecoLimits: tripsWithDeleted.exceedsNoDecoLimits,
      // The desk's words on this seat (`deskCountsDiveDay`), which only this
      // reader lets the roll call outrank; see `sailedByRollCall`.
      deskCounts: sql`${deskCountsDiveDay(tripsWithDeleted)}`.mapWith(asBoolean),
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        // Both tables scoped, not only the one this read starts from: a
        // diver-facing answer must not be reachable from another shop's row
        // by any path.
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        inLongList(bookings.personId, [...new Set(seats.map((seat) => seat.personId))]),
        // `no_show` and deleted departures are never dive days; `cancelled` is asked of the roll call below.
        seatCanBeDiveDay(tripsWithDeleted),
        gte(tripsWithDeleted.startsAt, new Date(Math.min(...starts) - slack)),
        lt(tripsWithDeleted.startsAt, new Date(Math.max(...starts))),
      ),
    );
  const rowsByPerson = Map.groupBy(rows, (row) => row.personId);

  // Seats whose day only the desk's status words strike, kept to ask the roll
  // call about, keyed by booking.
  const contested = new Map<string, ContestedSeat>();
  const days = seats.map(({ personId, startsAt }) => {
    const firstDay = shiftCalendarDate(
      calendarDateInTimezone(startsAt, timeZone),
      -FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS,
    );
    // Strictly earlier departures: this one's dives are the caller's, but a morning boat counts for the afternoon.
    const before = (rowsByPerson.get(personId) ?? []).filter(
      (row) =>
        row.startsAt.getTime() < startsAt.getTime() &&
        calendarDateInTimezone(row.startsAt, timeZone) >= firstDay,
    );
    const counted = before.filter((row) => row.deskCounts);
    const dived = counted.length > 0;
    const decompression = counted.some((row) => row.exceedsNoDecoLimits);
    // A contested seat is only worth asking about when its answer could add
    // something: a dive day the person lacks, or a flagged day they lack.
    const asked = before.filter(
      (row) => !row.deskCounts && (!dived || (row.exceedsNoDecoLimits && !decompression)),
    );
    for (const row of asked) contested.set(row.bookingId, row);
    return { dived, decompression, asked };
  });
  const sailed =
    contested.size > 0 ? await sailedByRollCall(db, shopId, contested) : new Set<string>();
  return days.map(({ dived, decompression, asked }) => {
    const sailedOn = asked.filter((row) => sailed.has(row.bookingId));
    return {
      dived: dived || sailedOn.length > 0,
      decompression: decompression || sailedOn.some((row) => row.exceedsNoDecoLimits),
    };
  });
}

type ContestedSeat = { personId: string; tripId: string };

/**
 * Who a standing roll-call result puts at sea on a contested seat's departure, from both trails as
 * `onTheWaterByRollCall` reads them; one query per trail, newest event per checkpoint, `cleared` drops out.
 * The crew trail is not narrowed to the current crew list. Answers with booking ids.
 */
async function sailedByRollCall(
  db: DbExecutor,
  shopId: string,
  contested: ReadonlyMap<string, ContestedSeat>,
): Promise<Set<string>> {
  const seats = [...contested.values()];
  const sailed = new Set<string>();

  const diverRows = await db
    .select({
      bookingId: markBookingId(seatMarks),
      checkpoint: seatMarks.checkpoint,
      status: seatMarks.status,
    })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        inLongList(seatMarks.tripId, [...new Set(seats.map((seat) => seat.tripId))]),
        inLongList(seatMarks.bookingId, [...contested.keys()]),
      ),
    )
    .orderBy(...newestMarkFirst(seatMarks));
  for (const bookingId of standingSailedSubjects(diverRows, (row) => row.bookingId)) {
    if (contested.has(bookingId)) sailed.add(bookingId);
  }

  const unanswered = [...contested].filter(([bookingId]) => !sailed.has(bookingId));
  if (unanswered.length === 0) return sailed;
  const crewRows = await db
    .select({
      tripId: crewMarks.tripId,
      personId: markCrewPersonId(crewMarks),
      checkpoint: crewMarks.checkpoint,
      status: crewMarks.status,
    })
    .from(crewMarks)
    .where(
      and(
        eq(crewMarks.shopId, shopId),
        inArray(crewMarks.tripId, [...new Set(unanswered.map(([, seat]) => seat.tripId))]),
        inArray(crewMarks.crewPersonId, [...new Set(unanswered.map(([, seat]) => seat.personId))]),
      ),
    )
    .orderBy(...newestMarkFirst(crewMarks));
  // A crew result answers only for the departure the contested seat is on,
  // never for another boat that person crewed in the window.
  const crewSailed = standingSailedSubjects(crewRows, (row) => `${row.tripId}|${row.personId}`);
  for (const [bookingId, seat] of unanswered) {
    if (crewSailed.has(`${seat.tripId}|${seat.personId}`)) sailed.add(bookingId);
  }
  return sailed;
}

/** Subjects whose standing result (first row per subject and checkpoint) means they sailed; `cleared` drops it. */
function standingSailedSubjects<Row extends { checkpoint: string; status: RollCallEventStatus }>(
  rows: readonly Row[],
  subjectOf: (row: Row) => string,
): Set<string> {
  const seen = new Set<string>();
  const sailed = new Set<string>();
  for (const row of rows) {
    const subject = subjectOf(row);
    const key = `${subject}|${row.checkpoint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (standingResultMeansSailed(row.checkpoint, row.status)) sailed.add(subject);
  }
  return sailed;
}

/** Why a dive log entry was refused, worded for the crew: a silent failure is a hole in the incident export. */
export type ExecutedDiveRefusal =
  | "unknown_trip"
  | "dive_number_out_of_range"
  | "unknown_recorder"
  | "unknown_site"
  | "times_transposed"
  | "depth_out_of_range"
  | "plan_change_note_without_reason"
  | "plan_change_note_too_long";

export type UpsertExecutedDiveResult =
  | { ok: true; dive: typeof executedDives.$inferSelect }
  | { ok: false; reason: ExecutedDiveRefusal };

export async function upsertExecutedDive(
  db: AppDb,
  input: ExecutedDiveInput,
): Promise<UpsertExecutedDiveResult> {
  return db.transaction(async (tx): Promise<UpsertExecutedDiveResult> => {
    const [trip] = await tx
      .select({ plannedDives: tripsWithDeleted.plannedDives })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!trip) return { ok: false, reason: "unknown_trip" };
    if (input.diveNumber < 1 || input.diveNumber > trip.plannedDives) {
      return { ok: false, reason: "dive_number_out_of_range" };
    }
    const [recorder] = await tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, input.recordedByPersonId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!recorder) return { ok: false, reason: "unknown_recorder" };
    let actualSiteId = input.actualSiteId;
    if (actualSiteId === undefined) {
      const [planned] = await tx
        .select({ diveSiteId: tripDives.diveSiteId })
        .from(tripDives)
        .where(and(eq(tripDives.tripId, input.tripId), eq(tripDives.diveNumber, input.diveNumber)))
        .limit(1);
      actualSiteId = planned?.diveSiteId ?? null;
    }
    if (actualSiteId) {
      const [site] = await tx
        .select({ id: diveSites.id })
        .from(diveSites)
        .where(
          and(
            eq(diveSites.id, actualSiteId),
            eq(diveSites.shopId, input.shopId),
            isNull(diveSites.deletedAt),
          ),
        )
        .limit(1);
      if (!site) return { ok: false, reason: "unknown_site" };
    }
    if (input.enteredAt && input.exitedAt && input.exitedAt <= input.enteredAt) {
      return { ok: false, reason: "times_transposed" };
    }
    if (
      input.maxDepthMeters != null &&
      (!Number.isFinite(input.maxDepthMeters) || input.maxDepthMeters < 0)
    ) {
      return { ok: false, reason: "depth_out_of_range" };
    }
    // The note is refused, not dropped: a note with no reason is the staff chat D27 rules out; the check agrees.
    const planChangeNote = input.planChangeNote?.trim() || null;
    const planChangeReasonCode = input.planChangeReason ?? null;
    if (planChangeNote && !planChangeReasonCode) {
      return { ok: false, reason: "plan_change_note_without_reason" };
    }
    if (planChangeNote && planChangeNote.length > PLAN_CHANGE_NOTE_MAX) {
      return { ok: false, reason: "plan_change_note_too_long" };
    }
    // The catalog, not the site's field guide: a sighting worth recording is often not on the briefing's eight (D30 is
    // about derivation). An unusable slug degrades to null, never costing the times and depth the incident export seals.
    const observedSpeciesSlug =
      input.observedSpeciesSlug && isMarineLifeSlug(input.observedSpeciesSlug)
        ? input.observedSpeciesSlug
        : null;

    const values = {
      shopId: input.shopId,
      tripId: input.tripId,
      diveNumber: input.diveNumber,
      actualSiteId,
      enteredAt: input.enteredAt ?? null,
      exitedAt: input.exitedAt ?? null,
      maxDepthMeters: input.maxDepthMeters ?? null,
      observedConditions: input.observedConditions && {
        visibility: observedWord(input.observedConditions.visibility),
        current: observedWord(input.observedConditions.current),
      },
      notRecorded: [...new Set(input.notRecorded ?? [])].filter((value) => value === "depth"),
      observedSpeciesSlug: input.keepObservedSpecies ? null : (observedSpeciesSlug ?? null),
      observedSpeciesEntries: (input.observedSpeciesEntries ?? [])
        .slice(0, 30)
        .flatMap<{ slug: string | null; name: string | null }>((entry) => {
          if (entry.slug && isMarineLifeSlug(entry.slug)) return [{ slug: entry.slug, name: null }];
          const name = entry.name?.trim();
          return name && name.length <= 80 ? [{ slug: null, name }] : [];
        }),
      planChangeReason: planChangeReasonCode,
      // A note cannot outlive the reason it explains: clearing the reason
      // clears it, which is the same rule the table's own check states.
      planChangeNote: planChangeReasonCode ? planChangeNote : null,
      recordedByPersonId: recorder.id,
      updatedAt: nowDate(),
    };
    // One `on conflict` statement on `executed_dives_trip_number_live_unique`, so two divemasters writing one dive
    // number land on one row instead of a 500, with no savepoint.
    const [row] = await tx
      .insert(executedDives)
      .values(values)
      .onConflictDoUpdate({
        target: [executedDives.tripId, executedDives.diveNumber],
        targetWhere: isNull(executedDives.deletedAt),
        set: input.keepObservedSpecies ? withoutObservedSpecies(values) : values,
      })
      .returning();
    // The upsert targets a partial unique index and always writes a row; a
    // missing one is not a refusal anyone can act on, so it stays the
    // unknown-trip answer rather than inventing a sixth reason.
    if (!row) return { ok: false, reason: "unknown_trip" };
    // "The dive plan changed." on the catch-up strip, in this transaction, on any save carrying a reason.
    if (planChangeReasonCode) {
      await recordDeskLine(tx, {
        shopId: input.shopId,
        tripId: input.tripId,
        code: "desk_plan_changed",
        actorPersonId: recorder.id,
      });
    }
    return { ok: true, dive: row };
  });
}

/** An upsert's values minus the species, for a save that must leave it alone. */
function withoutObservedSpecies<
  T extends { observedSpeciesSlug: unknown; observedSpeciesEntries: unknown },
>(values: T): Omit<T, "observedSpeciesSlug" | "observedSpeciesEntries"> {
  const { observedSpeciesSlug: _kept, observedSpeciesEntries: _entries, ...rest } = values;
  return rest;
}
