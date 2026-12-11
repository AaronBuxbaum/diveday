import { and, eq, getTableColumns, inArray, isNull, isTable, notInArray, or } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { bookings, includingDeleted, tripsWithDeleted } from "@/db/schema";
import { rehearsalExportColumns } from "@/lib/demo/rehearsal-export";

/** SQL counterpart of withoutRehearsals, driven by its same file/header policy. */
export function exportCountScope(
  db: DbExecutor,
  shopId: string,
  file: { file: string; header: readonly string[] },
  source: PgTable | Record<string, AnyPgColumn>,
) {
  const columns = isTable(source) ? getTableColumns(source as PgTable) : source;
  const byName = Object.fromEntries(Object.values(columns).map((column) => [column.name, column]));
  return and(
    ...rehearsalExportColumns(file.file, file.header).map(({ column: name, ids }) => {
      const column = byName[name];
      if (!column) throw new Error(`export count: ${file.file} has no SQL column for ${name}`);
      const rehearsalTrips = db
        .select({ id: tripsWithDeleted.id })
        .from(includingDeleted(tripsWithDeleted))
        .where(and(eq(tripsWithDeleted.shopId, shopId), eq(tripsWithDeleted.isRehearsal, true)));
      const excluded =
        ids === "tripIds"
          ? rehearsalTrips
          : db
              .select({ id: bookings.id })
              .from(bookings)
              .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, rehearsalTrips)));
      return or(isNull(column), notInArray(column, excluded));
    }),
  );
}
