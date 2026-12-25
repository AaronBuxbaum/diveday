import type { rollCallEventsBothSubjects } from "@/db/schema";
import {
  effectiveRollCallKey,
  projectEffectiveRollCalls,
} from "@/lib/boarding/effective-roll-call";
import {
  canonicalRollCallEvidenceId,
  causalScopeAllowsObservation,
  type RollCallEvidence,
} from "@/lib/boarding/roll-call-causality";

export type CausalEvent = typeof rollCallEventsBothSubjects.$inferSelect;

/** Recompute each subject/checkpoint/day once from its original statements. */
function projectCausalEvents(
  rows: readonly CausalEvent[],
  fallbackDayFor: (row: CausalEvent) => number,
  isEligible: (row: CausalEvent) => boolean,
) {
  const scopes = new Map<string, CausalEvent[]>();
  for (const row of rows) {
    if (!isEligible(row)) continue;
    const key = JSON.stringify([
      row.shopId,
      row.tripId,
      row.subjectKind,
      row.bookingId,
      row.crewPersonId,
      row.checkpoint,
    ]);
    const scope = scopes.get(key) ?? [];
    scope.push(row);
    scopes.set(key, scope);
  }
  const projected = new Map<string, CausalEvent>();
  for (const scope of scopes.values()) {
    const first = scope[0];
    if (!first) continue;
    const fallbackDay = fallbackDayFor(first);
    const evidence = scopedCausalEvidence(scope, first.checkpoint, fallbackDay);
    const projections = projectEffectiveRollCalls(
      evidence.map((item, index) => {
        const row = scope[index];
        if (!row) throw new Error("roll-call evidence row missing");
        return {
          ...item,
          subject: "current",
          checkpoint: first.checkpoint,
          day: row.meetingDay ?? fallbackDay,
        };
      }),
      () => true,
    );
    const latest = new Map<number, CausalEvent>();
    for (const row of scope) {
      const day = row.meetingDay ?? fallbackDay;
      if ((latest.get(day)?.seq ?? -1) < row.seq) latest.set(day, row);
    }
    for (const [day, row] of latest) {
      const projection = projections.get(effectiveRollCallKey("current", first.checkpoint, day));
      if (!projection) throw new Error("roll-call projection missing");
      projected.set(row.id, {
        ...row,
        status: projection.status ?? "cleared",
        causalFrontier: projection.frontier,
        evidenceConflict: projection.conflict,
        evidenceOrderingUnknown: projection.orderingUnknown,
      });
    }
  }
  return projected;
}

/** Keep only eligible rows, replacing each day's latest row with the effective fold. */
export function effectiveCausalRows<T extends { event: CausalEvent; day: number }>(
  rows: readonly T[],
  isEligible: (event: CausalEvent) => boolean,
): T[] {
  const eligible = rows.filter(({ event }) => isEligible(event));
  const fallbackDays = new Map(
    eligible
      .filter(({ event }) => event.meetingDay === null)
      .map(({ event, day }) => [event.tripId, day]),
  );
  const projections = projectCausalEvents(
    eligible.map(({ event }) => event),
    (event) => fallbackDays.get(event.tripId) ?? 0,
    () => true,
  );
  return eligible.map((row) => ({ ...row, event: projections.get(row.event.id) ?? row.event }));
}

/** Validate resolved references against tenant/subject/checkpoint-scoped rows and explicit days.
 * Unknown queued identities remain immutable references until their evidence arrives.
 */
export function scopedCausalEvidence(
  rows: readonly Pick<
    typeof rollCallEventsBothSubjects.$inferSelect,
    | "id"
    | "clientEventId"
    | "status"
    | "statementStatus"
    | "observedEvidenceIds"
    | "reconcilesEvidence"
    | "retractsEventId"
    | "meetingDay"
  >[],
  checkpoint: string,
  fallbackDay = -1,
): RollCallEvidence[] {
  const known = new Map(rows.map((row) => [canonicalRollCallEvidenceId(row), row]));
  const canonical = new Map(rows.map((row) => [row.id, canonicalRollCallEvidenceId(row)]));
  return rows.map((row) => ({
    id: canonicalRollCallEvidenceId(row),
    status: row.statementStatus ?? row.status,
    observed: row.observedEvidenceIds?.filter((id) => {
      const target = known.get(id);
      return (
        !target ||
        causalScopeAllowsObservation(
          row.meetingDay ?? fallbackDay,
          target.meetingDay ?? fallbackDay,
          target.statementStatus ?? target.status,
          checkpoint,
          row.reconcilesEvidence,
        )
      );
    }),
    reconciles: row.reconcilesEvidence,
    retracts: row.retractsEventId ? canonical.get(row.retractsEventId) : undefined,
  }));
}
