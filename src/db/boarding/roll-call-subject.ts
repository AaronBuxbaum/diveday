import type { SQL } from "drizzle-orm";
import { type AnyColumn, and, count, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import { rollCallEventsBothSubjects } from "@/db/schema";
import type { RollCallSubjectKind } from "@/lib/boarding/roll-call";
import { firstRow } from "@/lib/platform/must-exist";

/** `seatMarks`, `crewMarks`, `rollCallEventsBothSubjects` or an `alias()` of one. */
type MarksTable = { subjectKind: AnyColumn; bookingId: AnyColumn; crewPersonId: AnyColumn };

// The kind is written into the statement as a literal, not bound: the partial
// indexes are `where subject_kind = 'seat'` / `'crew'`, and a generic plan over
// a bound parameter cannot prove the predicate and would skip them.
export function markKindIs(table: MarksTable, kind: RollCallSubjectKind) {
  const column = table.subjectKind;
  return kind === "seat" ? sql`${column} = 'seat'` : sql`${column} = 'crew'`;
}

/**
 * A seat mark's booking, typed as present. `booking_id` is nullable on the
 * table because a crew row has none, and `roll_call_events_subject` makes it
 * present on every seat row: project it with this from `seatMarks`.
 */
export function markBookingId(table: MarksTable) {
  return sql`${table.bookingId}`.mapWith(asText);
}

/** A crew mark's person, typed as present: the crew half of {@link markBookingId}. */
export function markCrewPersonId(table: MarksTable) {
  return sql`${table.crewPersonId}`.mapWith(asText);
}

/**
 * The subject id of a whole row read from `seatMarks` or `crewMarks`.
 * Throws rather than inventing an id: a seat row with no booking, or a crew
 * row with no person, is a broken `roll_call_events_subject` check, and a
 * head count must never key somebody under the empty string.
 */
export function markSubjectId(row: {
  subjectKind: RollCallSubjectKind;
  bookingId: string | null;
  crewPersonId: string | null;
}): string {
  const id = row.subjectKind === "seat" ? row.bookingId : row.crewPersonId;
  if (id === null) throw new Error(`roll_call_events: a ${row.subjectKind} mark with no subject`);
  return id;
}

type SubjectColumns = {
  subjectKind: RollCallSubjectKind;
  bookingId: string | null;
  crewPersonId: string | null;
};

/** A whole row read without a subject filter, split into its two halves, each typed as present. */
export function splitRollCallRows<T extends SubjectColumns>(
  rows: readonly T[],
): {
  seats: (T & { subjectKind: "seat"; bookingId: string })[];
  crew: (T & { subjectKind: "crew"; crewPersonId: string })[];
} {
  const seats: (T & { subjectKind: "seat"; bookingId: string })[] = [];
  const crew: (T & { subjectKind: "crew"; crewPersonId: string })[] = [];
  for (const row of rows) {
    const subjectId = markSubjectId(row);
    if (row.subjectKind === "seat")
      seats.push({ ...row, subjectKind: "seat", bookingId: subjectId });
    else crew.push({ ...row, subjectKind: "crew", crewPersonId: subjectId });
  }
  return { seats, crew };
}

/** How many marks of one kind a shop holds: the export page's count for each half's file. */
export async function countRollCallMarks(
  db: DbExecutor,
  shopId: string,
  kind: RollCallSubjectKind,
  exclusion?: SQL,
): Promise<number> {
  const counted = await db
    .select({ n: count() })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        eq(rollCallEventsBothSubjects.subjectKind, kind),
        exclusion,
      ),
    );
  return firstRow(counted, "a count of roll-call marks").n;
}

/** One whole row read from `seatMarks`, typed with its booking present. */
export function asSeatMark<T extends SubjectColumns>(
  row: T,
): T & { subjectKind: "seat"; bookingId: string } {
  if (row.subjectKind !== "seat") throw new Error("roll_call_events: a crew mark read as a seat");
  return { ...row, subjectKind: "seat", bookingId: markSubjectId(row) };
}

/** One whole row read from `crewMarks`, typed with its person present. */
export function asCrewMark<T extends SubjectColumns>(
  row: T,
): T & { subjectKind: "crew"; crewPersonId: string } {
  if (row.subjectKind !== "crew") throw new Error("roll_call_events: a seat mark read as crew");
  return { ...row, subjectKind: "crew", crewPersonId: markSubjectId(row) };
}

/** The subject columns of a crew mark, for a writer to spread into its insert. */
export function crewSubject(personId: string) {
  return { subjectKind: "crew" as const, crewPersonId: personId };
}
