import { doublePrecision, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import type { SiteArea, SiteDevice, SiteVisitKind } from "@/lib/reports/site-visits";
import { appNowTimestamp } from "./columns";

/** ADR 20270102-site-analytics-in-our-database. */
export const siteVisits = pgTable(
  "site_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visitedAt: appNowTimestamp("visited_at").notNull(),
    kind: text("kind").$type<SiteVisitKind>().notNull(),
    area: text("area").$type<SiteArea>().notNull(),
    page: text("page").notNull(),
    shopSlug: text("shop_slug"),
    visitor: text("visitor").notNull(),
    source: text("source"),
    campaign: text("campaign"),
    device: text("device").$type<SiteDevice>().notNull(),
    timeZone: text("time_zone"),
  },
  (table) => [index("site_visits_visited_idx").on(table.visitedAt)],
);

export const pageSpeeds = pgTable(
  "page_speeds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    measuredAt: appNowTimestamp("measured_at").notNull(),
    page: text("page").notNull(),
    device: text("device").$type<SiteDevice>().notNull(),
    lcpMs: integer("lcp_ms"),
    inpMs: integer("inp_ms"),
    cls: doublePrecision("cls"),
    ttfbMs: integer("ttfb_ms"),
  },
  (table) => [index("page_speeds_measured_idx").on(table.measuredAt)],
);
