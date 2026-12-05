import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import {
  crewMarks,
  markBookingId,
  markCrewPersonId,
  seatMarks,
} from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDeskLine } from "@/db/platform/operations";
import {
  bookings,
  diveSites,
  executedDives,
  people,
  rollCallEvents,
  tripDives,
  trips,
} from "@/db/schema";
import { isMarineLifeSlug } from "@/db/sites/marine-life-catalog";
import { deskCountsDiveDay, seatCanBeDiveDay } from "@/db/trips/dive-days";
import { liveTrip } from "@/db/trips/trips-live";
import { standingResultMeansSailed } from "@/lib/boarding/roll-call";
import { FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS } from "@/lib/safety/fly-safe";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { PLAN_CHANGE_NOTE_MAX, type PlanChangeReason } from "@/lib/trips/plan-change";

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
  /**
   * One species the crew saw, as a `MARINE_LIFE_CATALOG` slug (issue #1190).
   *
   * Absent or null clears it — like every other field here, this upsert
   * replaces the row rather than patching it, so the form always sends the
   * whole record and "unset" is a real answer a crew can give. A slug the
   * catalog does not carry is dropped rather than refused; see the note beside
   * the check for why an ornament may not cost the dive record.
   */
  observedSpeciesSlug?: string | null;
  observedSpeciesEntries?: { slug: string | null; name: string | null }[];
  /**
   * Leave the stored species exactly as it is, whatever `observedSpeciesSlug`
   * says: the form drew no species picker (sightings were off when it loaded,
   * so it posted no `speciesShown` marker), and a save of the dive must not
   * erase what was logged before (ADR 20261005-optional-shop-features). A new
   * row starts with none.
   */
  keepObservedSpecies?: boolean;
  /**
   * Why the actual site is not the planned one (issue #1184). Absent or null
   * clears it, like every other field on this replacing upsert.
   */
  planChangeReason?: PlanChangeReason | null;
  /**
   * A short staff-only note beside that reason. Blank trims to null; a note
   * with no reason is refused rather than stored, which is what keeps this
   * from becoming the second staff chat D27's boundary rules out.
   */
  planChangeNote?: string | null;
  recordedByPersonId: string;
};

export async function listExecutedDives(db: DbExecutor, shopId: string, tripId: string) {
  return db
    .select({
      executed: executedDives,
      actualSite: diveSites,
      recorder: { id: people.id, name: people.fullName },
    })
    .from(executedDives)
    .innerJoin(trips, eq(trips.id, executedDives.tripId))
    .leftJoin(diveSites, eq(diveSites.id, executedDives.actualSiteId))
    .leftJoin(people, eq(people.id, executedDives.recordedByPersonId))
    .where(
      and(
        eq(executedDives.shopId, shopId),
        eq(executedDives.tripId, tripId),
        eq(trips.shopId, shopId),
        liveTrip(),
        isNull(executedDives.deletedAt),
      ),
    )
    .orderBy(asc(executedDives.diveNumber));
}

/**
 * Which of these people already had a **dive day** at this shop in the local
 * days before a departure — the "multiple days of diving" half of DAN's
 * 18-hour preflight clause (issue #1439; the reading of it is in
 * `src/lib/safety/fly-safe.ts`).
 *
 * A `Set` rather than a boolean because the recap run answers a whole boat at
 * once, and this must stay a **fixed number of queries per departure**, never
 * one per booking: one read in the ordinary case, and at most two more (one
 * per roll-call trail) when a status word written at a desk contests a day.
 *
 * **Local calendar days, not a span of hours.** DAN's clause is about days,
 * and counting hours got all three of these wrong: two 8 AM departures on
 * consecutive days are exactly 24 hours apart, so a schedule that slips
 * fifteen minutes for the tide decides the answer; the same two are 25
 * absolute hours apart across a fall-back boundary, so every two-day diver at
 * a US shop would quietly drop to the shorter advice on one Sunday in
 * November; and a Monday-morning to Tuesday-afternoon pair is 30 hours and
 * unambiguously multiple days of diving. Asked as calendar days in the shop's
 * own zone, all three answer correctly and the question is DAN's own.
 *
 * **A booking on a departure that ran is the evidence, not a dive log row.**
 * Crews do not reliably log: `flySafeFrom` exists in its current shape
 * precisely because it has to answer from `planned_dives` when nothing was
 * recorded. Requiring a row here would have made today's boat speak from the
 * plan and yesterday's fall silent — which at a busy dock is the *normal*
 * case, and it fails toward the shorter advice. So the rule is the one
 * `src/features/after-the-dive/recap/store.ts` already uses for the prior-visit count: a live booking,
 * on a live departure the shop still says ran.
 *
 * **The boat's roll call outranks a status word written later at a desk**
 * (issue #1836). `bookings.status = "cancelled"` and `trips.status =
 * "cancelled"` can both be written after the boat came back, by doors that
 * check neither the clock nor the roll call: a refund, a chargeback, a
 * re-papered charter, or "Remove from trip" used to tidy yesterday's boat once
 * the no-show tap has expired. Neither says anything about the water. A
 * standing roll-call result meaning the person sailed
 * (`standingResultMeansSailed`, src/lib/boarding/roll-call.ts) is a crew member's
 * statement at the rail, and both roll-call writers refuse a cancelled seat or
 * a cancelled departure, so such a result is always older than the
 * cancellation and was true when it was made. Being wrong this way costs a
 * diver six extra hours ashore; being wrong the other way hands a two-day
 * diver the single-day figure, which is the failure this reader exists to
 * prevent.
 *
 * The dive-day rule itself is shared (`src/db/trips/dive-days.ts`, issue #1694):
 * this reader calls its two halves apart so the roll call can outrank the
 * desk's, and that escape is the only way it may disagree with the others.
 * It deliberately makes the opposite trade from the counter's identity prompt
 * in `src/features/people/divers/store.ts`, which would rather ask a human than assume. That
 * reader decides whether to *interrupt* someone; this one decides how long a
 * diver waits before flying.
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

/**
 * {@link peopleWhoDivedBefore}, plus who among them sailed on a departure in
 * the window that the shop marked past no-decompression limits
 * (`trips.exceeds_no_deco_limits`, H-20260916-may-diveday-assert-about). DAN gives no preflight figure for
 * such a dive, so a morning decompression boat silences the afternoon boat's
 * figure too (`flySafeFrom`'s `decompressionRecently`; dive-domain review of
 * issue #1555). Same evidence rule, seat by seat: a flagged seat counts when
 * the desk or the roll call says that seat sailed.
 */
export async function diveDaysBefore(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
  departureStartsAt: Date,
  timeZone: string,
): Promise<{ dived: Set<string>; decompression: Set<string> }> {
  // Nobody to ask about: skip the round trip. Drizzle answers an empty
  // `inArray` with no rows rather than an error, so this is speed, not
  // correctness — the recap run reaches this for every departure whose roster
  // is entirely cancelled.
  if (personIds.length === 0) return { dived: new Set(), decompression: new Set() };

  const firstDay = shiftCalendarDate(
    calendarDateInTimezone(departureStartsAt, timeZone),
    -FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS,
  );
  // The SQL bound is a deliberate *superset*, and the calendar comparison
  // below is the answer. Two days of slack rather than one because a zone's
  // offset reaches ±14 hours and a local day can straddle two UTC ones, so one
  // day of margin is on the edge in the extreme zones rather than clear of it.
  // Doing it this way keeps the zone arithmetic in `calendar-date.ts`, where
  // it is tested, rather than reconstructing a local midnight inside a query.
  const slack = (FLY_SAFE_MULTI_DAY_LOOKBACK_DAYS + 2) * 24 * HOUR_MS;
  const rows = await db
    .select({
      personId: bookings.personId,
      bookingId: bookings.id,
      tripId: trips.id,
      startsAt: trips.startsAt,
      exceedsNoDecoLimits: trips.exceedsNoDecoLimits,
      // The desk's words on this seat (`deskCountsDiveDay`), which only this
      // reader lets the roll call outrank; see `sailedByRollCall`.
      deskCounts: sql<boolean>`${deskCountsDiveDay()}`,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        // Both tables scoped, not only the one this read starts from: a
        // diver-facing answer must not be reachable from another shop's row
        // by any path.
        eq(bookings.shopId, shopId),
        eq(trips.shopId, shopId),
        inArray(bookings.personId, [...personIds]),
        // The half of the one dive-day rule nothing outranks
        // (`src/db/trips/dive-days.ts`, issue #1694): a `no_show` is never a dive
        // day, the roll call included, and a deleted departure is not a day.
        // `cancelled` is the opposite case and is *not* filtered here. A
        // cancellation is a re-papering of the sale — it can land days later,
        // on a seat somebody really did board — and says nothing about the
        // dock, so the roll call is asked about it below.
        seatCanBeDiveDay(),
        gte(trips.startsAt, new Date(departureStartsAt.getTime() - slack)),
        lt(trips.startsAt, new Date(departureStartsAt.getTime() + slack)),
      ),
    );

  const dived = new Set<string>();
  const decompression = new Set<string>();
  // Seats whose day only the desk's status words strike, kept to ask the roll
  // call about, keyed by booking.
  const contested = new Map<string, ContestedSeat>();
  for (const row of rows) {
    // Any departure that already sailed, from the first day of the window
    // onward. Strictly earlier than this one, because this departure's own
    // dives are the caller's to count and counting them here would make every
    // second tank of a day look like a second day — but a *morning* boat
    // counts for the afternoon one, because `flySafeFrom` sees only its own
    // departure's dives and would otherwise read a two-boat day as a single.
    if (row.startsAt.getTime() >= departureStartsAt.getTime()) continue;
    if (calendarDateInTimezone(row.startsAt, timeZone) < firstDay) continue;
    if (row.deskCounts) {
      dived.add(row.personId);
      if (row.exceedsNoDecoLimits) decompression.add(row.personId);
    } else {
      contested.set(row.bookingId, {
        personId: row.personId,
        tripId: row.tripId,
        exceedsNoDecoLimits: row.exceedsNoDecoLimits,
      });
    }
  }
  // A contested seat is only worth asking about when its answer could add
  // something: a dive day the person lacks, or a flagged day they lack.
  for (const [bookingId, seat] of contested) {
    const flaggedAnswered = !seat.exceedsNoDecoLimits || decompression.has(seat.personId);
    if (dived.has(seat.personId) && flaggedAnswered) contested.delete(bookingId);
  }
  if (contested.size === 0) return { dived, decompression };

  for (const bookingId of await sailedByRollCall(db, shopId, contested)) {
    const seat = contested.get(bookingId);
    if (!seat) continue;
    dived.add(seat.personId);
    if (seat.exceedsNoDecoLimits) decompression.add(seat.personId);
  }
  return { dived, decompression };
}

type ContestedSeat = { personId: string; tripId: string; exceedsNoDecoLimits: boolean };

/**
 * Which people a standing roll-call result puts at sea on their contested
 * seat's departure. Both halves of the head count, as `onTheWaterByRollCall`
 * (src/db/boarding/manifests/) reads them: the diver trail answers for the seat, the
 * crew trail for a staffer who holds a seat on a departure they also crew.
 *
 * One query per trail however many seats are contested, each reaching the
 * `(shop_id, trip_id)` prefix of its trail's index: tens of rows on a real
 * boat. Per checkpoint the newest event wins and a `cleared` newest drops out,
 * the supersession every roll-call reader applies, and the standing result is
 * read through `standingResultMeansSailed`, so a dock `not_boarded` is not a
 * dive day and an after-dive `not_boarded` (did not come back) is.
 *
 * The crew trail is not narrowed to the departure's current crew list: taking
 * somebody off it after the boat came back is one more desk word written later,
 * and a recorded boarding is still the better evidence.
 *
 * Answers with the contested seats' booking ids, so a caller can tell which
 * departure put the person at sea.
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
      bookingId: markBookingId(),
      checkpoint: rollCallEvents.checkpoint,
      status: rollCallEvents.status,
    })
    .from(rollCallEvents)
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        seatMarks(),
        inArray(rollCallEvents.tripId, [...new Set(seats.map((seat) => seat.tripId))]),
        inArray(rollCallEvents.bookingId, [...contested.keys()]),
      ),
    )
    .orderBy(...newestMarkFirst());
  for (const bookingId of standingSailedSubjects(diverRows, (row) => row.bookingId)) {
    if (contested.has(bookingId)) sailed.add(bookingId);
  }

  const unanswered = [...contested].filter(([bookingId]) => !sailed.has(bookingId));
  if (unanswered.length === 0) return sailed;
  const crewRows = await db
    .select({
      tripId: rollCallEvents.tripId,
      personId: markCrewPersonId(),
      checkpoint: rollCallEvents.checkpoint,
      status: rollCallEvents.status,
    })
    .from(rollCallEvents)
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        crewMarks(),
        inArray(rollCallEvents.tripId, [...new Set(unanswered.map(([, seat]) => seat.tripId))]),
        inArray(rollCallEvents.crewPersonId, [
          ...new Set(unanswered.map(([, seat]) => seat.personId)),
        ]),
      ),
    )
    .orderBy(...newestMarkFirst());
  // A crew result answers only for the departure the contested seat is on,
  // never for another boat that person crewed in the window.
  const crewSailed = standingSailedSubjects(crewRows, (row) => `${row.tripId}|${row.personId}`);
  for (const [bookingId, seat] of unanswered) {
    if (crewSailed.has(`${seat.tripId}|${seat.personId}`)) sailed.add(bookingId);
  }
  return sailed;
}

/**
 * The subjects whose standing result at some checkpoint means they sailed.
 * `rows` arrive newest first; the first row per subject and checkpoint is the
 * standing one, and a `cleared` there drops that checkpoint out rather than
 * falling back to an older result.
 */
function standingSailedSubjects<
  Row extends { checkpoint: string; status: "boarded" | "not_boarded" | "cleared" },
>(rows: readonly Row[], subjectOf: (row: Row) => string): Set<string> {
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

/**
 * Why a dive log entry was refused.
 *
 * This used to be a bare `null` for all five conditions, and the surface above
 * it swallowed that too — so a divemaster who typed 14:35 in and 14:05 out (a
 * transposition, at the rail, one-handed) got no message, an empty form, and
 * every reason to believe it had saved. What is written here is what
 * `buildIncidentExport` later reads into a sealed document for an investigator
 * or a treating physician, and a dive that silently failed to save is a hole in
 * that document nobody knows is there (issue #1018).
 */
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
      .select({ plannedDives: trips.plannedDives })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
      .limit(1)
      .for("update");
    if (!trip) return { ok: false, reason: "unknown_trip" };
    if (input.diveNumber < 1 || input.diveNumber > trip.plannedDives) {
      return { ok: false, reason: "dive_number_out_of_range" };
    }
    const [recorder] = await tx
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.id, input.recordedByPersonId),
          eq(people.shopId, input.shopId),
          isNull(people.deletedAt),
        ),
      )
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
    // **The note is refused, not dropped** — unlike the species slug below,
    // which degrades to null rather than costing the dive record. The reason is
    // the difference between a decoration and a claim: a note explaining why
    // the boat moved, saved with no reason above it, is exactly the free-text
    // staff chat #1187's boundary rules out, and silently discarding what a
    // divemaster typed is the failure issue #1018 was about. The database check
    // says the same thing; this says it in words the crew can act on.
    const planChangeNote = input.planChangeNote?.trim() || null;
    const planChangeReasonCode = input.planChangeReason ?? null;
    if (planChangeNote && !planChangeReasonCode) {
      return { ok: false, reason: "plan_change_note_without_reason" };
    }
    if (planChangeNote && planChangeNote.length > PLAN_CHANGE_NOTE_MAX) {
      return { ok: false, reason: "plan_change_note_too_long" };
    }
    // **The catalog, not the site's field guide** — a correction to the first
    // version of this, which had it backwards (dive-domain review, 2026-09-04).
    //
    // A site's guide is a *briefing selection*: at most eight faces
    // (`MAX_SITE_CREATURES`) a shop picks because that reef shows them
    // reliably, chosen to tell a diver what to expect. Molasses Reef's is
    // stoplight parrotfish, French angelfish, blue tang, southern stingray,
    // elkhorn coral, yellowtail snapper. The catalog also carries the spotted
    // eagle ray, the whale shark, the nurse shark, the goliath grouper — and
    // none of those are on anybody's eight, because no shop promises a whale
    // shark in a briefing.
    //
    // So constraining a *sighting* to the guide admitted the mundane and
    // refused the memorable: a divemaster could record "we saw blue tang" and
    // not "we saw an eagle ray". Nobody climbs the ladder talking about the
    // blue tang. The whole reason a sighting is worth writing down is that it
    // was not the usual, and the person who was in the water is a far better
    // witness than a marketing list of eight.
    //
    // D30's boundary is about *derivation* — never infer a sighting from a
    // site's usual life — and a catalog-wide domain satisfies it completely,
    // because the sighting still only exists when a crew member wrote it down.
    // A species DiveDay does not carry at all is still refused, and that ask
    // has its own home in `marine_life_requests`.
    //
    // **An unusable slug does not cost the dive record.** This is checked
    // *after* the row is assembled and degrades to null rather than returning,
    // because entry time, exit time and max depth are what `buildIncidentExport`
    // seals for an investigator or a treating physician. A decorative field
    // must never be able to open a hole in that document — which is what an
    // early return did, on a form a divemaster fills in at the rail.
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
      observedConditions: input.observedConditions
        ? Object.fromEntries(
            Object.entries(input.observedConditions).filter(
              ([key, value]) =>
                (key === "visibility" || key === "current") &&
                typeof value === "string" &&
                value.length <= 120,
            ),
          )
        : null,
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
    // One statement, not select-then-insert. Two divemasters writing the same
    // dive number at the rail is a real sequence, and the select this replaced
    // was not a lock: the loser hit `executed_dives_trip_number_live_unique`
    // and escaped as a 500 on the manifest. `on conflict` targets that partial
    // index directly, so the second write lands on the first one's row instead
    // of racing it -- and needs no savepoint, which catching the violation
    // inside this transaction would have (see `rewindowTripGearReservations`).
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
    // The crew who were not on this dive read "The dive plan changed." on the
    // manifest's catch-up strip (issue #1202). Written inside this transaction
    // so a handoff line can never go missing from a save that succeeded, and
    // written on any save carrying a reason: a second save of the same dive
    // groups into the same one sentence, and the person who saved it never sees
    // their own act.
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
