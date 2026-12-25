import { and, asc, count, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  type RollCallCausalSubject,
  refreshCausalRollCall,
  scopedCausalEvidence,
} from "@/db/boarding/roll-call-causal-store";
import { oldestMarkFirst } from "@/db/boarding/roll-call-order";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import type { DbExecutor } from "@/db/client";
import { rollCallEventsBothSubjects, tripScheduleDays, tripsWithDeleted } from "@/db/schema";
import {
  canonicalRollCallEvidenceId,
  foldRollCallEvidence,
} from "@/lib/boarding/roll-call-causality";
import { mustExist } from "@/lib/platform/must-exist";
import type { SeedRollCallEvidenceInput } from "./roll-call-evidence";

type EvidenceRow = Pick<
  typeof rollCallEventsBothSubjects.$inferSelect,
  | "id"
  | "clientEventId"
  | "statementStatus"
  | "observedEvidenceIds"
  | "reconcilesEvidence"
  | "retractsEventId"
  | "meetingDay"
  | "seq"
>;
type Scope = { subject: RollCallCausalSubject; rows: EvidenceRow[]; fallbackDay: number };
type ProjectionColumns = Pick<
  typeof rollCallEventsBothSubjects.$inferSelect,
  "meetingDay" | "status" | "causalFrontier" | "evidenceConflict" | "evidenceOrderingUnknown"
>;

export function subjectOf(value: SeedRollCallEvidenceInput): RollCallCausalSubject | null {
  const common = {
    shopId: value.shopId,
    tripId: value.tripId,
    checkpoint: value.checkpoint ?? "departure",
  };
  return (value.subjectKind ?? "seat") === "crew"
    ? value.crewPersonId && !value.bookingId
      ? { ...common, personId: value.crewPersonId }
      : null
    : value.bookingId && !value.crewPersonId
      ? { ...common, bookingId: value.bookingId }
      : null;
}

function scopeKey(subject: RollCallCausalSubject) {
  return JSON.stringify([
    subject.shopId,
    subject.tripId,
    subject.checkpoint,
    "bookingId" in subject ? "seat" : "crew",
    "bookingId" in subject ? subject.bookingId : subject.personId,
  ]);
}

function scopeWhere(subject: RollCallCausalSubject) {
  return and(
    eq(rollCallEventsBothSubjects.shopId, subject.shopId),
    eq(rollCallEventsBothSubjects.tripId, subject.tripId),
    eq(rollCallEventsBothSubjects.checkpoint, subject.checkpoint),
    markKindIs(rollCallEventsBothSubjects, "bookingId" in subject ? "seat" : "crew"),
    "bookingId" in subject
      ? eq(rollCallEventsBothSubjects.bookingId, subject.bookingId)
      : eq(rollCallEventsBothSubjects.crewPersonId, subject.personId),
  );
}

/** The SQL refresh's same shared fold, over a fixture author's current prefix. */
function prefixProjection(scope: Scope, day: number, next?: EvidenceRow) {
  const rows = (next ? [...scope.rows, next] : scope.rows).map((row) => ({
    ...row,
    day: row.meetingDay ?? scope.fallbackDay,
  }));
  const eligible = new Set(
    rows
      .filter((row) => row.day === day || (row.day < 0 && row.statementStatus === "cleared"))
      .map(canonicalRollCallEvidenceId),
  );
  const evidence = scopedCausalEvidence(rows, scope.subject.checkpoint);
  if (next?.retractsEventId && !scope.rows.some((row) => row.id === next.retractsEventId)) {
    // A scalar writer cannot retract itself or a future row it has not inserted.
    mustExist(evidence.at(-1), "the evidence being written").retracts = undefined;
  }
  return foldRollCallEvidence(evidence, scope.subject.checkpoint, eligible);
}

function projectionColumns(scope: Scope, day: number, next?: EvidenceRow): ProjectionColumns {
  const projection = prefixProjection(scope, day, next);
  return {
    meetingDay: day,
    status: projection.status ?? "cleared",
    causalFrontier: projection.frontier,
    evidenceConflict: projection.conflict,
    evidenceOrderingUnknown: projection.orderingUnknown,
  };
}

function meetingDay(value: SeedRollCallEvidenceInput, total: number) {
  const captured = value.meetingDay;
  return captured != null && Number.isInteger(captured) && captured >= 0 && captured < total
    ? captured
    : total === 1
      ? 0
      : -1;
}

function latestRow(rows: readonly EvidenceRow[]): EvidenceRow | undefined {
  return rows.reduce<EvidenceRow | undefined>(
    (latest, row) => (!latest || row.seq > latest.seq ? row : latest),
    undefined,
  );
}

type EventInsert = typeof rollCallEventsBothSubjects.$inferInsert;
type StoredEvent = typeof rollCallEventsBothSubjects.$inferSelect;
type AuthoredEvent = SeedRollCallEvidenceInput & { seq: number };
type Scopes = Map<string, Scope>;
type DayTotals = ReadonlyMap<string, number>;

function distinctTrips(events: readonly SeedRollCallEvidenceInput[]) {
  return [
    ...new Map(
      events.map((value) => [JSON.stringify([value.shopId, value.tripId]), value]),
    ).values(),
  ];
}

// A stable trip lock order also covers arrays spanning several departures.
async function lockTrips(
  tx: DbExecutor,
  tripSubjects: readonly SeedRollCallEvidenceInput[],
): Promise<Set<string>> {
  const lockedTrips = await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        or(
          ...tripSubjects.map((value) =>
            and(eq(tripsWithDeleted.shopId, value.shopId), eq(tripsWithDeleted.id, value.tripId)),
          ),
        ),
      ),
    )
    .orderBy(asc(tripsWithDeleted.id))
    .for("no key update");
  return new Set(lockedTrips.map((row) => row.id));
}

async function meetingDayTotals(
  tx: DbExecutor,
  tripSubjects: readonly SeedRollCallEvidenceInput[],
): Promise<DayTotals> {
  const dayCounts = await tx
    .select({ tripId: tripScheduleDays.tripId, n: count() })
    .from(tripScheduleDays)
    .where(
      inArray(
        tripScheduleDays.tripId,
        tripSubjects.map((value) => value.tripId),
      ),
    )
    .groupBy(tripScheduleDays.tripId);
  return new Map(dayCounts.map((row) => [row.tripId, Math.max(row.n, 1)]));
}

function emptyScopes(events: readonly SeedRollCallEvidenceInput[], totals: DayTotals): Scopes {
  const scopes = new Map<string, Scope>();
  for (const value of events) {
    const subject = subjectOf(value);
    if (subject)
      scopes.set(scopeKey(subject), {
        subject,
        rows: [],
        fallbackDay: (totals.get(value.tripId) ?? 1) === 1 ? 0 : -1,
      });
  }
  return scopes;
}

async function loadExistingEvidence(tx: DbExecutor, scopes: Scopes) {
  const existing =
    scopes.size === 0
      ? []
      : await tx
          .select()
          .from(rollCallEventsBothSubjects)
          .where(or(...[...scopes.values()].map(({ subject }) => scopeWhere(subject))))
          .orderBy(...oldestMarkFirst(rollCallEventsBothSubjects));
  const preExistingScopes = new Set<string>();
  let hasUnmappedExistingEvidence = false;
  for (const row of existing) {
    const subject = subjectOf(row);
    if (subject) {
      const key = scopeKey(subject);
      preExistingScopes.add(key);
      const scope = scopes.get(key);
      if (scope) scope.rows.push(row);
      else hasUnmappedExistingEvidence = true;
    } else hasUnmappedExistingEvidence = true;
  }
  return { preExistingScopes, hasUnmappedExistingEvidence };
}

// Reserve the database's actual default values, in input-auto order.
// Explicit seq does not advance a PostgreSQL sequence: a later default
// can be lower than an existing explicit value. Neither max+1 nor append
// order reproduces scalar projection revisions. Like any nextval, a failed
// transaction can leave ordinary gaps; those gaps prove no observation.
async function reserveSequence(
  tx: DbExecutor,
  events: readonly SeedRollCallEvidenceInput[],
): Promise<AuthoredEvent[]> {
  const automatic = events.filter((value) => value.seq === undefined).length;
  const reserved =
    automatic === 0
      ? []
      : (
          await tx.execute<{ seq: string | number }>(sql`
      select nextval(pg_get_serial_sequence('roll_call_events', 'seq')) as seq
      from generate_series(1, ${automatic}) as reservation(position)
      order by position
    `)
        ).rows;
  let cursor = 0;
  return events.map((value) =>
    value.seq === undefined
      ? { ...value, seq: Number(mustExist(reserved[cursor++], "a reserved sequence number").seq) }
      : { ...value, seq: value.seq },
  );
}

function hasRevisionTies(
  scopes: Scopes,
  authored: readonly AuthoredEvent[],
  totals: DayTotals,
): boolean {
  const seen = new Map<string, Set<string>>();
  let ties = false;
  for (const [key, scope] of scopes) {
    const revisions = new Set<string>();
    for (const row of scope.rows) {
      const revision = JSON.stringify([row.meetingDay ?? scope.fallbackDay, row.seq]);
      if (revisions.has(revision)) ties = true;
      revisions.add(revision);
    }
    seen.set(key, revisions);
  }
  for (const value of authored) {
    const subject = subjectOf(value);
    if (!subject) continue;
    const revisions = seen.get(scopeKey(subject));
    const revision = JSON.stringify([meetingDay(value, totals.get(value.tripId) ?? 1), value.seq]);
    if (revisions?.has(revision)) ties = true;
    revisions?.add(revision);
  }
  return ties;
}

function refuseEarlyWithdrawal(
  value: AuthoredEvent,
  id: string,
  authoredIds: ReadonlySet<string>,
  events: readonly SeedRollCallEvidenceInput[],
): void {
  if (
    value.retractsEventId !== id &&
    value.retractsEventId &&
    !authoredIds.has(value.retractsEventId) &&
    events.some((later) => later.id === value.retractsEventId)
  ) {
    // A scalar INSERT's immediate FK refuses a withdrawal of a future
    // authored row. A multi-row INSERT must not accidentally legalize it.
    throw new Error("seedRollCallEvidence: withdrawal precedes its target");
  }
}

function invalidSubjectInsert(value: AuthoredEvent, id: string): EventInsert & { id: string } {
  // Deliberately invalid fixtures must still fail the real SQL constraint.
  return {
    ...value,
    subjectKind: value.subjectKind ?? "seat",
    id,
    statementStatus: value.status,
    causalFrontier: [canonicalRollCallEvidenceId({ id, clientEventId: value.clientEventId })],
  };
}

function observation(
  value: AuthoredEvent,
  scope: Scope,
  day: number,
  observesPrevious: boolean,
): { observed: string[] | undefined; retractsEventId: string | undefined } {
  let observed = value.observedEvidenceIds ?? undefined;
  let retractsEventId = value.retractsEventId ?? undefined;
  if (observed === undefined && observesPrevious) {
    const previous = latestRow(scope.rows.filter((row) => row.meetingDay === day));
    observed = previous ? prefixProjection(scope, day).frontier : [];
    if (
      value.status === "cleared" &&
      !retractsEventId &&
      previous &&
      observed.length === 1 &&
      observed.includes(canonicalRollCallEvidenceId(previous))
    )
      retractsEventId = previous.id;
  }
  return { observed, retractsEventId };
}

function projectEvent(
  value: AuthoredEvent,
  id: string,
  scope: Scope,
  day: number,
  observesPrevious: boolean,
) {
  const { observed, retractsEventId } = observation(value, scope, day, observesPrevious);
  const next: EvidenceRow = {
    id,
    clientEventId: value.clientEventId ?? null,
    statementStatus: value.status,
    meetingDay: day,
    observedEvidenceIds: observed ?? null,
    reconcilesEvidence: value.reconcilesEvidence ?? false,
    retractsEventId: retractsEventId ?? null,
    seq: value.seq,
  };
  const projection = projectionColumns(scope, day, next);
  const inserted = {
    ...value,
    subjectKind: value.subjectKind ?? "seat",
    id,
    ...projection,
    statementStatus: value.status,
    captureContext: {
      occurredAt: value.occurredAt.toISOString(),
      meetingDay: value.meetingDay ?? undefined,
      retractsEventId,
    },
    retractsEventId: retractsEventId ?? null,
    observedEvidenceIds: observed ?? null,
  };
  return { next, projection, inserted };
}

// Scalar refresh revises every day's latest row at EACH prefix. A later
// mark can retire one of those rows, preserving its intermediate result
// in history. A final-only refresh would silently rewrite that history.
function reviseLatestByDay(
  scope: Scope,
  pending: ReadonlyMap<string, EventInsert>,
  existingRevisions: ExistingRevisions,
): void {
  const latestByDay = new Map<number, EvidenceRow>();
  for (const row of scope.rows) {
    const groupDay = row.meetingDay ?? scope.fallbackDay;
    const previous = latestByDay.get(groupDay);
    if (!previous || row.seq > previous.seq) latestByDay.set(groupDay, row);
  }
  for (const [groupDay, latest] of latestByDay) {
    const revised = projectionColumns(scope, groupDay);
    const queued = pending.get(latest.id);
    if (queued) Object.assign(queued, revised);
    else existingRevisions.set(latest.id, { subject: scope.subject, projection: revised });
    latest.meetingDay = groupDay;
  }
}

type ExistingRevisions = Map<
  string,
  { subject: RollCallCausalSubject; projection: ProjectionColumns }
>;

function projectAuthored(
  events: readonly SeedRollCallEvidenceInput[],
  authored: readonly AuthoredEvent[],
  scopes: Scopes,
  totals: DayTotals,
  observesPrevious: boolean,
) {
  const values: (EventInsert & { id: string })[] = [];
  const pending = new Map<string, EventInsert>();
  const returnedProjection = new Map<string, ProjectionColumns>();
  const existingRevisions: ExistingRevisions = new Map();
  const authoredIds = new Set<string>();
  for (const value of authored) {
    const id = value.id ?? crypto.randomUUID();
    refuseEarlyWithdrawal(value, id, authoredIds, events);
    authoredIds.add(id);
    const subject = subjectOf(value);
    if (!subject) {
      values.push(invalidSubjectInsert(value, id));
      continue;
    }
    const scope = scopes.get(scopeKey(subject));
    if (!scope) throw new Error("seedRollCallEvidence: scope missing");
    const day = meetingDay(value, totals.get(value.tripId) ?? 1);
    const { next, projection, inserted } = projectEvent(value, id, scope, day, observesPrevious);
    values.push(inserted);
    pending.set(id, inserted);
    returnedProjection.set(id, projection);
    scope.rows.push(next);
    reviseLatestByDay(scope, pending, existingRevisions);
  }
  return { values, returnedProjection, existingRevisions };
}

async function refreshTouchedScopes(
  tx: DbExecutor,
  scopes: Scopes,
  lockedTripIds: ReadonlySet<string>,
  existing: Awaited<ReturnType<typeof loadExistingEvidence>>,
): Promise<void> {
  const { preExistingScopes, hasUnmappedExistingEvidence } = existing;
  for (const [key, { subject }] of scopes) {
    // An initially empty, locked scope contains only these fully projected
    // INSERT values, including every prefix's latest-per-day revision. A SQL
    // refresh would only repeat that fold and rewrite the same new rows.
    // Existing evidence keeps the unchanged SQL refresh and revision path.
    // An author fixture naming no live lock target retains the old path.
    // SQL UUID equality can match evidence whose returned identity does not
    // map to an authored key. Such a result cannot prove any scope fresh.
    if (
      hasUnmappedExistingEvidence ||
      preExistingScopes.has(key) ||
      !lockedTripIds.has(subject.tripId)
    )
      await refreshCausalRollCall(tx, subject);
  }
}

/**
 * Array authorship keeps the scalar author's prefix order, not capture-clock
 * order. Read/lock the scopes once, INSERT only fully projected rows in a batch,
 * then retain SQL refresh for existing evidence or scopes not proven fresh.
 * Live crew taps never use this fixture-only path.
 */
export async function seedRollCallEvidenceBatch(
  db: DbExecutor,
  events: readonly SeedRollCallEvidenceInput[],
  options: { observesPrevious: boolean },
  authorScalar: (tx: DbExecutor, value: SeedRollCallEvidenceInput) => Promise<StoredEvent[]>,
): Promise<StoredEvent[]> {
  if (events.length === 0) return [];
  return db.transaction(async (tx) => {
    const tripSubjects = distinctTrips(events);
    const lockedTripIds = await lockTrips(tx, tripSubjects);
    const totals = await meetingDayTotals(tx, tripSubjects);
    const scopes = emptyScopes(events, totals);
    const existing = await loadExistingEvidence(tx, scopes);
    const authored = await reserveSequence(tx, events);
    if (hasRevisionTies(scopes, authored, totals)) {
      // seq is not unique. Let the scalar SQL path retain its own tie choice
      // instead of inventing a tie-breaker in a batch optimization.
      const written: StoredEvent[] = [];
      for (const value of authored) written.push(...(await authorScalar(tx, value)));
      return written;
    }

    const { values, returnedProjection, existingRevisions } = projectAuthored(
      events,
      authored,
      scopes,
      totals,
      options.observesPrevious,
    );
    const written = await tx.insert(rollCallEventsBothSubjects).values(values).returning();
    // Only derived columns of pre-existing rows that scalar prefix refreshes
    // touched. Original intent, actor, note and raw capture time stay immutable.
    for (const [id, revision] of existingRevisions) {
      await tx
        .update(rollCallEventsBothSubjects)
        .set(revision.projection)
        .where(and(scopeWhere(revision.subject), eq(rollCallEventsBothSubjects.id, id)));
    }
    await refreshTouchedScopes(tx, scopes, lockedTripIds, existing);
    // Preserve authored return order without relying on SQL RETURNING order.
    const byId = new Map(written.map((row) => [row.id, row]));
    return values.map((value) => {
      const row = byId.get(value.id);
      if (!row) throw new Error("seedRollCallEvidence: insert returned no row");
      // Scalar authors return INSERT's prefix projection, before refresh;
      // stored rows can legitimately carry a later prefix revision above.
      return { ...row, ...returnedProjection.get(row.id) };
    });
  });
}
