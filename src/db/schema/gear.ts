import { sql } from "drizzle-orm";
import {
  type AnyPgColumnBuilder,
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
import {
  GEAR_ITEM_KINDS,
  GEAR_ITEM_STATUSES,
  GEAR_SERVICE_KINDS,
  WETSUIT_THICKNESS_MM,
} from "@/lib/gear/gear";
import { boats } from "./boats";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { orders } from "./payments";

/**
 * The sized pieces of a fit: the values of `SIZED_RENTAL_KINDS` (`src/lib/gear/rentals.ts`),
 * mirrored so a stored confirmation can only name one. Not `gear_item_kind`, the register's
 * alphabet (H-20261007-hood-glove-sizes).
 */
export const rentalFitItem = pgEnum("rental_fit_item", [
  "bcd",
  "wetsuit",
  "boots",
  "fins",
  "weights",
  "drysuit",
  "hood",
  "gloves",
]);

/**
 * A diver's reusable rental fit at one shop: what they take and what size. Never a reservation
 * or a dock-side fit check; a fit alone reserves nothing (ADR 20260815-minimal-gear-register).
 */
export function makeRentalFitProfiles<Extra extends Record<string, AnyPgColumnBuilder>>(
  extra: Extra,
) {
  return pgTable(
    "rental_fit_profiles",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      shopId: uuid("shop_id")
        .notNull()
        .references(() => shops.id),
      personId: uuid("person_id").notNull(),
      /**
       * Every `rents_*` column defaults to `false`: a row nobody answered claims nothing. A form seeds
       * its checkboxes from `defaultRented`.
       */
      rentsBcd: boolean("rents_bcd").notNull().default(false),
      rentsRegulator: boolean("rents_regulator").notNull().default(false),
      rentsWetsuit: boolean("rents_wetsuit").notNull().default(false),
      rentsMask: boolean("rents_mask").notNull().default(false),
      rentsFins: boolean("rents_fins").notNull().default(false),
      rentsWeights: boolean("rents_weights").notNull().default(false),
      /**
       * Optional add-ons, default false, so no diver is packed something they did not ask for.
       */
      rentsDiveComputer: boolean("rents_dive_computer").notNull().default(false),
      rentsGopro: boolean("rents_gopro").notNull().default(false),
      rentsDrysuit: boolean("rents_drysuit").notNull().default(false),
      /**
       * Two kinds, not one "hood & gloves" (H-20261007-hood-glove-sizes).
       */
      rentsHood: boolean("rents_hood").notNull().default(false),
      rentsGloves: boolean("rents_gloves").notNull().default(false),
      rentsTorch: boolean("rents_torch").notNull().default(false),
      rentsSmb: boolean("rents_smb").notNull().default(false),
      bcdSize: text("bcd_size"),
      wetsuitSize: text("wetsuit_size"),
      /**
       * On the manufacturer's drysuit grid, not the wetsuit's; free text
       * (H-20260912-drysuit-sizes-diver-own). Boots are usually vulcanised on, so `rents_drysuit` packs
       * one piece; a sock-suit fleet writes the rock-boot size here too ("ML, rock boot 9"), and no
       * other column carries it.
       */
      drysuitSize: text("drysuit_size"),
      /**
       * Free text, sized and thick ("M, 5 mm") (H-20261007-hood-glove-sizes).
       */
      hoodSize: text("hood_size"),
      gloveSize: text("glove_size"),
      bootSize: text("boot_size"),
      finSize: text("fin_size"),
      weightPreference: text("weight_preference"),
      /**
       * **The diver is in a drysuit**, theirs or ours (H-20260916-rental-fit-describe-shop): the safety
       * signals key on it (weight check, fins over the boot, the drysuit-card advisory). Why:
       * `docs/engineering/code-notes/db-schema-gear.md`, "divesDry".
       */
      divesDry: boolean("dives_dry").notNull().default(false),
      note: text("note"),
      /**
       * When a fit was last stated; null means the row exists for something else. Why:
       * `docs/engineering/code-notes/db-schema-gear.md`, "fitStatedAt".
       */
      fitStatedAt: timestamp("fit_stated_at", { withTimezone: true }),
      /**
       * Hands-on fitting at check-in instead of packing another size (H-20260724-initial-gear-policy-sizing).
       * Only its own action clears it: a size edit never does.
       */
      needsStaffFitAt: timestamp("needs_staff_fit_at", { withTimezone: true }),
      /** In the flagging staff member's words. */
      needsStaffFitNote: text("needs_staff_fit_note"),
      /**
       * Who raised it; attribution only, never authorization.
       */
      needsStaffFitBy: uuid("needs_staff_fit_by"),
      /**
       * **A staffer kept this fit after a trip** (ADR 20260904-reef-all-the-way-down). Why:
       * `docs/engineering/code-notes/db-schema-gear.md`, "fitConfirmedAt".
       */
      fitConfirmedAt: timestamp("fit_confirmed_at", { withTimezone: true }),
      /** Attribution, never authorization. */
      fitConfirmedBy: uuid("fit_confirmed_by"),
      fitConfirmedItem: rentalFitItem("fit_confirmed_item"),
      createdAt: appNowTimestamp("created_at").notNull(),
      updatedAt: appNowTimestamp("updated_at").notNull(),
      ...extra,
    },
    (table) => [
      uniqueIndex("rental_fit_profiles_shop_person_unique").on(table.shopId, table.personId),
      check(
        "rental_fit_profiles_rented_drysuit_is_dry",
        sql`not ${table.rentsDrysuit} or ${table.divesDry}`,
      ),
      check(
        "rental_fit_profiles_dry_rents_no_wetsuit",
        sql`not (${table.divesDry} and ${table.rentsWetsuit})`,
      ),
      sameShopKey(table.shopId, table.needsStaffFitBy, peopleWithRemoved),
      sameShopKey(table.shopId, table.fitConfirmedBy, peopleWithRemoved),
      sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    ],
  );
}

export const rentalFitProfiles = makeRentalFitProfiles({});

/**
 * A tracked unit's kind: the prep list's kinds plus `boots`, mask and fins apart, `tank`, and
 * `other`. `o2_kit`, `aed`, `first_aid_kit` and `flares` are boat safety kit with expiry clocks.
 */
export const gearItemKind = pgEnum("gear_item_kind", GEAR_ITEM_KINDS);

/**
 * `needs_service` pulls a unit from the pool without losing it. No end-of-life value: a finished
 * unit is deleted (ADR 20260820-every-delete-is-soft).
 */
export const gearItemStatus = pgEnum("gear_item_status", GEAR_ITEM_STATUSES);

/**
 * **How a rental set came home**: fine, or one of two exceptions. `fit_adjusted` is about the
 * diver; `service_concern` about the unit, and it writes no `gear_service_events` row, so the
 * service clocks stay something a technician chose to write.
 */
export const gearReturnOutcome = pgEnum("gear_return_outcome", [
  "all_good",
  "fit_adjusted",
  "service_concern",
]);

/**
 * EANx filled without a current O2-clean record. Mirrors `FillO2CleanGap` (`counter-rentals.ts`).
 */
export const tankFillO2CleanGap = pgEnum("tank_fill_o2_clean_gap", ["lapsed", "never"]);

/**
 * What care a service event records; `aed_pads` and `aed_battery` are two clocks, `expiry` a
 * consumable's printed date, `note` has none. Never a work order: DiveDay never repairs
 * customer gear.
 */
export const gearServiceKind = pgEnum("gear_service_kind", GEAR_SERVICE_KINDS);

/**
 * One physical unit of the shop's rental fleet. Opt-in by presence
 * (ADR 20260815-minimal-gear-register); a reservation is the only join to a fit.
 */
export const gearItems = pgTable(
  "gear_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    kind: gearItemKind("kind").notNull(),
    /**
     * The shop's own tag ("BCD 14"), unique per live unit. `COLLATE "und-x-icu"` in the database,
     * set by the baseline migration as Drizzle cannot say it (`name-collation.test.ts`).
     */
    label: text("label").notNull(),
    /** Free text, like the fit's sizes. */
    size: text("size"),
    serialNumber: text("serial_number"),
    /** Free text, never a catalog. */
    brandModel: text("brand_model"),
    purchasedOn: date("purchased_on"),
    status: gearItemStatus("status").notNull().default("in_service"),
    serviceNote: text("service_note"),
    /**
     * **The boat this safety kit lives aboard**; only a safety-kit kind carries one (`editGearItem`
     * clears it). Boats are soft-deleted, so `set null` never runs.
     */
    aboardBoatId: uuid("aboard_boat_id").references(() => boats.id, { onDelete: "set null" }),
    /**
     * **Kept for enriched air** by the shop's own policy; only a regulator carries it, and null reads
     * as false. It labels and proposes, and never blocks assigning another regulator.
     */
    nitroxDesignated: boolean("nitrox_designated"),
    /**
     * **A wetsuit's thickness in whole millimetres** (the thickest panel); only a wetsuit carries
     * it. The Gear tab proposes a wetsuit only when it matches `trips.wetsuit_thickness_mm`.
     */
    thicknessMm: integer("thickness_mm"),
    /**
     * Soft delete (ADR 20260820-every-delete-is-soft); care history and reservations stay. A unit
     * still provisioned cannot be deleted.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // Live rows only, so a deleted tag is free for its replacement.
    uniqueIndex("gear_items_shop_label_unique")
      .on(table.shopId, table.label)
      .where(sql`${table.deletedAt} is null`),
    index("gear_items_shop_kind_idx")
      .on(table.shopId, table.kind)
      .where(sql`${table.deletedAt} is null`),
    // The pre-departure check reads what lives aboard a hull; partial, as most units live ashore.
    index("gear_items_aboard_boat_idx")
      .on(table.aboardBoatId)
      .where(sql`${table.aboardBoatId} is not null and ${table.deletedAt} is null`),
    index("gear_items_label_trgm_idx").using("gin", sql`${table.label} gin_trgm_ops`),
    check(
      "gear_items_thickness_mm_range",
      sql`${table.thicknessMm} is null or ${table.thicknessMm} between ${sql.raw(String(WETSUIT_THICKNESS_MM.min))} and ${sql.raw(String(WETSUIT_THICKNESS_MM.max))}`,
    ),
    index("gear_items_serial_trgm_idx").using("gin", sql`${table.serialNumber} gin_trgm_ops`),
    index("gear_items_brand_model_trgm_idx").using("gin", sql`${table.brandModel} gin_trgm_ops`),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.aboardBoatId, boats),
    uniqueIndex("gear_items_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * The append-only care history of one unit; the latest event of each kind carries that clock's
 * next deadline, so nothing is denormalized onto the item. Never a work order.
 */
export const gearServiceEvents = pgTable(
  "gear_service_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    gearItemId: uuid("gear_item_id").notNull(),
    kind: gearServiceKind("kind").notNull(),
    /** Shop-local calendar date. */
    servicedOn: date("serviced_on").notNull(),
    /**
     * When this clock next runs out, staff's call; null for an event with no clock.
     */
    nextDueOn: date("next_due_on"),
    /**
     * The dive clock; manufacturers mean "whichever comes first". The count is derived, never
     * stored (`divesSinceServiceByUnit`). Null means only the date clock applies.
     */
    nextDueDives: integer("next_due_dives"),
    note: text("note"),
    /**
     * Attribution only; nulled on erasure.
     */
    recordedByPersonId: uuid("recorded_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("gear_service_events_item_idx").on(table.gearItemId, table.servicedOn),
    index("gear_service_events_shop_idx").on(table.shopId),
    check(
      "gear_service_events_due_after_service",
      sql`${table.nextDueOn} is null or ${table.nextDueOn} > ${table.servicedOn}`,
    ),
    // Zero or less is a typo that reads as overdue at once.
    check(
      "gear_service_events_due_dives_positive",
      sql`${table.nextDueDives} is null or ${table.nextDueDives} > 0`,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.gearItemId, gearItems, { onDelete: "cascade" }),
  ],
);

/**
 * One unit held for a booking or a person over inclusive dates. Never billing. Double booking is
 * refused by `gear_reservations_no_overlap`, an `EXCLUDE USING gist` hand-added in the migration
 * (ADR 20260815-minimal-gear-register); returned and released rows never block a hold.
 */
export const gearReservations = pgTable(
  "gear_reservations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    gearItemId: uuid("gear_item_id").notNull(),
    /** Only a bookingless counter rental; see the holder-shape check. */
    personId: uuid("person_id"),
    bookingId: uuid("booking_id"),
    /**
     * The invoice a counter rental was billed on: a link, never money. Null on booking-held rows.
     */
    orderId: uuid("order_id"),
    /** Inclusive shop-local calendar dates. */
    reservedFrom: date("reserved_from").notNull(),
    reservedUntil: date("reserved_until").notNull(),
    checkedOutAt: timestamp("checked_out_at", { withTimezone: true }),
    /** Ends the reservation and frees the window. */
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    /**
     * **How it came home**. Null means nobody said, never "all good".
     */
    returnOutcome: gearReturnOutcome("return_outcome"),
    /**
     * Required with `service_concern`: a flag with no words is a note a technician cannot act on.
     */
    returnNote: text("return_note"),
    /**
     * Dives on a counter rental, told at the return, summed into the unit's dive clock; a booking's
     * dives are its departure's.
     */
    divesLogged: integer("dives_logged"),
    /**
     * **The gas in a counter-rented tank**, oxygen percent (21 is air). Only a counter tank; above 21
     * the writer needs a card that `authorizesNitroxFill` (H-20260730-nitrox-fill-station-procedure).
     * What the staffer said went in, never an analyzer reading.
     */
    fillO2Percent: integer("fill_o2_percent"),
    /**
     * Set with `fill_o2_percent`, never apart (`gear_reservations_fill_recorded`).
     */
    fillRecordedAt: timestamp("fill_recorded_at", { withTimezone: true }),
    fillRecordedByPersonId: uuid("fill_recorded_by_person_id"),
    /**
     * **The EANx went in without a current O2-clean record**, computed by the writer (`fillO2CleanGap`),
     * never the client. Printed on the ticket; informs and refuses nothing.
     */
    fillO2CleanGap: tankFillO2CleanGap("fill_o2_clean_gap"),
    /**
     * **When a hold that never left the counter was let go**; stamped, not deleted
     * (ADR 20260820-every-delete-is-soft), and ignored by the exclusion constraint. Never beside
     * `checked_out_at` or `returned_at`. Not restorable.
     */
    releasedAt: timestamp("released_at", { withTimezone: true }),
    /**
     * Null when the system let it go. Attribution only.
     */
    releasedByPersonId: uuid("released_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("gear_reservations_item_idx").on(table.gearItemId),
    index("gear_reservations_booking_idx").on(table.bookingId),
    index("gear_reservations_person_idx").on(table.personId),
    index("gear_reservations_order_idx").on(table.orderId),
    index("gear_reservations_shop_until_idx").on(table.shopId, table.reservedUntil),
    index("gear_reservations_shop_checked_out_idx").on(table.shopId, table.checkedOutAt),
    check("gear_reservations_window", sql`${table.reservedUntil} >= ${table.reservedFrom}`),
    check(
      "gear_reservations_dives_logged",
      sql`${table.divesLogged} is null or (${table.divesLogged} >= 0 and ${table.divesLogged} <= 200)`,
    ),
    check(
      "gear_reservations_fill_o2_percent",
      sql`${table.fillO2Percent} is null or (${table.bookingId} is null and ${table.fillO2Percent} >= 21 and ${table.fillO2Percent} <= 40)`,
    ),
    check(
      "gear_reservations_fill_o2_clean_gap",
      sql`${table.fillO2CleanGap} is null or (${table.fillO2Percent} is not null and ${table.fillO2Percent} > 21)`,
    ),
    check(
      "gear_reservations_fill_recorded",
      sql`(${table.fillO2Percent} is null) = (${table.fillRecordedAt} is null)`,
    ),
    check(
      "gear_reservations_release_never_left",
      sql`${table.releasedAt} is null or (${table.checkedOutAt} is null and ${table.returnedAt} is null)`,
    ),
    check(
      "gear_reservations_outcome_on_return",
      sql`${table.returnOutcome} is null or ${table.returnedAt} is not null`,
    ),
    check(
      "gear_reservations_released_by_on_release",
      sql`${table.releasedByPersonId} is null or ${table.releasedAt} is not null`,
    ),
    check(
      "gear_reservations_one_holder",
      sql`(${table.bookingId} is not null and ${table.personId} is null) or (${table.bookingId} is null and ${table.personId} is not null)`,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.bookingId, bookings, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.fillRecordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.releasedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.gearItemId, gearItems, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.orderId, orders),
  ],
);

/** Historical rental/assignment evidence imported from a prior system. */
export const priorGearAssignments = pgTable(
  "prior_gear_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    gearItemId: uuid("gear_item_id").notNull(),
    assignedFrom: date("assigned_from").notNull(),
    assignedUntil: date("assigned_until").notNull(),
    statusLabel: text("status_label"),
    sourceReference: text("source_reference"),
    note: text("note"),
    dedupeKey: text("dedupe_key").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("prior_gear_assignments_shop_gear_idx").on(
      table.shopId,
      table.gearItemId,
      table.assignedFrom,
    ),
    index("prior_gear_assignments_shop_person_idx").on(
      table.shopId,
      table.personId,
      table.assignedFrom,
    ),
    uniqueIndex("prior_gear_assignments_shop_dedupe_unique").on(
      table.shopId,
      table.personId,
      table.gearItemId,
      table.dedupeKey,
    ),
    check("prior_gear_assignments_window", sql`${table.assignedUntil} >= ${table.assignedFrom}`),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.gearItemId, gearItems),
  ],
);

export type GearItem = typeof gearItems.$inferSelect;

export type GearItemStatus = (typeof gearItemStatus.enumValues)[number];

export type GearServiceEvent = typeof gearServiceEvents.$inferSelect;

export type GearServiceKindValue = (typeof gearServiceKind.enumValues)[number];

export type GearReservation = typeof gearReservations.$inferSelect;

export type PriorGearAssignment = typeof priorGearAssignments.$inferSelect;
