/** One dive as the shop published it. `siteName` is null for a blank leg. */
export type PlannedDive = { diveNumber: number; siteName: string | null };

/**
 * One dive as it was written down afterwards. `siteName` is null when the
 * record named no site — an omission, never a difference.
 */
export type LivedDive = { diveNumber: number; siteName: string | null };

export type DiveRecordComparison = {
  actualSiteNames: string[];
  plannedSiteNames: string[];
};

/** Names in dive order, first mention wins, blanks dropped. */
function siteNamesInOrder(dives: readonly { diveNumber: number; siteName: string | null }[]) {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const dive of [...dives].sort((a, b) => a.diveNumber - b.diveNumber)) {
    if (!dive.siteName || seen.has(dive.siteName)) continue;
    seen.add(dive.siteName);
    names.push(dive.siteName);
  }
  return names;
}

/**
 * Only a named planned site and a different named recorded site count. No
 * record, a record naming no site, or a blank planned leg is not a change.
 */
export function compareDiveRecord(
  planned: readonly PlannedDive[],
  lived: readonly LivedDive[],
): DiveRecordComparison | null {
  const livedByNumber = new Map(lived.map((dive) => [dive.diveNumber, dive]));
  const changed = planned.some((plan) => {
    if (!plan.siteName) return false;
    const record = livedByNumber.get(plan.diveNumber);
    if (!record?.siteName) return false;
    return record.siteName !== plan.siteName;
  });
  if (!changed) return null;
  return {
    actualSiteNames: siteNamesInOrder(lived),
    plannedSiteNames: siteNamesInOrder(planned),
  };
}
