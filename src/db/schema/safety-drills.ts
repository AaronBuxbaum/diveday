import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { DRILL_KINDS } from "@/lib/safety/safety-drills";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";

/** The four drills (`DRILL_KINDS`, src/lib/safety/safety-drills.ts). */
export const safetyDrillKind = pgEnum("safety_drill_kind", DRILL_KINDS);

/**
 * **The drill log** (roadmap E3, `src/lib/safety/safety-drills.ts`):
 * one dated safety drill the shop held (emergency oxygen, missing diver,
 * person overboard, fire) with a note. Read by the Safety tab ("Last oxygen
 * drill: 94 days ago") and printed with it for an insurer. A record, never a
 * gate. A wrong entry is deleted softly (`deleted_at`); every live read says
 * `deleted_at is null`.
 */
export const safetyDrills = pgTable(
  "safety_drills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    kind: safetyDrillKind("kind").notNull(),
    /** The shop's calendar date the drill was held on. */
    heldOn: date("held_on", { mode: "string" }).notNull(),
    note: text("note"),
    recordedByPersonId: uuid("recorded_by_person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Who deleted the drill: an insurer's record says who took a line out. */
    deletedByPersonId: uuid("deleted_by_person_id").references(() => peopleWithRemoved.id),
  },
  (table) => [
    check(
      "safety_drills_deleted_by_whom",
      sql`(${table.deletedAt} is null) = (${table.deletedByPersonId} is null)`,
    ),
    index("safety_drills_deleted_by_person_id_idx").on(table.deletedByPersonId),
    index("safety_drills_shop_held_live_idx")
      .on(table.shopId, table.heldOn)
      .where(sql`${table.deletedAt} is null`),
    index("safety_drills_recorded_by_person_id_idx").on(table.recordedByPersonId),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    uniqueIndex("safety_drills_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * Who took part in one drill: staff of the shop, one row each. Goes with its
 * drill (cascade); a deleted drill keeps its rows and is read by nobody.
 */
export const safetyDrillParticipants = pgTable(
  "safety_drill_participants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    drillId: uuid("drill_id")
      .notNull()
      .references(() => safetyDrills.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
  },
  (table) => [
    uniqueIndex("safety_drill_participants_drill_person_unique").on(table.drillId, table.personId),
    index("safety_drill_participants_person_id_idx").on(table.personId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.drillId, safetyDrills),
  ],
);
