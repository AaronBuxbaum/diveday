/**
 * **One reader for the Gear tab's numbers**: the summary line and "Assign all {n} proposed units"
 * read their counts here, from the same rows and the same picks, so the two can never say two
 * different things about one departure.
 */
export type AssignmentCounts = {
  assigned: number;
  needed: number;
  missing: number;
  proposed: number;
  diversWaiting: number;
};

export function assignmentCounts(
  rows: readonly { assigned: readonly unknown[]; wanted: readonly unknown[] }[],
  proposalPicks: readonly unknown[],
): AssignmentCounts {
  const assigned = rows.reduce((sum, row) => sum + row.assigned.length, 0);
  const missing = rows.reduce((sum, row) => sum + row.wanted.length, 0);
  return {
    assigned,
    needed: assigned + missing,
    missing,
    proposed: proposalPicks.length,
    diversWaiting: rows.filter((row) => row.wanted.length > 0).length,
  };
}
