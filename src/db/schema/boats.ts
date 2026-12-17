import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp } from "./columns";
import { shops } from "./core";

export const boats = pgTable(
  "boats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    name: text("name").notNull(),
    /**
     * **Total people allowed aboard, crew included**; booking reserves one place per assigned crew
     * member. `trips.capacity` is the passenger cap.
     */
    capacity: integer("capacity").notNull(),
    /**
     * The shop's one line about the boat on its storefront (ADR 20260901-diveday-reimagined); none
     * means no filler.
     */
    description: text("description"),
    photoUrl: text("photo_url"),
    /**
     * **The vessel's legal passenger ceiling** from its certificate; null says nothing, never zero.
     * **A ceiling on what is sold** (H-20261009-certificate-caps-seats): saves, departures and the
     * booking transaction refuse to exceed it. Not a check constraint, so older rows over it still
     * sail with a warning.
     */
    certifiedPassengers: integer("certified_passengers"),
    /**
     * **Total persons aboard, crew included**, when the certificate prints it (some flag states print
     * only this). Checked at save and the manifest; never a booking limit.
     */
    certifiedTotalPersons: integer("certified_total_persons"),
    /**
     * The boat's paper clocks as shop-local dates; each informs ahead (90 days for inspection, 60 for
     * the others). The shop types the next date over the last.
     */
    inspectionDueOn: date("inspection_due_on"),
    /**
     * The certificate's own expiry, apart from the annual inspection; either lapsing grounds the boat.
     */
    coiExpiresOn: date("coi_expires_on"),
    registrationExpiresOn: date("registration_expires_on"),
    insuranceExpiresOn: date("insurance_expires_on"),
    /**
     * **The boat's radio identity**, per hull so two boats never share an MMSI on the emergency card.
     * Null falls back to the shop's vessel line. MMSI is nine digits; the call sign is upper-cased.
     */
    callSign: text("call_sign"),
    mmsi: text("mmsi"),
    /**
     * **The channel the boat works on**, printed on the emergency card (`normalizeWorkingChannel`).
     */
    workingChannel: text("working_channel"),
    /**
     * **The hull in the yard** (glossary "Out of service"): an inclusive shop-local window. Departures
     * inside it are refused; ones already there warn. Null is in service.
     */
    outOfServiceFrom: date("out_of_service_from"),
    outOfServiceUntil: date("out_of_service_until"),
    outOfServiceReason: text("out_of_service_reason"),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Soft delete (ADR 20260820-every-delete-is-soft): `trips.boat_id` would set null and erase which
     * vessel sailed every past departure.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("boats_shop_id_idx").on(table.shopId),
    // Live rows only.
    index("boats_shop_live_idx").on(table.shopId).where(sql`${table.deletedAt} is null`),
    check(
      "boats_certified_passengers_positive",
      sql`${table.certifiedPassengers} is null or ${table.certifiedPassengers} between 1 and 999`,
    ),
    check("boats_mmsi_nine_digits", sql`${table.mmsi} is null or ${table.mmsi} ~ '^[0-9]{9}$'`),
    check(
      "boats_working_channel_short",
      sql`${table.workingChannel} is null or char_length(${table.workingChannel}) between 1 and 16`,
    ),
    check(
      "boats_certified_total_persons_positive",
      sql`${table.certifiedTotalPersons} is null or ${table.certifiedTotalPersons} between 1 and 999`,
    ),
    check(
      "boats_out_of_service_window",
      sql`(${table.outOfServiceFrom} is null) = (${table.outOfServiceUntil} is null)
        and (${table.outOfServiceFrom} is null or ${table.outOfServiceFrom} <= ${table.outOfServiceUntil})`,
    ),
    check(
      "boats_out_of_service_reason",
      sql`${table.outOfServiceReason} is null
        or (${table.outOfServiceFrom} is not null and char_length(${table.outOfServiceReason}) between 1 and 120)`,
    ),
    // Passengers are some of the persons aboard (`boatSeatsRefusal`).
    check(
      "boats_certified_passengers_within_total",
      sql`${table.certifiedPassengers} is null or ${table.certifiedTotalPersons} is null or ${table.certifiedPassengers} <= ${table.certifiedTotalPersons}`,
    ),
    uniqueIndex("boats_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **A lens is the shop's own word for a kind of day** (ADR 20260904-reef-all-the-way-down): the
 * shop's prose, never translated. The slug is derived once and never rewritten.
 */
export const tripLenses = pgTable(
  "trip_lenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** Also the rail's order. */
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Soft delete (ADR 20260820-every-delete-is-soft): past departures keep their lens.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("trip_lenses_shop_live_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex("trip_lenses_shop_slug_key")
      .on(table.shopId, table.slug)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex("trip_lenses_shop_id_id_unique").on(table.shopId, table.id),
  ],
);
