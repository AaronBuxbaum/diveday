import { type AnyColumn, sql } from "drizzle-orm";
import { asText } from "@/db/platform/sql-values";
import { bookings } from "@/db/schema";

/** A seat's name in SQL: a held seat's booked name. */
export function heldSeatName(fullName: AnyColumn) {
  return sql`case when ${bookings.identityUnconfirmedAt} is not null then coalesce(nullif(btrim(${bookings.identityBookedAs}), ''), ${fullName}) else ${fullName} end`.mapWith(
    asText,
  );
}
