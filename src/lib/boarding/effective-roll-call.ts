import {
  foldRollCallEvidence,
  type RollCallEvidence,
  type RollCallProjection,
} from "./roll-call-causality";

/** The persisted projection is not the same thing as the original statement. */
export type EffectiveRollCallStatement = RollCallEvidence & {
  subject: string;
  checkpoint: string;
  day: number;
  statementStatus?: RollCallEvidence["status"] | null;
};

export function effectiveRollCallKey(subject: string, checkpoint: string, day: number): string {
  return JSON.stringify([subject, checkpoint, day]);
}

/** Remove ineligible nodes before the fold, so their edges cannot supersede eligible evidence. */
export function foldEffectiveRollCallEvidence<
  T extends RollCallEvidence & { statementStatus?: RollCallEvidence["status"] | null },
>(
  rows: readonly T[],
  checkpoint: string,
  isEligible: (row: T) => boolean,
  frontierEligible?: ReadonlySet<string>,
): RollCallProjection {
  const evidence = rows
    .filter(isEligible)
    .map((row) => ({ ...row, status: row.statementStatus ?? row.status }));
  return foldRollCallEvidence(evidence, checkpoint, frontierEligible);
}

/**
 * Project a batch after removing ineligible statements and their causal edges.
 * The caller supplies eligibility: this function does not authenticate a capture.
 * Unknown-day withdrawals remain candidates for every day, as in the existing fold.
 */
export function projectEffectiveRollCalls<T extends EffectiveRollCallStatement>(
  rows: readonly T[],
  isEligible: (row: T) => boolean,
): Map<string, RollCallProjection> {
  const scopes = new Map<string, { subject: string; checkpoint: string; rows: T[] }>();
  for (const row of rows) {
    if (!isEligible(row)) continue;
    const { subject, checkpoint } = row;
    const key = JSON.stringify([subject, checkpoint]);
    const scope = scopes.get(key) ?? { subject, checkpoint, rows: [] };
    scope.rows.push(row);
    scopes.set(key, scope);
  }
  const result = new Map<string, RollCallProjection>();
  for (const { subject, checkpoint, rows: scope } of scopes.values()) {
    const evidence = scope.map((row) => ({ ...row, status: row.statementStatus ?? row.status }));
    const unknownWithdrawals = evidence.filter((row) => row.day < 0 && row.status === "cleared");
    for (const day of new Set(evidence.map((row) => row.day))) {
      const eligible = new Set(
        [...evidence.filter((row) => row.day === day), ...unknownWithdrawals].map((row) => row.id),
      );
      result.set(
        effectiveRollCallKey(subject, checkpoint, day),
        foldEffectiveRollCallEvidence(evidence, checkpoint, () => true, eligible),
      );
    }
  }
  return result;
}
