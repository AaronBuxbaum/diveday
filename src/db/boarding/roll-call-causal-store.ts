import { and, asc, count, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripScheduleDays,
  trips,
} from "@/db/schema";
import { rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { onShopTrip, type ShopTrip } from "@/db/trips/trip-of-shop";
import {
  effectiveRollCallKey,
  foldEffectiveRollCallEvidence,
  projectEffectiveRollCalls,
} from "@/lib/boarding/effective-roll-call";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import {
  compareMarkOrder,
  type RollCallCheckpoint,
  type RollCallRecord,
  rollCallCheckpointOrdinal,
  rollCallCheckpoints,
} from "@/lib/boarding/roll-call";
import {
  canonicalRollCallEvidenceId,
  causalScopeAllowsObservation,
  inStatementOrder,
  type RollCallCausalContext,
  type RollCallEvidence,
} from "@/lib/boarding/roll-call-causality";
import { carriedMissing, manifestRollCallView, standingByDay } from "@/lib/boarding/roll-call-days";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { rollCallDayOf, rollCallDayStarts } from "@/lib/trips/trip-days";
import { markKindIs, markSubjectId } from "./roll-call-subject";

export type RollCallCausalSubject = {
  shopId: string;
  tripId: string;
  checkpoint: CausalEvent["checkpoint"];
} & ({ bookingId: string } | { personId: string });

type CausalEvent = typeof rollCallEventsBothSubjects.$inferSelect;
type DatedEvent = { event: CausalEvent; day: number };

const EVERY_CHECKPOINT = rollCallCheckpoints(5);

const isLaterThan = (a: number, b: number) => Math.sign(a - b) === 1;

function newestByKey<K, T extends { event: CausalEvent }>(
  rows: readonly T[],
  keyOf: (row: T) => K,
): Map<K, T> {
  return new Map(
    rows
      .toSorted((a, b) => compareMarkOrder(a.event, b.event))
      .map((row): [K, T] => [keyOf(row), row]),
  );
}

function statementsInScope(rows: readonly EvidenceRow[], checkpoint: RollCallCheckpoint) {
  const evidence = evidenceReader(rows, checkpoint);
  return rows.map((row) => ({ ...evidence(row), subject: "current", checkpoint, day: row.day }));
}

function projectedColumns(
  projections: ReturnType<typeof projectEffectiveRollCalls>,
  checkpoint: RollCallCheckpoint,
  day: number,
) {
  const projection = mustExist(
    projections.get(effectiveRollCallKey("current", checkpoint, day)),
    "a projection for a day with a statement",
  );
  return {
    status: projection.status ?? ("cleared" as const),
    causalFrontier: projection.frontier,
    evidenceConflict: projection.conflict,
    evidenceOrderingUnknown: projection.orderingUnknown,
  };
}

function projectScope(rows: readonly DatedEvent[], checkpoint: RollCallCheckpoint): DatedEvent[] {
  const projections = projectEffectiveRollCalls(
    statementsInScope(
      rows.map(({ event, day }) => ({ ...event, day })),
      checkpoint,
    ),
    () => true,
  );
  return [...newestByKey(rows, ({ day }) => day).values()].map(({ event, day }) => ({
    event: { ...event, ...projectedColumns(projections, checkpoint, day) },
    day,
  }));
}

/** Replace each day's latest row with the effective fold of its subject and checkpoint. */
function effectiveCausalRows<T extends DatedEvent>(rows: readonly T[]): T[] {
  const scopes = new Map<string, { checkpoint: RollCallCheckpoint; rows: T[] }>();
  for (const row of rows) {
    const { checkpoint } = row.event;
    const key = `${personKey(row.event)}/${checkpoint}`;
    const scope = scopes.get(key) ?? { checkpoint, rows: [] };
    scope.rows.push(row);
    scopes.set(key, scope);
  }
  const projected = new Map(
    [...scopes.values()]
      .flatMap((scope) => projectScope(scope.rows, scope.checkpoint))
      .map(({ event }) => [event.id, event]),
  );
  return rows.map((row) => ({ ...row, event: projected.get(row.event.id) ?? row.event }));
}

/** Compare verified offline capture generations to the current seat and meeting in one batched read. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function effectiveCausalRowsForDb<T extends DatedEvent>(
  db: DbExecutor,
  rows: readonly T[],
  options: { allSubjectEvents?: boolean } = {},
): Promise<T[]> {
  return (await rollCallProjectionForDb(db, rows, options)).rows;
}

function subjectIdOf(event: CausalEvent): string {
  const id = markSubjectId(event);
  return event.subjectKind === "crew" ? `crew:${id}` : id;
}

const personKey = (event: CausalEvent) => `${event.tripId}/${subjectIdOf(event)}`;

export function recountKey(event: CausalEvent, day: number): string {
  return recountScopeKey(event.shopId, event.tripId, subjectIdOf(event), event.checkpoint, day);
}
function recountScopeKey(
  shopId: string,
  tripId: string,
  subjectId: string,
  checkpoint: RollCallCheckpoint,
  day: number,
): string {
  return JSON.stringify([
    shopId.toLowerCase(),
    tripId.toLowerCase(),
    subjectId.toLowerCase(),
    checkpoint,
    day,
  ]);
}

/** Unresolved earlier and unknown-day presence stays visible at later counts. */
export function recountApplies(
  recount: ReadonlySet<string>,
  ask: {
    shopId: string;
    tripId: string;
    subjectId: string;
    checkpoint: RollCallCheckpoint;
    day: number;
  },
): boolean {
  const { shopId, tripId, subjectId, checkpoint, day } = ask;
  const keyAt = (at: RollCallCheckpoint, onDay: number) =>
    recountScopeKey(shopId, tripId, subjectId, at, onDay);
  if (recountHasUnknownDay(recount, ask) && !recount.has(`current:${keyAt(checkpoint, day)}`))
    return true;
  const asked = rollCallCheckpointOrdinal(checkpoint);
  const earlierDays = Array.from({ length: day }, (_, earlier) => earlier);
  return EVERY_CHECKPOINT.some(
    (at) =>
      (rollCallCheckpointOrdinal(at) <= asked && recount.has(keyAt(at, day))) ||
      earlierDays.some((earlier) => recount.has(keyAt(at, earlier))),
  );
}

export function recountHasUnknownDay(
  recount: ReadonlySet<string>,
  { shopId, tripId, subjectId }: { shopId: string; tripId: string; subjectId: string },
): boolean {
  return EVERY_CHECKPOINT.some((at) =>
    recount.has(recountScopeKey(shopId, tripId, subjectId, at, -1)),
  );
}

function marksAboutSubjectsOf(
  db: DbExecutor,
  rows: readonly DatedEvent[],
  source: CausalEvent["source"],
): Promise<DatedEvent[]> {
  const events = rows.map(({ event }) => event);
  const present = (ids: (string | null)[]) => [...new Set(ids.filter((id) => id !== null))];
  return db
    .select({
      event: rollCallEventsBothSubjects,
      day: rollCallDayIndex(rollCallEventsBothSubjects),
    })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        inArray(rollCallEventsBothSubjects.tripId, present(events.map((event) => event.tripId))),
        inArray(rollCallEventsBothSubjects.shopId, present(events.map((event) => event.shopId))),
        eq(rollCallEventsBothSubjects.source, source),
        source === "live" ? isNotNull(rollCallEventsBothSubjects.meetingDay) : undefined,
        or(
          inArray(
            rollCallEventsBothSubjects.bookingId,
            present(events.map((event) => event.bookingId)),
          ),
          inArray(
            rollCallEventsBothSubjects.crewPersonId,
            present(events.map((event) => event.crewPersonId)),
          ),
        ),
      ),
    );
}

async function currentPlaces(db: DbExecutor, events: readonly CausalEvent[]) {
  const seatIds = [...new Set(events.flatMap(({ bookingId }) => bookingId ?? []))];
  const crewTripIds = [
    ...new Set(events.filter((event) => event.subjectKind === "crew").map((event) => event.tripId)),
  ];
  const seats = seatIds.length
    ? await db
        .select({
          tripId: bookings.tripId,
          subjectId: bookings.id,
          assignment: bookings.offlineAssignmentGeneration,
          meeting: trips.offlineMeetingGeneration,
        })
        .from(bookings)
        .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
        .where(inArray(bookings.id, seatIds))
    : [];
  const crew = crewTripIds.length
    ? await db
        .select({
          tripId: trips.id,
          personId: tripAssignments.personId,
          assignment: tripAssignments.offlineIncarnation,
          meeting: trips.offlineMeetingGeneration,
        })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .where(inArray(trips.id, crewTripIds))
    : [];
  return new Map<string, { meeting: number; assignment: number | string }>([
    ...seats.map((seat) => [`${seat.tripId}/${seat.subjectId}`, seat] as const),
    ...crew.map((place) => [`${place.tripId}/crew:${place.personId}`, place] as const),
  ]);
}

const namesGeneration = (event: CausalEvent) =>
  event.offlineMeetingGeneration !== null ||
  event.offlineAssignmentGeneration !== null ||
  event.offlineCrewAssignmentId !== null;

const isVerifiedRecount = ({ event }: DatedEvent) =>
  event.captureContext?.liveRecountVerified === true;

/**
 * Whether a live count answers what a stale offline mark of the same person said: any count at the
 * same checkpoint, or a verified recount later that day, or a verified "aboard" on a later day.
 */
function settles(live: DatedEvent, stale: DatedEvent): boolean {
  if (
    personKey(live.event) !== personKey(stale.event) ||
    !isLaterThan(live.event.seq, stale.event.seq) ||
    live.event.statementStatus === "cleared"
  )
    return false;
  const sameDay = live.day === stale.day;
  const sameCount = sameDay && live.event.checkpoint === stale.event.checkpoint;
  if (!sameCount && (stale.day < 0 || !isVerifiedRecount(live))) return false;
  return sameDay
    ? rollCallCheckpointOrdinal(live.event.checkpoint) >=
        rollCallCheckpointOrdinal(stale.event.checkpoint)
    : isLaterThan(live.day, stale.day) && live.event.statementStatus === "boarded";
}

/** Keep invalidated positive evidence visible as an unresolved count, not an older answer. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function rollCallProjectionForDb<T extends DatedEvent>(
  db: DbExecutor,
  rows: readonly T[],
  options: { allSubjectEvents?: boolean } = {},
): Promise<{ rows: T[]; recount: Set<string> }> {
  const listed = new Set(rows.map(({ event }) => event.id));
  const unlisted =
    options.allSubjectEvents || rows.length === 0
      ? []
      : (await marksAboutSubjectsOf(db, rows, "offline")).filter(
          ({ event }) => !listed.has(event.id),
        );
  const offline = [...rows, ...unlisted].filter(({ event }) => event.source === "offline");
  const places = await currentPlaces(
    db,
    offline.map(({ event }) => event),
  );
  const standsNow = (event: CausalEvent) => {
    const place = places.get(personKey(event));
    const assignment =
      event.subjectKind === "crew"
        ? event.offlineCrewAssignmentId
        : event.offlineAssignmentGeneration;
    return place?.meeting === event.offlineMeetingGeneration && place?.assignment === assignment;
  };
  const eligible = (event: CausalEvent) =>
    event.source !== "offline" ||
    (namesGeneration(event) ? standsNow(event) : !offlineRollCallWitnessEnabled());
  const stale = offline.filter(({ event }) => !eligible(event));
  if (stale.length === 0) return { rows: effectiveCausalRows(rows), recount: new Set() };

  const laterLive = options.allSubjectEvents ? [] : await marksAboutSubjectsOf(db, stale, "live");
  const standingLive = [
    ...newestByKey(
      [...rows, ...laterLive].filter(({ event }) => event.source === "live"),
      ({ event, day }) => recountKey(event, day),
    ).values(),
  ].filter(({ event }) => event.statementStatus !== "cleared" && standsNow(event));

  const recount = new Set(
    stale
      .filter(({ event }) =>
        event.checkpoint === "departure"
          ? event.statementStatus === "boarded"
          : event.statementStatus !== "cleared",
      )
      .filter((mark) => !standingLive.some((live) => settles(live, mark)))
      .map(({ event, day }) => recountKey(event, day)),
  );
  // A current, witnessed physical count can answer the present checkpoint without
  // assigning an unknown historical observation to a made-up day.
  for (const live of standingLive.filter(isVerifiedRecount)) {
    const { event, day } = live;
    if (!recountHasUnknownDay(recount, { ...event, subjectId: subjectIdOf(event) })) continue;
    const arrivedSince = stale.some(
      (mark) =>
        mark.day === -1 &&
        personKey(mark.event) === personKey(event) &&
        isLaterThan(mark.event.seq, event.seq),
    );
    if (!arrivedSince) recount.add(`current:${recountKey(event, day)}`);
  }
  const kept = rows.filter(
    ({ event, day }) =>
      eligible(event) && !recountApplies(recount, { ...event, subjectId: subjectIdOf(event), day }),
  );
  return { rows: effectiveCausalRows(kept), recount };
}

/** Unknown historical meeting days are never reconstructed from a device clock. */
export async function causalMeetingDay(db: DbExecutor, trip: ShopTrip, captured?: number) {
  const days = firstRow(
    await db
      .select({ n: count() })
      .from(tripScheduleDays)
      .where(onShopTrip(tripScheduleDays.tripId, trip)),
    "a count of meeting days",
  );
  const total = Math.max(days.n, 1);
  return captured !== undefined && Number.isInteger(captured) && captured >= 0 && captured < total
    ? captured
    : total === 1
      ? 0
      : -1;
}

async function currentMarksOf(
  db: DbExecutor,
  subject: RollCallCausalSubject,
): Promise<DatedEvent[]> {
  const loaded = await db
    .select({
      event: rollCallEventsBothSubjects,
      day: rollCallDayIndex(rollCallEventsBothSubjects),
    })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, subject.shopId),
        eq(rollCallEventsBothSubjects.tripId, subject.tripId),
        eq(rollCallEventsBothSubjects.checkpoint, subject.checkpoint),
        markKindIs(rollCallEventsBothSubjects, "bookingId" in subject ? "seat" : "crew"),
        "bookingId" in subject
          ? eq(rollCallEventsBothSubjects.bookingId, subject.bookingId)
          : eq(rollCallEventsBothSubjects.crewPersonId, subject.personId),
      ),
    );
  return effectiveCausalRowsForDb(db, loaded);
}

/**
 * Maintain only derived fields under the caller's existing trip lock. Original
 * intent, actor, notes and audit instants remain immutable. A sequence orders
 * projection revisions; it does not establish observation between statements.
 */
export async function refreshCausalRollCall(db: DbExecutor, subject: RollCallCausalSubject) {
  const projected = projectScope(await currentMarksOf(db, subject), subject.checkpoint);
  for (const { event, day } of projected) {
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        meetingDay: day,
        status: event.status,
        causalFrontier: event.causalFrontier,
        evidenceConflict: event.evidenceConflict,
        evidenceOrderingUnknown: event.evidenceOrderingUnknown,
      })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, subject.shopId),
          eq(rollCallEventsBothSubjects.id, event.id),
          markKindIs(rollCallEventsBothSubjects, "bookingId" in subject ? "seat" : "crew"),
        ),
      );
  }
}

/** Server-side manifest reads share one scoped event set; raw rows stay local. */
export async function manifestRollCallReads(db: DbExecutor, shopId: string, tripId: string) {
  const loaded = await db
    .select({
      event: rollCallEventsBothSubjects,
      recorder: peopleWithRemoved.fullName,
      day: rollCallDayIndex(rollCallEventsBothSubjects),
    })
    .from(rollCallEventsBothSubjects)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, rollCallEventsBothSubjects.recordedByPersonId),
    )
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        eq(rollCallEventsBothSubjects.tripId, tripId),
      ),
    );
  const windows = await db
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.startsAt), asc(tripScheduleDays.dayNumber));
  const { rows, recount } = await rollCallProjectionForDb(db, loaded);
  const meetingDay = rollCallDayOf(rollCallDayStarts(windows), nowDate());
  const contexts = causalContexts(rows, meetingDay);
  const crewView = manifestRollCallView(
    rows
      .filter(({ event }) => event.subjectKind === "crew")
      .sort((a, b) => compareMarkOrder(a.event, b.event))
      .map((row) => ({ ...row, ...asDayMark(row) })),
    meetingDay,
  );
  const crewRollCalls = new Map<string, RollCallRecord>();
  for (const { event, recorder, day, status } of crewView.values()) {
    crewRollCalls.set(`${event.checkpoint}\u0000${event.crewPersonId}`, {
      state: status,
      occurredAt: event.occurredAt,
      recordedByName: recorder,
      note: event.note,
      eventId: event.id,
      ...(day < meetingDay ? { fromEarlierDay: true } : {}),
    });
  }
  return { causal: { meetingDay, contexts }, crewRollCalls, recount };
}

const asDayMark = ({ event, day }: DatedEvent) => ({
  subject: `${event.subjectKind}:${markSubjectId(event)}`,
  checkpoint: event.checkpoint,
  status: event.status,
  day,
  id: event.id,
  retracts: event.retractsEventId,
  evidenceConflict: event.evidenceConflict,
});

export type StoredCausalContext = RollCallCausalContext & { ancestry: RollCallEvidence[] };

function causalContexts(
  rows: readonly (DatedEvent & { recorder: string })[],
  meetingDay: number,
): Map<string, StoredCausalContext> {
  const keyOf = ({ event }: DatedEvent) =>
    `${event.subjectKind}:${markSubjectId(event)}/${event.checkpoint}`;
  const latest = [...newestByKey(rows, (row) => `${keyOf(row)}/${row.day}`).values()];
  const standing = standingByDay(
    latest.toSorted((a, b) => compareMarkOrder(a.event, b.event)).map(asDayMark),
  );
  const carriedIds = new Set(
    [...carriedMissing(standing, meetingDay).values()].map((mark) => mark.id),
  );
  const shown = latest.filter(
    ({ event, day }) =>
      day === meetingDay ||
      carriedIds.has(event.id) ||
      // Unknown-day withdrawals remain visible until actually observed. They do
      // not establish attendance, but an untargeted undo can revoke certainty.
      (day < 0 && event.status === "cleared" && event.causalFrontier.length > 0),
  );
  const contexts = new Map<string, StoredCausalContext>();
  for (const row of shown) {
    const key = keyOf(row);
    const previous = contexts.get(key);
    const ids = [
      ...new Set([...(previous?.observedEvidenceIds ?? []), ...row.event.causalFrontier]),
    ];
    const scoped = rows.filter((other) => keyOf(other) === key);
    const read = evidenceReader(
      scoped.map(({ event, day }) => ({ ...event, day })),
      row.event.checkpoint,
    );
    const statements = scoped
      .toSorted(inStatementOrder)
      .map((said) => ({ ...said, node: read({ ...said.event, day: said.day }) }));
    const evidence = statements
      .filter(({ node }) => ids.includes(node.id))
      .map(({ event, recorder, day, node }) => ({
        id: node.id,
        eventId: event.id,
        status: node.status,
        recordedByName: recorder,
        occurredAt: event.occurredAt.toISOString(),
        note: event.note,
        meetingDay: day,
        observedEvidenceIds: event.observedEvidenceIds ?? undefined,
        reconcilesEvidence: event.reconcilesEvidence,
        retracts: node.retracts,
      }));
    contexts.set(key, {
      meetingDay,
      ancestry: ancestryOf(
        ids,
        statements.map(({ node }) => node),
      ),
      observedEvidenceIds: ids,
      conflict:
        new Set(evidence.filter((item) => item.status !== "cleared").map((item) => item.status))
          .size > 1,
      orderingUnknown: previous?.orderingUnknown || row.event.evidenceOrderingUnknown,
      unknownMeetingDay: previous?.unknownMeetingDay || row.day === -1,
      evidence,
    });
  }
  return contexts;
}

function ancestryOf(
  ids: readonly string[],
  statements: readonly RollCallEvidence[],
): RollCallEvidence[] {
  const byId = new Map(statements.map((node) => [node.id, node]));
  const reached = new Set(ids);
  for (const id of reached) {
    const node = byId.get(id);
    for (const observed of node?.observed ?? []) reached.add(observed);
    if (node?.retracts) reached.add(node.retracts);
  }
  return [...reached].flatMap((id) => byId.get(id) ?? []);
}

/** An ordinary undo names one standing statement; it is never an opinion about everybody else. */
export async function causalRetractionTarget(
  db: DbExecutor,
  subject: RollCallCausalSubject,
  input: {
    retractsEventId?: string;
    retractsClientEventId?: string;
    observedEvidenceIds?: readonly string[];
    meetingDay?: number;
  },
): Promise<string | undefined> {
  const rows = await currentMarksOf(db, subject);
  const target = rows.find(
    ({ event }) =>
      event.id === input.retractsEventId?.toLowerCase() ||
      event.clientEventId === input.retractsClientEventId?.toLowerCase(),
  );
  if (!target) return undefined;
  const targetId = canonicalRollCallEvidenceId(target.event);
  if (input.observedEvidenceIds !== undefined) {
    const observerDay = await causalMeetingDay(db, subject, input.meetingDay);
    if (
      !input.observedEvidenceIds.includes(targetId) ||
      !causalScopeAllowsObservation(
        observerDay,
        target.day,
        target.event.statementStatus,
        subject.checkpoint,
      )
    )
      return undefined;
  }
  const ids = new Map(rows.map(({ event }) => [event.id, canonicalRollCallEvidenceId(event)]));
  const projection = foldEffectiveRollCallEvidence(
    rows.map(({ event }) => ({
      id: canonicalRollCallEvidenceId(event),
      status: event.statementStatus,
      observed: event.observedEvidenceIds ?? undefined,
      reconciles: event.reconcilesEvidence,
      retracts: event.retractsEventId ? ids.get(event.retractsEventId) : undefined,
    })),
    subject.checkpoint,
    () => true,
  );
  return projection.frontier.includes(targetId) ? target.event.id : undefined;
}

type EvidenceRow = { id: string; clientEventId?: string | null; day: number } & {
  statementStatus: CausalEvent["statementStatus"];
  observedEvidenceIds?: readonly string[] | null;
  reconcilesEvidence?: boolean;
  retractsEventId?: string | null;
};

/** Validate resolved references against tenant/subject/checkpoint-scoped rows and explicit days.
 * Unknown queued identities remain immutable references until their evidence arrives.
 */
export function scopedCausalEvidence(
  rows: readonly EvidenceRow[],
  checkpoint: string,
): RollCallEvidence[] {
  return rows.map(evidenceReader(rows, checkpoint));
}

function evidenceReader(rows: readonly EvidenceRow[], checkpoint: string) {
  const known = new Map(rows.map((row) => [canonicalRollCallEvidenceId(row), row]));
  const canonical = new Map(rows.map((row) => [row.id, canonicalRollCallEvidenceId(row)]));
  return (row: EvidenceRow): RollCallEvidence => ({
    id: canonicalRollCallEvidenceId(row),
    status: row.statementStatus,
    observed: row.observedEvidenceIds?.filter((id) => {
      const target = known.get(id);
      return (
        !target ||
        causalScopeAllowsObservation(
          row.day,
          target.day,
          target.statementStatus,
          checkpoint,
          row.reconcilesEvidence,
        )
      );
    }),
    reconciles: row.reconcilesEvidence,
    retracts: row.retractsEventId ? canonical.get(row.retractsEventId) : undefined,
  });
}

/** Prepare the complete projection before INSERT; an unprojected row is never committable. */
export async function prepareCausalRollCall(
  db: DbExecutor,
  subject: RollCallCausalSubject,
  input: {
    status: (typeof rollCallEventsBothSubjects.$inferSelect)["status"];
    clientEventId?: string;
    eventId?: string;
    observedEvidenceIds?: string[];
    reconcilesEvidence?: boolean;
    meetingDay?: number;
    retractsEventId?: string;
  },
) {
  const { status: statementStatus, eventId: id = crypto.randomUUID(), meetingDay, ...said } = input;
  const day = await causalMeetingDay(db, subject, meetingDay);
  const stored = (await currentMarksOf(db, subject)).map((row) => ({ ...row.event, day: row.day }));
  const projections = projectEffectiveRollCalls(
    statementsInScope([...stored, { ...said, id, statementStatus, day }], subject.checkpoint),
    () => true,
  );
  return { id, meetingDay: day, ...projectedColumns(projections, subject.checkpoint, day) };
}
