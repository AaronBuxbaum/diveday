import { TRIP_CREW_ROLES, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { minorToMajor } from "@/lib/money/money";
import { buildCsv, type CsvValue } from "@/lib/records/export";
import { cachedCollator } from "@/lib/time/intl-cache";

/**
 * **The crew sheet a bookkeeper reads** (N-43): per crew member, for one month, what they worked,
 * whom they taught and certified, and their share of the tips. Reports' Crew month table shows the
 * same rows.
 *
 * **It is not payroll, and nothing here may imply otherwise**: no pay rate, no total owed, no
 * deduction. It is display arithmetic over facts the shop already recorded.
 */

/** One person on one departure, as the month's assignments record it. */
export type CrewSheetAssignment = {
  tripId: string;
  personId: string;
  personName: string;
  /** The job on this sailing; null is "not specified" (ADR 20260803-per-trip-crew-role). */
  tripRole: TripCrewRole | null;
  /**
   * How long that departure ran, in minutes. The reader sums the trip's own
   * scheduled days when it has them, so a three-day course is three working
   * days rather than seventy-two hours.
   */
  minutes: number;
  /** The shop-local calendar days it ran on. */
  days: readonly string[];
  /** `course:student` for each student this person taught there; empty when they were not the instructor. */
  taught: readonly string[];
};

/** Students one person issued a card to in the month, whether or not they were on a crew list. */
export type CrewSheetCertified = { personId: string; personName: string; students: number };

/** Paid tips settled against one departure, in the shop's minor units. */
export type CrewSheetTripTips = { tripId: string; amountCents: number };

/** One line of the sheet. `personId` null is the unassigned-tips remainder. */
export type CrewSheetRow = {
  personId: string | null;
  personName: string | null;
  /** Distinct jobs across the month, in `TRIP_CREW_ROLES` order. */
  roles: TripCrewRole[];
  /** True when at least one assignment named no job at all. */
  roleUnspecified: boolean;
  departures: number;
  /** Distinct days worked, so two boats in one day is one day. */
  days: number;
  minutes: number;
  /** Distinct students, once per course however many sessions it ran. */
  studentsTaught: number;
  studentsCertified: number;
  tipsCents: number;
};

/**
 * Split one departure's tips across the people who worked it.
 *
 * Equal shares, and **exact**: the remainder cents go one each to the first
 * few crew in a stable order rather than being dropped, so the column always
 * sums back to the month's tip total. A departure with tips and nobody
 * assigned keeps them — see {@link assembleCrewSheet}, which files them under
 * the unassigned row instead of letting them disappear.
 *
 * Stable order is by `personId`, not by name: two crew members can share a
 * name, and the sheet must produce the same numbers on every run.
 */
export function splitTipsEqually(
  amountCents: number,
  personIds: readonly string[],
): Map<string, number> {
  const split = new Map<string, number>();
  if (personIds.length === 0 || amountCents <= 0) return split;
  const ordered = [...personIds].sort();
  const share = Math.floor(amountCents / ordered.length);
  let remainder = amountCents - share * ordered.length;
  for (const personId of ordered) {
    split.set(personId, share + (remainder > 0 ? 1 : 0));
    if (remainder > 0) remainder -= 1;
  }
  return split;
}

const emptyRow: Omit<CrewSheetRow, "roles"> = {
  personId: null,
  personName: null,
  roleUnspecified: false,
  departures: 0,
  days: 0,
  minutes: 0,
  studentsTaught: 0,
  studentsCertified: 0,
  tipsCents: 0,
};

function sizeAfterAdding(
  sets: Map<string, Set<string>>,
  personId: string,
  values: readonly string[],
) {
  const set = sets.get(personId) ?? new Set<string>();
  for (const value of values) set.add(value);
  sets.set(personId, set);
  return set.size;
}

/**
 * The month's rows, in the order the sheet prints them: crew by name, then the
 * unassigned remainder if there is one.
 *
 * A person appears once however many departures they worked; a departure with
 * more than one job for the same person cannot exist (the assignment table is
 * keyed on trip + person), but a person doing different jobs across the month
 * carries all of them.
 */
export function assembleCrewSheet(input: {
  assignments: readonly CrewSheetAssignment[];
  tips: readonly CrewSheetTripTips[];
  certified: readonly CrewSheetCertified[];
  locale?: string;
}): CrewSheetRow[] {
  const crewByTrip = new Map<string, string[]>();
  for (const assignment of input.assignments) {
    const crew = crewByTrip.get(assignment.tripId);
    if (crew) crew.push(assignment.personId);
    else crewByTrip.set(assignment.tripId, [assignment.personId]);
  }

  const tipsByPerson = new Map<string, number>();
  let unassignedTipsCents = 0;
  for (const { tripId, amountCents } of input.tips) {
    if (amountCents <= 0) continue;
    const crew = crewByTrip.get(tripId) ?? [];
    if (crew.length === 0) {
      // Nobody was on the crew list for a departure that earned a tip. The
      // money is real and stays on the sheet under its own line: a sheet whose
      // tips column silently fails to add up to the month's tips is worse than
      // one that says "these belong to a boat with no crew recorded".
      unassignedTipsCents += amountCents;
      continue;
    }
    for (const [personId, cents] of splitTipsEqually(amountCents, crew)) {
      tipsByPerson.set(personId, (tipsByPerson.get(personId) ?? 0) + cents);
    }
  }

  const byPerson = new Map<string, CrewSheetRow>();
  const rowFor = (personId: string, personName: string): CrewSheetRow => {
    const known = byPerson.get(personId);
    if (known) return known;
    const row: CrewSheetRow = {
      ...emptyRow,
      personId,
      personName,
      roles: [],
      tipsCents: tipsByPerson.get(personId) ?? 0,
    };
    byPerson.set(personId, row);
    return row;
  };
  const days = new Map<string, Set<string>>();
  const taught = new Map<string, Set<string>>();
  for (const assignment of input.assignments) {
    const row = rowFor(assignment.personId, assignment.personName);
    row.departures += 1;
    row.minutes += assignment.minutes;
    row.days = sizeAfterAdding(days, assignment.personId, assignment.days);
    row.studentsTaught = sizeAfterAdding(taught, assignment.personId, assignment.taught);
    if (assignment.tripRole === null) row.roleUnspecified = true;
    else if (!row.roles.includes(assignment.tripRole)) row.roles.push(assignment.tripRole);
  }

  for (const { personId, personName, students } of input.certified) {
    rowFor(personId, personName).studentsCertified = students;
  }

  const collator = cachedCollator(input.locale ?? "en-US");
  const rows = [...byPerson.values()].sort((a, b) =>
    collator.compare(a.personName ?? "", b.personName ?? ""),
  );
  for (const row of rows) {
    row.roles.sort((a, b) => TRIP_CREW_ROLES.indexOf(a) - TRIP_CREW_ROLES.indexOf(b));
  }

  if (unassignedTipsCents > 0) {
    rows.push({ ...emptyRow, roles: [], tipsCents: unassignedTipsCents });
  }
  return rows;
}

/** One translated word per column, in the order the sheet prints them. */
export type CrewSheetHeader = readonly [
  person: string,
  roles: string,
  departures: string,
  days: string,
  hours: string,
  taught: string,
  certified: string,
  tips: string,
  currency: string,
];

/** Hours to two decimals — a plain number a spreadsheet adds up, never a duration string. */
export function hoursFromMinutes(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}

/**
 * The sheet as RFC-4180 CSV.
 *
 * Every word a person reads arrives as a parameter, translated by the caller:
 * the header row is copy, and a bookkeeper in Cozumel opens this file in the
 * language their shop reads DiveDay in. The numbers are not: hours and tips
 * are plain decimals in a fixed format so the destination spreadsheet adds
 * them up rather than parsing a localized string, and the currency is its own
 * column rather than a symbol glued to the amount.
 */
export function buildCrewSheetCsv(input: {
  rows: readonly CrewSheetRow[];
  currency: string;
  header: CrewSheetHeader;
  /** The words for each job, and for an assignment that named none. */
  roleLabels: Record<TripCrewRole, string>;
  roleUnspecifiedLabel: string;
  /** The name the unassigned-tips row carries. */
  unassignedLabel: string;
  /** Joins two or more job names in the reader's language. */
  joinRoles: (roles: string[]) => string;
}): string {
  const body: CsvValue[][] = input.rows.map((row) => {
    const roleWords = row.roles.map((role) => input.roleLabels[role]);
    if (row.roleUnspecified) roleWords.push(input.roleUnspecifiedLabel);
    return [
      row.personName ?? input.unassignedLabel,
      roleWords.length > 0 ? input.joinRoles(roleWords) : "",
      row.departures,
      row.days,
      hoursFromMinutes(row.minutes),
      row.studentsTaught,
      row.studentsCertified,
      minorToMajor(row.tipsCents, input.currency),
      input.currency.toUpperCase(),
    ];
  });
  return buildCsv([...input.header], body);
}

/**
 * `crew-sheet-<slug>-<YYYY-MM>.csv`. Deliberately not localized: a filename
 * travels through mail clients, file systems and a bookkeeper's folder, and
 * the month key is the one part of it anybody sorts by.
 */
export function crewSheetFileName(shopSlug: string, monthKey: string): string {
  return `crew-sheet-${shopSlug}-${monthKey}.csv`;
}
