import { and, count, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { rollCallEventsBothSubjects, tripScheduleDays } from "@/db/schema";
import { onShopTrip, type ShopTrip } from "@/db/trips/trip-of-shop";
import {
  effectiveRollCallKey,
  foldEffectiveRollCallEvidence,
  projectEffectiveRollCalls,
} from "@/lib/boarding/effective-roll-call";
import {
  canonicalRollCallEvidenceId,
  causalScopeAllowsObservation,
  type RollCallEvidence,
} from "@/lib/boarding/roll-call-causality";
import { type CausalEvent, scopedCausalEvidence } from "./roll-call-causal-evidence";
import { effectiveCausalRowsForDb } from "./roll-call-recount";
import { markKindIs } from "./roll-call-subject";

export type RollCallCausalSubject = {
  shopId: string;
  tripId: string;
  checkpoint: CausalEvent["checkpoint"];
} & ({ bookingId: string } | { personId: string });

/** Unknown historical meeting days are never reconstructed from a device clock. */
export async function causalMeetingDay(db: DbExecutor, trip: ShopTrip, captured?: number) {
  const [days] = await db
    .select({ n: count() })
    .from(tripScheduleDays)
    .where(onShopTrip(tripScheduleDays.tripId, trip));
  const total = Math.max(days?.n ?? 0, 1);
  return captured !== undefined && Number.isInteger(captured) && captured >= 0 && captured < total
    ? captured
    : total === 1
      ? 0
      : -1;
}

/**
 * Maintain only derived fields under the caller's existing trip lock. Original
 * intent, actor, notes and audit instants remain immutable. A sequence orders
 * projection revisions; it does not establish observation between statements.
 */
export async function refreshCausalRollCall(db: DbExecutor, subject: RollCallCausalSubject) {
  const loaded = await db
    .select()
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
  const fallbackDay = await causalMeetingDay(db, subject);
  const rows = (
    await effectiveCausalRowsForDb(
      db,
      loaded.map((event) => ({ event, day: event.meetingDay ?? fallbackDay })),
    )
  ).map(({ event }) => event);
  const evidence = scopedCausalEvidence(rows, subject.checkpoint, fallbackDay);
  const projections = projectEffectiveRollCalls(
    evidence.map((item, index) => {
      const row = rows[index];
      if (!row) throw new Error("roll-call evidence row missing");
      return {
        ...item,
        subject: "current",
        checkpoint: subject.checkpoint,
        day: row.meetingDay ?? fallbackDay,
      };
    }),
    () => true,
  );
  const groups = new Map<number, typeof rows>();
  for (const row of rows) {
    const day = row.meetingDay ?? fallbackDay;
    const group = groups.get(day) ?? [];
    group.push(row);
    groups.set(day, group);
  }
  for (const [day, group] of groups) {
    const latest = group.reduce((a, b) => (a.seq > b.seq ? a : b));
    const projection = projections.get(effectiveRollCallKey("current", subject.checkpoint, day));
    if (!projection) throw new Error("roll-call projection missing");
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        statementStatus: sql`coalesce(${rollCallEventsBothSubjects.statementStatus}, ${rollCallEventsBothSubjects.status})`,
        meetingDay: day,
      })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, subject.shopId),
          eq(rollCallEventsBothSubjects.id, latest.id),
          markKindIs(rollCallEventsBothSubjects, "bookingId" in subject ? "seat" : "crew"),
        ),
      );
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        status: projection.status ?? "cleared",
        causalFrontier: projection.frontier,
        evidenceConflict: projection.conflict,
        evidenceOrderingUnknown: projection.orderingUnknown,
      })
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, subject.shopId),
          eq(rollCallEventsBothSubjects.id, latest.id),
          markKindIs(rollCallEventsBothSubjects, "bookingId" in subject ? "seat" : "crew"),
        ),
      );
  }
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
  const loaded = await db
    .select()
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
  const fallbackDay = await causalMeetingDay(db, subject);
  const rows = (
    await effectiveCausalRowsForDb(
      db,
      loaded.map((event) => ({ event, day: event.meetingDay ?? fallbackDay })),
    )
  ).map(({ event }) => event);
  const target = rows.find(
    (row) =>
      row.id === input.retractsEventId?.toLowerCase() ||
      row.clientEventId === input.retractsClientEventId?.toLowerCase(),
  );
  if (
    !target ||
    (input.observedEvidenceIds !== undefined &&
      !input.observedEvidenceIds.includes(canonicalRollCallEvidenceId(target)))
  )
    return undefined;
  const observerDay = await causalMeetingDay(db, subject, input.meetingDay);
  const targetDay = target.meetingDay ?? fallbackDay;
  if (
    input.observedEvidenceIds !== undefined &&
    !causalScopeAllowsObservation(
      observerDay,
      targetDay,
      target.statementStatus ?? target.status,
      subject.checkpoint,
    )
  )
    return undefined;
  const ids = new Map(rows.map((row) => [row.id, canonicalRollCallEvidenceId(row)]));
  const projection = foldEffectiveRollCallEvidence(
    rows.map((row) => ({
      id: canonicalRollCallEvidenceId(row),
      status: row.statementStatus ?? row.status,
      observed: row.observedEvidenceIds ?? undefined,
      reconciles: row.reconcilesEvidence,
      retracts: row.retractsEventId ? ids.get(row.retractsEventId) : undefined,
    })),
    subject.checkpoint,
    () => true,
  );
  return projection.frontier.includes(canonicalRollCallEvidenceId(target)) ? target.id : undefined;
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
  const id = input.eventId ?? crypto.randomUUID();
  const identity = canonicalRollCallEvidenceId({ id, clientEventId: input.clientEventId });
  const day = await causalMeetingDay(db, subject, input.meetingDay);
  const fallbackDay = await causalMeetingDay(db, subject);
  const loaded = await db
    .select()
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
  const rows = (
    await effectiveCausalRowsForDb(
      db,
      loaded.map((event) => ({ event, day: event.meetingDay ?? fallbackDay })),
    )
  ).map(({ event }) => event);
  const known = new Map(rows.map((row) => [canonicalRollCallEvidenceId(row), row]));
  const raw = scopedCausalEvidence(rows, subject.checkpoint, fallbackDay);
  const target = rows.find((row) => row.id === input.retractsEventId);
  const next: RollCallEvidence = {
    id: identity,
    status: input.status,
    reconciles: input.reconcilesEvidence,
    observed: input.observedEvidenceIds?.filter((value) => {
      const earlier = known.get(value);
      return (
        !earlier ||
        causalScopeAllowsObservation(
          day,
          earlier.meetingDay ?? fallbackDay,
          earlier.statementStatus ?? earlier.status,
          subject.checkpoint,
          input.reconcilesEvidence,
        )
      );
    }),
    retracts: target ? canonicalRollCallEvidenceId(target) : undefined,
  };
  const projection = projectEffectiveRollCalls(
    [
      ...raw.map((item, index) => {
        const row = rows[index];
        if (!row) throw new Error("roll-call evidence row missing");
        return {
          ...item,
          subject: "current",
          checkpoint: subject.checkpoint,
          day: row.meetingDay ?? fallbackDay,
        };
      }),
      { ...next, subject: "current", checkpoint: subject.checkpoint, day },
    ],
    () => true,
  ).get(effectiveRollCallKey("current", subject.checkpoint, day));
  if (!projection) throw new Error("roll-call projection missing");
  return {
    id,
    meetingDay: day,
    status: projection.status ?? "cleared",
    causalFrontier: projection.frontier,
    evidenceConflict: projection.conflict,
    evidenceOrderingUnknown: projection.orderingUnknown,
  };
}
