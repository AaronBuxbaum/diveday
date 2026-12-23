import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const platformSignals = pgTable("platform_signals", {
  id: text("id").primaryKey(),
  ok: boolean("ok").notNull(),
  asOf: timestamp("as_of", { withTimezone: true }),
  count: integer("count"),
  reason: text("reason"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
});
