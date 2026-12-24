/**
 * Every column that references `people`, and what merge, erasure, export and the reap do with it, read off the
 * `people` facts beside each table (`src/db/schema/facts/`). A person column without a fate does not compile.
 * `kind`: `subject` (the row is about them), `actor` (who did it: shop evidence), `crew`, `login`.
 * `merge`: `move` (repoint; `singleton` keeps one row so no 23505), `refuse` (a staff record), `leave` (`why`;
 * attribution and event-trail subjects record what was true then), `delete` (a sealed retry's authority never moves).
 * `erase` (`anonymizeDiver`): `delete` (subject only, run from here by `erasedPersonRowDeletes`), `scrub`/`null` by
 * the sweep `eraseIn` names, or `keep`; `erasure-registry.test.ts` holds every fate. Free text is out of scope.
 * `export` (ADR 20260824-diver-record-export): `own` (subject or crew only) or `withheld` with `exportWhy`;
 * `diverOwnRows` refuses any other read by person id, booking-keyed reads state their fate in
 * {@link BOOKING_EXPORT_READS}, and `own` is row-level (staff free text is withheld per column in `./export/shared-files`).
 * The reap: every table here is in the shop `delete-path-coverage.test.ts` accounts for.
 *
 * `gear_reservations` moves because a bookingless counter rental left behind would hang its unit on a removed
 * record. `people.merged_into_person_id`: the sweep finds the shells through the pointer (`mergedIntoChain`, read
 * once for the whole erasure) and scrubs them by id; the pointer itself stays.
 */

import { getColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { TABLE_FACTS } from "@/db/schema/facts";
import type { PersonRowsOf } from "@/db/schema/facts/table-facts";

type PersonColumnKind = "subject" | "actor" | "crew" | "login";
type PersonColumnMerge = "move" | "refuse" | "leave" | "delete";
export type PersonColumnErase = "delete" | "scrub" | "null" | "keep";
export type PersonColumnExport = "own" | "withheld";

export type PersonColumn = {
  table: string;
  column: string;
  kind: PersonColumnKind;
  merge: PersonColumnMerge;
  /** Required for `leave` and `delete`: the reason the merge does not move it. */
  why?: string;
  /** `move` only: one row per person, so the survivor's wins before the repoint. */
  singleton?: true;
  /** `refuse` only: the table has no `shop_id`, so the check is by person alone. */
  withoutShop?: true;
  /** What erasing the person this column names does to the row; `keep` when absent on an `actor`. */
  erase?: PersonColumnErase;
  /** The `anonymize.ts` sweep that does it. Absent on a plain `delete`, which the registry runs. */
  eraseIn?: string;
  /** The column the sweep reaches these rows by, when it is not this one (a login by its account). */
  eraseBy?: string;
  /** `keep` only, when the table's entry in the erasure keep-list does not already say why. */
  eraseWhy?: string;
  /** What the diver's own bundle does with the rows this column names them on; `withheld` when absent off a `subject`. */
  export?: PersonColumnExport;
  /** `withheld` on a `subject`: why the diver's own bundle leaves these rows out. */
  exportWhy?: string;
};

type Row = PersonRowsOf<typeof schema, typeof TABLE_FACTS>;

type StatedFate = Omit<PersonColumn, "table" | "column">;

function personRows(): Row[];
function personRows(): PersonColumn[] {
  const exported = new Map<string, unknown>(Object.entries(schema));
  return Object.entries(TABLE_FACTS).flatMap(([identifier, facts]) => {
    if (!("people" in facts)) return [];
    const table = exported.get(identifier);
    if (!is(table, PgTable)) throw new Error(`person-columns: ${identifier} is not a table`);
    const columns = getColumns(table);
    const named = (key: string) => {
      const column = columns[key];
      if (!column) throw new Error(`person-columns: ${identifier}.${key} is not a column`);
      return column.name;
    };
    return Object.entries<StatedFate>(facts.people).map(([key, fate]) => ({
      ...fate,
      ...(fate.eraseBy ? { eraseBy: named(fate.eraseBy) } : {}),
      table: getTableName(table),
      column: named(key),
    }));
  });
}

const rows = personRows();

/** The registry, in the order the merge and the erasure walk it. */
export const PERSON_COLUMNS: readonly PersonColumn[] = rows;

export type MovedPersonTable = Extract<Row, { merge: "move" }>["table"];
export type RefusedPersonTable = Extract<Row, { merge: "refuse"; withoutShop?: never }>["table"];
export type RefusedPersonOnlyTable = Extract<Row, { withoutShop: true }>["table"];
export type SingletonPersonTable = Extract<Row, { singleton: true }>["table"];

/** The tables whose bare `person_id` the merge repoints, in order. */
export function movedPersonTables(): MovedPersonTable[] {
  return rows.filter((row) => row.merge === "move").map((row) => row.table);
}

/** One-row-per-person tables among them. */
export function singletonPersonTables(): SingletonPersonTable[] {
  return rows.filter((row) => "singleton" in row).map((row) => row.table);
}

/** Staff tables scoped by shop whose rows on either side refuse the merge. */
export function refusedPersonTables(): { table: RefusedPersonTable; column: string }[] {
  return rows.flatMap((row) =>
    row.merge === "refuse" && !("withoutShop" in row)
      ? [{ table: row.table, column: row.column }]
      : [],
  );
}

/** Staff tables with no `shop_id` whose rows on either side refuse the merge. */
export function refusedPersonOnlyTables(): RefusedPersonOnlyTable[] {
  return rows.filter((row) => "withoutShop" in row).map((row) => row.table);
}

/** What erasing the person a row's column names does to it. */
export function eraseFate(row: PersonColumn): PersonColumnErase {
  if (row.erase) return row.erase;
  if (row.kind === "actor") return "keep";
  throw new Error(`person-columns: ${personColumnKey(row)} states no erase fate`);
}

/** The erasure's plain deletes, straight from this registry. */
export function erasedPersonRowDeletes(): { table: string; column: string }[] {
  return PERSON_COLUMNS.filter((row) => eraseFate(row) === "delete" && !row.eraseIn).map((row) => {
    // Only a subject column: on an actor or crew column it would take rows about other people.
    if (row.kind !== "subject") {
      throw new Error(`person-columns: ${personColumnKey(row)} is a plain delete of a ${row.kind}`);
    }
    return { table: row.table, column: row.column };
  });
}

/** A column's export fate: subjects state it; others are `withheld` unless a `crew` column says `own`. */
export function exportFate(row: PersonColumn): PersonColumnExport {
  if (row.export === "own" && (row.kind === "actor" || row.kind === "login")) {
    throw new Error(`person-columns: ${personColumnKey(row)} calls a ${row.kind} column own`);
  }
  if (row.export) return row.export;
  if (row.kind === "subject") {
    throw new Error(`person-columns: ${personColumnKey(row)} states no export fate`);
  }
  return "withheld";
}

/** Throws unless the registry calls `table.column` the diver's own; `diverOwnRows` calls it before every person-id read. */
export function assertDiverExportColumn(table: string, column: string): void {
  const row = PERSON_COLUMNS.find((found) => found.table === table && found.column === column);
  if (!row) throw new Error(`export: ${table}.${column} has no registry row`);
  if (exportFate(row) !== "own") throw new Error(`export: ${table}.${column} is withheld`);
}

/** Booking-keyed reads in a diver's bundle, each with why; `export/registry.test.ts` and `readScoped` enforce it. */
export const BOOKING_EXPORT_READS: Readonly<Record<string, string>> = {
  recap_photos: "the photos the diver uploaded to their own recap",
  booking_payment_events: "the payment state of the diver's own seats",
  booking_checkout_bookings: "the checkouts that paid for the diver's own seats",
  notification_deliveries: "the messages sent to the diver about their own seats",
  booking_arrival_events: "when the diver's own seat was marked arrived at the dock",
  roll_call_events: "the boarding and head-count marks on the diver's own seats",
};

/** Throws unless {@link BOOKING_EXPORT_READS} states a fate for reading `table` by a diver's bookings. */
export function assertDiverBookingRead(table: string): void {
  if (!Object.hasOwn(BOOKING_EXPORT_READS, table)) {
    throw new Error(`export: ${table} has no booking-read fate`);
  }
}

/** `table.column` for every row, the key the guards and the docs use. */
export function personColumnKey(row: Pick<PersonColumn, "table" | "column">): string {
  return `${row.table}.${row.column}`;
}
