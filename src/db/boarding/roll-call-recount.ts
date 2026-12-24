import { and, eq, inArray, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, rollCallEventsBothSubjects, tripAssignments, trips } from "@/db/schema";
import { rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import { type CausalEvent, effectiveCausalRows } from "./roll-call-causal-evidence";

function latestMark(marks: readonly CausalEvent[]): CausalEvent | undefined {
  return marks.toSorted((a, b) => b.seq - a.seq)[0];
}

/** Compare verified offline capture generations to the current seat and meeting in one batched read. */
export async function effectiveCausalRowsForDb<T extends { event: CausalEvent; day: number }>(
  db: DbExecutor,
  rows: readonly T[],
  options: { allSubjectEvents?: boolean } = {},
): Promise<T[]> {
  return (await rollCallProjectionForDb(db, rows, options)).rows;
}

export function recountKey(event: CausalEvent, day: number): string {
  return recountScopeKey(
    event.shopId,
    event.tripId,
    event.bookingId ?? (event.crewPersonId ? `crew:${event.crewPersonId}` : null),
    event.checkpoint,
    day,
  );
}

function recountScopeKey(
  shopId: string,
  tripId: string,
  bookingId: string | null,
  checkpoint: string,
  day: number,
): string {
  return JSON.stringify([
    shopId.toLowerCase(),
    tripId.toLowerCase(),
    bookingId?.toLowerCase() ?? null,
    checkpoint,
    day,
  ]);
}

function currentUnknownKey(
  shopId: string,
  tripId: string,
  subjectId: string,
  checkpoint: string,
  day: number,
) {
  return `current:${recountScopeKey(shopId, tripId, subjectId, checkpoint, day)}`;
}

/** Unresolved earlier and unknown-day presence stays visible at later counts. */
export function recountApplies(
  recount: ReadonlySet<string>,
  ask: { shopId: string; tripId: string; subjectId: string; checkpoint: string; day: number },
): boolean {
  const { shopId, tripId, subjectId, checkpoint, day } = ask;
  const current =
    checkpoint === "departure" ? 0 : Number(/^after_dive_(\d+)$/.exec(checkpoint)?.[1] ?? -1);
  if (current < 0) return false;
  for (let index = 0; index <= 6; index++) {
    const source = index === 0 ? "departure" : `after_dive_${index}`;
    if (
      recount.has(recountScopeKey(shopId, tripId, subjectId, source, -1)) &&
      !recount.has(currentUnknownKey(shopId, tripId, subjectId, checkpoint, day))
    )
      return true;
    for (let earlier = 0; earlier < day; earlier++)
      if (recount.has(recountScopeKey(shopId, tripId, subjectId, source, earlier))) return true;
    if (index <= current && recount.has(recountScopeKey(shopId, tripId, subjectId, source, day)))
      return true;
  }
  return false;
}

export function recountHasUnknownDay(
  recount: ReadonlySet<string>,
  { shopId, tripId, subjectId }: { shopId: string; tripId: string; subjectId: string },
): boolean {
  for (let index = 0; index <= 6; index++) {
    if (
      recount.has(
        recountScopeKey(
          shopId,
          tripId,
          subjectId,
          index === 0 ? "departure" : `after_dive_${index}`,
          -1,
        ),
      )
    )
      return true;
  }
  return false;
}

/** Load all offline sources for subjects represented in a possibly checkpoint-limited reader. */
async function offlineSourcesForRows<T extends { event: CausalEvent; day: number }>(
  db: DbExecutor,
  rows: readonly T[],
) {
  if (rows.length === 0) return [];
  const tripIds = [...new Set(rows.map(({ event }) => event.tripId))];
  const shops = [...new Set(rows.map(({ event }) => event.shopId))];
  const seats = [
    ...new Set(rows.flatMap(({ event }) => (event.bookingId ? [event.bookingId] : []))),
  ];
  const crew = [
    ...new Set(rows.flatMap(({ event }) => (event.crewPersonId ? [event.crewPersonId] : []))),
  ];
  if (!seats.length && !crew.length) return [];
  const events = await db
    .select({
      event: rollCallEventsBothSubjects,
      day: rollCallDayIndex(rollCallEventsBothSubjects),
    })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        inArray(rollCallEventsBothSubjects.tripId, tripIds),
        inArray(rollCallEventsBothSubjects.shopId, shops),
        eq(rollCallEventsBothSubjects.source, "offline"),
        or(
          inArray(rollCallEventsBothSubjects.bookingId, seats),
          inArray(rollCallEventsBothSubjects.crewPersonId, crew),
        ),
      ),
    );
  const existing = new Set(rows.map(({ event }) => event.id));
  return events.filter(({ event }) => !existing.has(event.id));
}

type DatedMark = { event: CausalEvent; day: number };

type OfflineAssignments = Awaited<ReturnType<typeof offlineAssignmentsOf>>;

/** The seats and crew assignments the bound marks name, as they stand now. */
async function offlineAssignmentsOf(db: DbExecutor, bound: readonly DatedMark[]) {
  const ids = [
    ...new Set(bound.flatMap(({ event }) => (event.bookingId ? [event.bookingId] : []))),
  ];
  const current =
    ids.length === 0
      ? []
      : await db
          .select({
            id: bookings.id,
            shopId: bookings.shopId,
            tripId: bookings.tripId,
            assignment: bookings.offlineAssignmentGeneration,
            meeting: trips.offlineMeetingGeneration,
          })
          .from(bookings)
          .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
          .where(inArray(bookings.id, ids));
  const byId = new Map(current.map((row) => [row.id, row]));
  const crewTripIds = [
    ...new Set(
      bound.filter(({ event }) => event.subjectKind === "crew").map(({ event }) => event.tripId),
    ),
  ];
  const currentCrew = crewTripIds.length
    ? await db
        .select({
          tripId: trips.id,
          shopId: trips.shopId,
          meeting: trips.offlineMeetingGeneration,
          personId: tripAssignments.personId,
          incarnation: tripAssignments.offlineIncarnation,
        })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .where(inArray(trips.id, crewTripIds))
    : [];
  const crewById = new Map(currentCrew.map((row) => [`${row.tripId}:${row.personId}`, row]));
  return { byId, crewById };
}

/** An offline mark counts only while the seat or crew assignment it was captured against stands. */
function markStillAssigned(event: CausalEvent, { byId, crewById }: OfflineAssignments): boolean {
  if (event.source !== "offline") return true;
  if (event.subjectKind === "crew") {
    if (event.offlineMeetingGeneration === null && event.offlineCrewAssignmentId === null)
      return !offlineRollCallWitnessEnabled();
    const crew = crewById.get(`${event.tripId}:${event.crewPersonId}`);
    return (
      crew !== undefined &&
      crew.shopId === event.shopId &&
      crew.meeting === event.offlineMeetingGeneration &&
      crew.incarnation === event.offlineCrewAssignmentId
    );
  }
  if (event.offlineMeetingGeneration === null && event.offlineAssignmentGeneration === null)
    return !offlineRollCallWitnessEnabled();
  if (!event.bookingId || event.subjectKind !== "seat") return false;
  const seat = byId.get(event.bookingId);
  return (
    seat !== undefined &&
    seat.shopId === event.shopId &&
    seat.tripId === event.tripId &&
    event.offlineMeetingGeneration === seat.meeting &&
    event.offlineAssignmentGeneration === seat.assignment
  );
}

/** Live marks of the stale subjects that the caller's own rows may not hold. */
async function laterLiveMarks(db: DbExecutor, stale: readonly DatedMark[]): Promise<CausalEvent[]> {
  const tripIds = [...new Set(stale.map(({ event }) => event.tripId))];
  const shopIds = [...new Set(stale.map(({ event }) => event.shopId))];
  const seatIds = [
    ...new Set(stale.flatMap(({ event }) => (event.bookingId ? [event.bookingId] : []))),
  ];
  const crewIds = [
    ...new Set(stale.flatMap(({ event }) => (event.crewPersonId ? [event.crewPersonId] : []))),
  ];
  if (!tripIds.length || !(seatIds.length || crewIds.length)) return [];
  return await db
    .select()
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        inArray(rollCallEventsBothSubjects.tripId, tripIds),
        inArray(rollCallEventsBothSubjects.shopId, shopIds),
        eq(rollCallEventsBothSubjects.source, "live"),
        or(
          inArray(rollCallEventsBothSubjects.bookingId, seatIds),
          inArray(rollCallEventsBothSubjects.crewPersonId, crewIds),
        ),
      ),
    );
}

/** Every count whose live mark can answer a stale mark: its own, then each later one. */
function answeringCounts(event: CausalEvent, day: number, maxDay: number) {
  const key = recountKey(event, day);
  const subjectId = event.bookingId ?? `crew:${event.crewPersonId}`;
  const ordinal =
    event.checkpoint === "departure"
      ? 0
      : Number(/^after_dive_(\d+)$/.exec(event.checkpoint)?.[1] ?? -1);
  const keys = [{ key, laterDay: false }];
  if (day >= 0 && ordinal >= 0)
    for (let later = ordinal + 1; later <= 6; later++)
      keys.push({
        key: recountScopeKey(event.shopId, event.tripId, subjectId, `after_dive_${later}`, day),
        laterDay: false,
      });
  if (day >= 0)
    for (let nextDay = day + 1; nextDay <= maxDay; nextDay++)
      for (let index = 0; index <= 6; index++)
        keys.push({
          key: recountScopeKey(
            event.shopId,
            event.tripId,
            subjectId,
            index === 0 ? "departure" : `after_dive_${index}`,
            nextDay,
          ),
          laterDay: true,
        });
  return keys;
}

function staleMarkAnswered(
  event: CausalEvent,
  day: number,
  maxDay: number,
  liveByKey: ReadonlyMap<string, CausalEvent[]>,
  { byId, crewById }: OfflineAssignments,
): boolean {
  const key = recountKey(event, day);
  const currentMark = event.bookingId ? byId.get(event.bookingId) : undefined; // mutation-ok: nothing is filed under null
  const crew = event.crewPersonId
    ? crewById.get(`${event.tripId}:${event.crewPersonId}`)
    : undefined;
  return answeringCounts(event, day, maxDay).some((candidate) => {
    const live = latestMark(liveByKey.get(candidate.key) ?? []);
    return (
      live !== undefined &&
      live.seq > event.seq &&
      (live.statementStatus ?? live.status) !== "cleared" &&
      (!candidate.laterDay || (live.statementStatus ?? live.status) === "boarded") &&
      (candidate.key === key || live.captureContext?.liveRecountVerified === true) &&
      ((currentMark !== undefined &&
        currentMark.shopId === event.shopId &&
        currentMark.tripId === event.tripId &&
        live.offlineMeetingGeneration === currentMark.meeting &&
        live.offlineAssignmentGeneration === currentMark.assignment) ||
        (crew !== undefined &&
          crew.shopId === event.shopId &&
          live.offlineMeetingGeneration === crew.meeting &&
          live.offlineCrewAssignmentId === crew.incarnation))
    );
  });
}

/** A current, witnessed physical count can answer the present checkpoint without
 * assigning an unknown historical observation to a made-up day. */
function liveMarkAnswersUnknownDays(
  live: CausalEvent | undefined,
  recount: ReadonlySet<string>,
  stale: readonly DatedMark[],
  { byId, crewById }: OfflineAssignments,
): boolean {
  if (
    !live ||
    live.meetingDay === null ||
    live.captureContext?.liveRecountVerified !== true ||
    (live.statementStatus ?? live.status) === "cleared"
  )
    return false;
  const subjectId = live.bookingId ?? (live.crewPersonId ? `crew:${live.crewPersonId}` : null);
  if (!subjectId || !recountHasUnknownDay(recount, { ...live, subjectId })) return false;
  if (
    stale.some(
      ({ event, day }) =>
        day === -1 &&
        event.shopId === live.shopId &&
        event.tripId === live.tripId &&
        (event.bookingId ?? (event.crewPersonId ? `crew:${event.crewPersonId}` : null)) ===
          subjectId &&
        event.seq >= live.seq,
    )
  )
    return false;
  const seat = live.bookingId ? byId.get(live.bookingId) : undefined;
  const crew = live.crewPersonId ? crewById.get(`${live.tripId}:${live.crewPersonId}`) : undefined;
  return Boolean(
    (seat &&
      seat.shopId === live.shopId &&
      seat.tripId === live.tripId &&
      live.offlineMeetingGeneration === seat.meeting &&
      live.offlineAssignmentGeneration === seat.assignment) ||
      (crew &&
        crew.shopId === live.shopId &&
        live.offlineMeetingGeneration === crew.meeting &&
        live.offlineCrewAssignmentId === crew.incarnation),
  );
}

/** Keep invalidated positive evidence visible as an unresolved count, not an older answer. */
export async function rollCallProjectionForDb<T extends DatedMark>(
  db: DbExecutor,
  rows: readonly T[],
  options: { allSubjectEvents?: boolean } = {},
): Promise<{ rows: T[]; recount: Set<string> }> {
  const sources = options.allSubjectEvents
    ? rows
    : [...rows, ...(await offlineSourcesForRows(db, rows))];
  const bound = sources.filter(
    ({ event }) =>
      event.source === "offline" &&
      (offlineRollCallWitnessEnabled() ||
        event.offlineMeetingGeneration !== null ||
        event.offlineAssignmentGeneration !== null ||
        event.offlineCrewAssignmentId !== null),
  );
  if (bound.length === 0)
    return { rows: effectiveCausalRows(rows, () => true), recount: new Set() };
  const assignments = await offlineAssignmentsOf(db, bound);
  const eligible = (event: CausalEvent) => markStillAssigned(event, assignments);
  const recount = new Set<string>();
  const liveByKey = new Map<string, CausalEvent[]>();
  const stale = bound.filter(({ event }) => !eligible(event));
  const laterLive = options.allSubjectEvents ? [] : await laterLiveMarks(db, stale);
  const evidenceRows = [
    ...rows.map(({ event, day }) => ({ event, day })),
    ...laterLive.flatMap((event) =>
      event.meetingDay === null ? [] : [{ event, day: event.meetingDay }],
    ),
  ];
  const maxDay = evidenceRows.reduce((maximum, row) => Math.max(maximum, row.day), 0);
  for (const { event, day } of evidenceRows) {
    if (event.source !== "live") continue;
    const key = recountKey(event, day);
    const events = liveByKey.get(key) ?? [];
    events.push(event);
    liveByKey.set(key, events);
  }
  for (const { event, day } of bound) {
    const statement = event.statementStatus ?? event.status;
    if (
      eligible(event) ||
      (!event.bookingId && !event.crewPersonId) ||
      statement === "cleared" ||
      (event.checkpoint === "departure" && statement !== "boarded")
    )
      continue;
    if (!staleMarkAnswered(event, day, maxDay, liveByKey, assignments))
      recount.add(recountKey(event, day));
  }
  for (const [key, events] of liveByKey) {
    if (liveMarkAnswersUnknownDays(latestMark(events), recount, stale, assignments))
      recount.add(`current:${key}`);
  }
  const kept = rows.filter(({ event, day }) => {
    const subjectId = event.bookingId ?? (event.crewPersonId ? `crew:${event.crewPersonId}` : null);
    return (
      eligible(event) && (!subjectId || !recountApplies(recount, { ...event, subjectId, day }))
    );
  });
  return { rows: effectiveCausalRows(kept, () => true), recount };
}
