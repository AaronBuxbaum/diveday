import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { WORK_ORDER_STATUSES } from "@/lib/gear/work-orders";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { gearItemKind, gearItemStatus, gearItems, gearServiceKind } from "./gear";

/**
 * Service work orders on a customer's own gear (ADR 20261008-gear-work-orders), in the register's
 * vocabulary. **No status move writes a clock**: only the technician's "Work done" record
 * (`work_order_care`) does. No parts catalog, no stock counting.
 */

/**
 * Where a ticket is. `waiting_on_parts` is its own status, as shops are asked about it by name. No
 * `cancelled`: a mistake is deleted, and a called-off job is `picked_up` with nothing performed.
 */
export const workOrderStatus = pgEnum("work_order_status", WORK_ORDER_STATUSES);

export const workOrderLineKind = pgEnum("work_order_line_kind", ["part", "labor"]);

/**
 * The ticket opening, a status move, a hand-over, or "Work done".
 */
export const workOrderEventKind = pgEnum("work_order_event_kind", [
  "created",
  "status_changed",
  "technician_assigned",
  "work_recorded",
]);

/**
 * **How the job ended**: only `done` carries care rows and can move a clock. `condemned` gear must
 * not be dived again; a condemned shop unit stays out of the pool.
 */
export const workOrderOutcome = pgEnum("work_order_outcome", [
  "done",
  "declined",
  "unserviceable",
  "condemned",
]);

/**
 * One piece of a customer's **own** gear, never the fleet or a rental fit. Dates, not an event
 * history: a cylinder has inspection and hydro dates and no "service". Passed care sets the date
 * from when the work was performed.
 */
export const customerGearItems = pgTable(
  "customer_gear_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    kind: gearItemKind("kind").notNull(),
    /** Free text, never a catalog. */
    brandModel: text("brand_model"),
    serialNumber: text("serial_number"),
    note: text("note"),
    /** Shop calendar; never a cylinder's. */
    serviceDueOn: date("service_due_on"),
    /** A cylinder's next visual inspection (VIP). */
    inspectionDueOn: date("inspection_due_on"),
    hydroDueOn: date("hydro_due_on"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // Live rows only, like the register's.
    index("customer_gear_items_shop_person_idx")
      .on(table.shopId, table.personId)
      .where(sql`${table.deletedAt} is null`),
    index("customer_gear_items_shop_due_idx")
      .on(table.shopId, table.serviceDueOn)
      .where(sql`${table.deletedAt} is null`),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    uniqueIndex("customer_gear_items_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * One drop-off. **Exactly one owner** (check): a customer (`person_id`) or a shop unit
 * (`gear_item_id`), whose care goes to `gear_service_events`. `number` is per shop from 1, never
 * reused. `technician_notes` is staff-only; `work_performed` is what the customer is told.
 */
export const workOrders = pgTable(
  "work_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** Null on a shop-unit ticket. */
    personId: uuid("person_id"),
    /** Null on a customer's ticket. */
    gearItemId: uuid("gear_item_id"),
    number: integer("number").notNull(),
    status: workOrderStatus("status").notNull().default("received"),
    /** In the customer's or the counter's words. */
    reportedProblem: text("reported_problem").notNull(),
    /** Shop calendar date. */
    promisedOn: date("promised_on"),
    /** Assignment, never authorization. */
    technicianPersonId: uuid("technician_person_id"),
    /** **Staff only**: never on anything a customer reads. */
    technicianNotes: text("technician_notes"),
    workPerformed: text("work_performed"),
    receivedAt: appNowTimestamp("received_at").notNull(),
    /** Kept if the status moves back. */
    readyAt: timestamp("ready_at", { withTimezone: true }),
    pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
    outcome: workOrderOutcome("outcome"),
    /** Required for unserviceable and condemned. Staff only. */
    outcomeNote: text("outcome_note"),
    outcomeRecordedAt: timestamp("outcome_recorded_at", { withTimezone: true }),
    outcomeRecordedByPersonId: uuid("outcome_recorded_by_person_id"),
    /**
     * The unit's state before this ticket pulled it, so deleting the ticket restores it.
     */
    unitPriorStatus: gearItemStatus("unit_prior_status"),
    unitPriorServiceNote: text("unit_prior_service_note"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("work_orders_shop_status_idx")
      .on(table.shopId, table.status)
      .where(sql`${table.deletedAt} is null`),
    index("work_orders_shop_person_idx")
      .on(table.shopId, table.personId)
      .where(sql`${table.deletedAt} is null`),
    index("work_orders_shop_gear_item_idx")
      .on(table.shopId, table.gearItemId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex("work_orders_shop_number_unique").on(table.shopId, table.number),
    check(
      "work_orders_one_subject",
      sql`(${table.personId} is not null and ${table.gearItemId} is null) or (${table.personId} is null and ${table.gearItemId} is not null)`,
    ),
    sameShopKey(table.shopId, table.technicianPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.outcomeRecordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.gearItemId, gearItems, { onDelete: "cascade" }),
    uniqueIndex("work_orders_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

export const workOrderItems = pgTable(
  "work_order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    workOrderId: uuid("work_order_id").notNull(),
    customerGearItemId: uuid("customer_gear_item_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("work_order_items_unique").on(table.workOrderId, table.customerGearItemId),
    index("work_order_items_item_idx").on(table.customerGearItemId),
    index("work_order_items_shop_idx").on(table.shopId),
    sameShopKey(table.shopId, table.customerGearItemId, customerGearItems, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
  ],
);

/**
 * A part or bench time, in `shops.currency` minor units; a quote, never a charge.
 * `quantity_hundredths` is quantity × 100 as an integer, so the line total never rounds.
 */
export const workOrderLines = pgTable(
  "work_order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    workOrderId: uuid("work_order_id").notNull(),
    kind: workOrderLineKind("kind").notNull(),
    description: text("description").notNull(),
    quantityHundredths: integer("quantity_hundredths").notNull().default(100),
    unitAmountCents: integer("unit_amount_cents").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("work_order_lines_order_idx")
      .on(table.workOrderId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    index("work_order_lines_shop_idx").on(table.shopId),
    // A quantity of zero or less is a typo.
    check("work_order_lines_quantity_positive", sql`${table.quantityHundredths} > 0`),
    // Zero is a warranty part; a discount belongs on the order.
    check("work_order_lines_amount_not_negative", sql`${table.unitAmountCents} >= 0`),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
  ],
);

/**
 * The ticket's append-only history: who had it and for how long.
 */
export const workOrderEvents = pgTable(
  "work_order_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    workOrderId: uuid("work_order_id").notNull(),
    kind: workOrderEventKind("kind").notNull(),
    /** Null on the opening row. */
    fromStatus: workOrderStatus("from_status"),
    /** Null on a hand-over. */
    toStatus: workOrderStatus("to_status"),
    /** On a `technician_assigned` row; null means unassigned. */
    technicianPersonId: uuid("technician_person_id"),
    /**
     * Attribution only; erasure anonymizes the person, not this history.
     */
    actorPersonId: uuid("actor_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Write order: `created_at` ties and the random `id` orders nothing.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("work_order_events_order_idx").on(table.workOrderId, table.seq),
    index("work_order_events_shop_idx").on(table.shopId),
    sameShopKey(table.shopId, table.technicianPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
    uniqueIndex("work_order_events_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **The "Work done" record**: one row per check on one piece, the only path from a ticket to a
 * clock. A failed row is kept and moves nothing.
 */
export const workOrderCare = pgTable(
  "work_order_care",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    workOrderId: uuid("work_order_id").notNull(),
    customerGearItemId: uuid("customer_gear_item_id"),
    kind: gearServiceKind("kind").notNull(),
    passed: boolean("passed").notNull(),
    performedOn: date("performed_on").notNull(),
    nextDueOn: date("next_due_on"),
    nextDueDives: integer("next_due_dives"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("work_order_care_order_idx").on(table.workOrderId),
    index("work_order_care_shop_idx").on(table.shopId),
    check(
      "work_order_care_due_after_performed",
      sql`${table.nextDueOn} is null or ${table.nextDueOn} > ${table.performedOn}`,
    ),
    sameShopKey(table.shopId, table.customerGearItemId, customerGearItems, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.workOrderId, workOrders, { onDelete: "cascade" }),
  ],
);

export type CustomerGearItem = typeof customerGearItems.$inferSelect;

export type WorkOrder = typeof workOrders.$inferSelect;

export type WorkOrderStatusValue = (typeof workOrderStatus.enumValues)[number];

export type WorkOrderItem = typeof workOrderItems.$inferSelect;

export type WorkOrderLine = typeof workOrderLines.$inferSelect;

export type WorkOrderLineKindValue = (typeof workOrderLineKind.enumValues)[number];

export type WorkOrderEvent = typeof workOrderEvents.$inferSelect;

export type WorkOrderCare = typeof workOrderCare.$inferSelect;

export type WorkOrderOutcomeValue = (typeof workOrderOutcome.enumValues)[number];

export type WorkOrderEventKindValue = (typeof workOrderEventKind.enumValues)[number];
