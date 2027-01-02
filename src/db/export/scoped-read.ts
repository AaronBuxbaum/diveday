import {
  and,
  count,
  eq,
  getColumnTable,
  getTableName,
  inArray,
  type SQL,
  type Table,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { assertDiverBookingRead, assertDiverExportColumn } from "@/db/people/person-columns";
import {
  type DiverScopedExportTable,
  EXPORT_TABLES,
  type ExportTableKey,
  type ExportTableRead,
  type ExportTableRows,
} from "./tables";

type TableQuery<Rows> = {
  where(filter: SQL): { orderBy(...order: SQL[]): PromiseLike<Rows> };
};

const TABLE_QUERIES: {
  [K in ExportTableKey]: { everyRow(db: DbExecutor): TableQuery<ExportTableRows<K>> };
} = EXPORT_TABLES;

async function readWhere<K extends ExportTableKey>(
  db: DbExecutor,
  key: K,
  where: (scope: ExportTableRead["scope"]) => SQL | undefined,
): Promise<ExportTableRows<K>> {
  const { order, scope, records }: ExportTableRead = EXPORT_TABLES[key];
  const scoped = where(scope);
  const filter = scoped === undefined ? undefined : and(scoped, records);
  if (filter === undefined) {
    // Drizzle drops an undefined WHERE and reads every tenant's rows.
    throw new Error(`export: ${key} read without a tenant filter`);
  }
  return TABLE_QUERIES[key]
    .everyRow(db)
    .where(filter)
    .orderBy(...order);
}

/**
 * **Whose rows a bundle reads**: one shop's, or one diver's inside it.
 * A diver scope carries the diver's own bookings, read once by the loader, so
 * a table hanging off a seat is read by those seats and nothing wider.
 */
export type ExportScope =
  | { kind: "shop"; shopId: string }
  | { kind: "diver"; shopId: string; personId: string; bookingIds: readonly string[] };

export type ShopExportScope = Extract<ExportScope, { kind: "shop" }>;
export type DiverExportScope = Extract<ExportScope, { kind: "diver" }>;

function tableNameOf(column: AnyPgColumn): string {
  const table: Table = getColumnTable(column);
  return getTableName(table);
}

/**
 * **The one way a diver's own bundle reads by their person id**: `column =
 * personId`, once the person-column registry (`./person-columns`) calls
 * `column` theirs, and a throw otherwise. `readScoped` and every read the
 * loader writes out by hand (`./export`) go through it, so neither can widen a
 * diver's bundle past the registry. The registry governs reads by person id
 * only: a read by the diver's own booking ids is scoped by those ids and is
 * outside it.
 */
export function diverOwnRows(column: AnyPgColumn, personId: string): SQL {
  assertDiverExportColumn(tableNameOf(column), column.name);
  return eq(column, personId);
}

/**
 * **The one scoped read** both bundles go through: every row of one table
 * inside the scope, in the entry's order.
 *
 * A shop scope filters by the entry's `shopColumn`. A diver scope filters by
 * `shopColumn` *and* the entry's `personColumn`, or its `bookingColumn` against
 * the diver's bookings; an entry with neither cannot be read for a diver at
 * all, which the types refuse and the read throws on, so a diver scope can
 * never fall back to the whole shop. A diver with no bookings costs no query
 * for a booking-scoped table, since an empty `in ()` is not SQL.
 */
export function readScoped<K extends ExportTableKey>(
  db: DbExecutor,
  key: K,
  scope: ShopExportScope,
): Promise<ExportTableRows<K>>;
export function readScoped<K extends DiverScopedExportTable>(
  db: DbExecutor,
  key: K,
  scope: ExportScope,
): Promise<ExportTableRows<K>>;
export async function readScoped<K extends ExportTableKey>(
  db: DbExecutor,
  key: K,
  scope: ExportScope,
): Promise<ExportTableRows<K>> {
  if (scope.kind === "shop") {
    return readWhere(db, key, (columns) => eq(columns.shopColumn, scope.shopId));
  }
  const { scope: by }: ExportTableRead = EXPORT_TABLES[key];
  const { personColumn, bookingColumn } = by;
  if (personColumn) {
    return readWhere(db, key, (columns) =>
      and(eq(columns.shopColumn, scope.shopId), diverOwnRows(personColumn, scope.personId)),
    );
  }
  if (bookingColumn) {
    assertDiverBookingRead(tableNameOf(bookingColumn));
    if (scope.bookingIds.length === 0) return [];
    return readWhere(db, key, (columns) =>
      and(eq(columns.shopColumn, scope.shopId), inArray(bookingColumn, [...scope.bookingIds])),
    );
  }
  throw new Error(`export: ${key} has no diver scope`);
}

/** How many rows {@link readScoped} would return for a shop — the settings page's cheap view. */
export async function countShopScoped(
  db: DbExecutor,
  key: ExportTableKey,
  shopId: string,
  exclusion?: SQL,
): Promise<number> {
  const { table, scope, records }: ExportTableRead = EXPORT_TABLES[key];
  const [row] = await db
    .select({ n: count() })
    .from(table)
    .where(and(eq(scope.shopColumn, shopId), records, exclusion));
  return row?.n ?? 0;
}
