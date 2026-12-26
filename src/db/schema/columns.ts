import { getColumnTable, getTableName, sql } from "drizzle-orm";
import {
  type CheckBuilder,
  check,
  type ForeignKeyBuilder,
  foreignKey,
  type IndexBuilder,
  type PgColumn,
  timestamp,
} from "drizzle-orm/pg-core";
import { nowDate } from "@/lib/time/clock";

/**
 * A timestamptz column that is stamped on insert. The database keeps its
 * `DEFAULT now()` for raw SQL and migrations; a Drizzle insert that leaves the
 * column out takes the application clock instead (`src/lib/time/clock.ts`), so a row
 * a test creates under a pinned `DIVEDAY_CLOCK` carries that instant and a
 * capture printing its date does not move with the wall clock. Chain
 * `.notNull()` where the column is required. Unpinned, `nowDate()` is
 * `new Date()`, so nothing changes in a real deployment.
 *
 * Use this for every `DEFAULT now()` column; the `schemaClock` lint rule
 * refuses a bare `.defaultNow()` anywhere in the schema.
 */
export function appNowTimestamp<TName extends string>(name: TName) {
  return timestamp(name, { withTimezone: true }).defaultNow().$defaultFn(nowDate);
}

export function checkpointKnown(name: string, checkpoint: PgColumn) {
  return check(name, sql`${checkpoint} ~ '^(departure|after_dive_[1-5])$'`);
}

const POSTGRES_NAME_LIMIT = 63;

export type TableExtras = (IndexBuilder | CheckBuilder | ForeignKeyBuilder)[];

export function sameShopKey(
  shopId: PgColumn,
  column: PgColumn,
  parent: { shopId: PgColumn; id: PgColumn },
  whenParentGoes?: { onDelete: "cascade" },
) {
  const name = `${getTableName(getColumnTable(column))}_${column.name}_fk`;
  if (name.length > POSTGRES_NAME_LIMIT) throw new Error(`sameShopKey: ${name} is too long`);
  const key = foreignKey({
    name,
    columns: [shopId, column],
    foreignColumns: [parent.shopId, parent.id],
  });
  return whenParentGoes ? key.onDelete(whenParentGoes.onDelete) : key;
}

export function seatOnItsTrip(
  shopId: PgColumn,
  tripId: PgColumn,
  bookingId: PgColumn,
  seat: { shopId: PgColumn; tripId: PgColumn; id: PgColumn },
) {
  return foreignKey({
    name: `${getTableName(getColumnTable(bookingId))}_booking_on_trip_fk`,
    columns: [shopId, tripId, bookingId],
    foreignColumns: [seat.shopId, seat.tripId, seat.id],
  });
}

export function accentBlind(value: PgColumn | string) {
  return sql`immutable_unaccent(${value})`;
}

export function digitsOnly(column: PgColumn) {
  return sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g')`;
}
