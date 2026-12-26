import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DiverLocale } from "@/i18n/settings";
import type { RentableItemKind } from "@/lib/gear/rentals";
import { appNowTimestamp } from "./columns";
import { certificationAgency, certificationLevel } from "./core";
import { emailCheck } from "./email-check";

/**
 * **A group list**: a dive club officer or trip leader's page for one trip on
 * somebody else's boat (glossary, "Group list"). The leader has no shop and no
 * account; their emailed link is the whole of their access. Divers add their
 * own card, sizes and last dive through one shared link, and the leader sends
 * the boat the finished list.
 *
 * No `shop_id`: nothing here belongs to a shop, and no shop page reads it. A
 * row and everything under it is deleted 30 days after the trip
 * (`RETENTION_DAYS.group_lists`), or 30 days after the leader pressed Delete if
 * that comes first; the links cascade with it.
 */
export const groupLists = pgTable(
  "group_lists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    leaderName: text("leader_name").notNull(),
    /** Where the leader's link goes, and nowhere else. */
    leaderEmail: text("leader_email").notNull(),
    /** The leader's language, for every email this group sends. */
    locale: text("locale").$type<DiverLocale>().notNull(),
    tripDate: date("trip_date", { mode: "string" }).notNull(),
    /** The zone the trip date is a day in. */
    timeZone: text("time_zone").notNull(),
    /** Where the trip goes, as the leader typed it. */
    place: text("place").notNull(),
    /** The boat or shop's name, when the leader knows it. */
    boatName: text("boat_name"),
    /** The boat's address, from the last send. */
    boatEmail: text("boat_email"),
    sentToBoatAt: timestamp("sent_to_boat_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("group_lists_live_idx").on(table.tripDate).where(sql`${table.deletedAt} is null`),
    index("group_lists_leader_email_idx").on(table.leaderEmail),
    emailCheck("group_lists_leader_email_canonical", table.leaderEmail),
    emailCheck("group_lists_boat_email_canonical", table.boatEmail),
  ],
);

/**
 * **One diver on a group list**: what the boat asks for and nothing more. No
 * waiver and no medical answers: the boat's own release stays the boat's.
 *
 * A row is made either by the leader typing a name and an address
 * (`added_by_leader`) or by the diver through the shared link. `answered_at`
 * is the first save of the diver's own answers; until then the row is "Not
 * started". Each answer is nullable because null is "not answered yet", which
 * the status rule (`src/features/groups/diver-status.ts`) reads.
 *
 * `rents` is null until the gear question is answered; an empty list is "I
 * bring my own". The size columns are the rental fit's own fields and limits.
 */
export const groupListDivers = pgTable(
  "group_list_divers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupListId: uuid("group_list_id")
      .notNull()
      .references(() => groupLists.id, { onDelete: "cascade" }),
    fullName: text("full_name").notNull(),
    /** A diver is one per address on a list. */
    email: text("email").notNull(),
    addedByLeader: boolean("added_by_leader").notNull().default(false),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    cardAgency: certificationAgency("card_agency"),
    cardLevel: certificationLevel("card_level"),
    cardNumber: text("card_number"),
    nitrox: boolean("nitrox"),
    /** The first of the month of the diver's last dive. */
    lastDiveMonth: date("last_dive_month", { mode: "string" }),
    rents: text("rents").array().$type<RentableItemKind>(),
    bcdSize: text("bcd_size"),
    wetsuitSize: text("wetsuit_size"),
    bootSize: text("boot_size"),
    finSize: text("fin_size"),
    weightPreference: text("weight_preference"),
    emergencyName: text("emergency_name"),
    emergencyPhone: text("emergency_phone"),
    /** The last nudge the leader sent this diver: at most one a day. */
    nudgedAt: timestamp("nudged_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("group_list_divers_one_per_email_idx")
      .on(table.groupListId, table.email)
      .where(sql`${table.deletedAt} is null`),
    check("group_list_divers_email_lower", sql`${table.email} = lower(${table.email})`),
    emailCheck("group_list_divers_email_canonical", table.email),
  ],
);

export type GroupList = typeof groupLists.$inferSelect;
export type GroupListDiver = typeof groupListDivers.$inferSelect;
