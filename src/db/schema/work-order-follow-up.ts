import { sql } from "drizzle-orm";
import {
  bigserial,
  date,
  index,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { MESSAGE_CHANNELS } from "@/lib/messages/channels";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { gearServiceKind } from "./gear";
import { orders } from "./orders";
import { customerGearItems, workOrderEvents, workOrders } from "./work-orders";

export const customerGearNoticeKind = pgEnum("customer_gear_notice_kind", [
  "ready_for_pickup",
  /** About a month before a due date. */
  "service_due",
]);

/**
 * `sending` is claimed before the provider call, so a double click sends nothing; a crash leaves it
 * reading "not sent".
 */
export const customerGearNoticeStatus = pgEnum("customer_gear_notice_status", [
  "sending",
  "sent",
  "failed",
  "not_configured",
  "no_contact",
  /** Optional email off and no phone to text. */
  "opted_out",
]);

export const customerGearNoticeChannel = pgEnum("customer_gear_notice_channel", MESSAGE_CHANNELS);

/**
 * One message to a customer about their gear. **Once is held by the database**: an automatic ready
 * notice carries its unique move-to-ready event; a reminder's (piece, clock, due date) is unique.
 * Never the message itself.
 */
export const customerGearNotices = pgTable(
  "customer_gear_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    kind: customerGearNoticeKind("kind").notNull(),
    personId: uuid("person_id").notNull(),
    workOrderId: uuid("work_order_id"),
    /** Null on a resend. */
    workOrderEventId: uuid("work_order_event_id"),
    customerGearItemId: uuid("customer_gear_item_id"),
    dueClock: gearServiceKind("due_clock"),
    dueOn: date("due_on"),
    status: customerGearNoticeStatus("status").notNull().default("sending"),
    channel: customerGearNoticeChannel("channel"),
    /** Null when the app sent it. */
    sentByPersonId: uuid("sent_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    /**
     * Write order: a Resend can share an instant with the automatic send.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("customer_gear_notices_ready_once").on(table.workOrderEventId),
    uniqueIndex("customer_gear_notices_reminder_once").on(
      table.customerGearItemId,
      table.dueClock,
      table.dueOn,
    ),
    index("customer_gear_notices_order_idx").on(table.workOrderId, table.seq),
    index("customer_gear_notices_item_idx").on(table.customerGearItemId, table.seq),
    index("customer_gear_notices_shop_idx").on(table.shopId),
    index("customer_gear_notices_person_idx").on(table.personId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.customerGearItemId, customerGearItems, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.workOrderEventId, workOrderEvents, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
  ],
);

/**
 * The order that billed a ticket; the newest row is its bill, and one order bills one ticket.
 */
export const workOrderBills = pgTable(
  "work_order_bills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    workOrderId: uuid("work_order_id").notNull(),
    orderId: uuid("order_id").notNull(),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    /** Which bill is latest, even inside one second. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    uniqueIndex("work_order_bills_order_unique").on(table.orderId),
    index("work_order_bills_work_order_idx").on(table.workOrderId, table.seq),
    index("work_order_bills_shop_idx").on(table.shopId),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
  ],
);

/**
 * No row means reminders on; `reminders_off_at` is the customer's opt-out for this piece.
 */
export const customerGearReminderSettings = pgTable(
  "customer_gear_reminder_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    customerGearItemId: uuid("customer_gear_item_id").notNull(),
    remindersOffAt: timestamp("reminders_off_at", { withTimezone: true }),
    changedByPersonId: uuid("changed_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("customer_gear_reminder_settings_item_unique").on(table.customerGearItemId),
    index("customer_gear_reminder_settings_shop_off_idx")
      .on(table.shopId)
      .where(sql`${table.remindersOffAt} is not null`),
    sameShopKey(table.shopId, table.changedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.customerGearItemId, customerGearItems, { onDelete: "cascade" }),
  ],
);

export type CustomerGearNotice = typeof customerGearNotices.$inferSelect;

export type CustomerGearNoticeStatusValue = (typeof customerGearNoticeStatus.enumValues)[number];

export type CustomerGearNoticeChannelValue = (typeof customerGearNoticeChannel.enumValues)[number];

export type WorkOrderBill = typeof workOrderBills.$inferSelect;
