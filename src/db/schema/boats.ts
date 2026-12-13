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
     * **Total people allowed aboard the boat**, including passengers and crew.
     * The stored number is kept as entered and interpreted this way; at booking
     * time one place is reserved for every assigned crew member. It is not a
     * passenger-seat count. `trips.capacity` remains the passenger-place cap.
     */
    capacity: integer("capacity").notNull(),
    /**
     * One line the shop says about the boat on its storefront (Harbor — ADR
     * 20260901-diveday-reimagined, decision 2: the boats section is a name, a
     * capacity and the shop's own sentence). Optional; a hull with none is
     * listed by name and seats alone, never with DiveDay filler.
     */
    description: text("description"),
    /** The shop's public photograph of this hull. */
    photoUrl: text("photo_url"),
    /**
     * **The vessel's legal passenger ceiling**, as printed on its Coast Guard
     * Certificate of Inspection (or the shop's own flag state's equivalent).
     * Not `capacity` above: that is the total people aboard including crew,
     * while this is the passenger-only number a boarding officer counts
     * against. Optional, because a shop that has not typed it in has said
     * nothing, and nothing reads a missing limit as zero.
     *
     * **A ceiling on what is sold** (H-20261009-certificate-caps-seats): a boat save is refused when an
     * upcoming departure still sells more seats than it, and a departure
     * may not sell more seats than it (`boatSeatsRefusal`, `tripDetailsPatch`),
     * and the booking transaction never sells past it (`sellableCapacity`).
     * A row saved over it before H-20261009-certificate-caps-seats
     * keeps its row until its next save; the fleet row says so in danger ink,
     * and the manifest still says when the people booked aboard pass it
     * (`boatSafetyNotices`, `src/lib/safety/boat-safety.ts`). Not a check constraint,
     * for exactly that reason: those rows must keep sailing.
     */
    certifiedPassengers: integer("certified_passengers"),
    /**
     * **Total persons aboard, crew included**, when the certificate prints that
     * limit too. Some flag states, Spain among them, print only this
     * one number. Optional and independent of `certifiedPassengers`: a shop
     * whose certificate carries only a passenger figure is never asked for it.
     *
     * Compared with the boat's total-occupant capacity when the boat is saved;
     * it does not reduce or refuse bookings. Checked again at the manifest:
     * pre-departure check says when the people booked, or counted aboard, plus
     * the crew pass it (`boatSafetyNotices`). It does not participate in the
     * booking limit; only `capacity`, the passenger certificate, and crew
     * reservations define sellable seats.
     */
    certifiedTotalPersons: integer("certified_total_persons"),
    /**
     * The boat's paper clocks, each a shop-local calendar date (no instant in
     * it): when the next safety inspection is due, when the registration runs
     * out, and when the hull insurance does (and `coiExpiresOn` below). Nullable each,
     * and each informs ahead of time: 90 days for the inspection, 60 for the
     * other two (`src/lib/safety/boat-safety.ts`). Stored on the boat rather than as events because the shop
     * renews a document by typing the next date over the last one; the
     * history of a paper is the paper itself.
     */
    inspectionDueOn: date("inspection_due_on"),
    /**
     * When the certificate itself runs out: a Certificate of Inspection
     * carries its own expiry, years apart from the annual inspection above,
     * and either lapsing grounds a passenger vessel. Same shape and same
     * 90-day horizon as the inspection.
     */
    coiExpiresOn: date("coi_expires_on"),
    registrationExpiresOn: date("registration_expires_on"),
    insuranceExpiresOn: date("insurance_expires_on"),
    /**
     * **The boat's radio identity**: its call sign and
     * its MMSI, the two facts a coastguard asks for after the name. Held per
     * hull because a shop with two boats has two of each: the packet's
     * emergency card printed one shop-wide vessel line on every departure, so
     * a boat sailing on Mantis I read Mantis II's MMSI. Optional each; a
     * departure on no boat, or on one with neither, falls back to the shop's
     * own vessel line (`emergencyReferenceForDeparture`). The MMSI is nine
     * digits (ITU-R M.585); the call sign is stored upper-cased.
     */
    callSign: text("call_sign"),
    mmsi: text("mmsi"),
    /**
     * **The channel the boat works on**: "68", printed as "Channel: 68" on its departures'
     * emergency
     * card. Free of the radio identity's fallback rule: a boat with only a
     * channel still prints the shop's vessel line. Optional; normalized by
     * `normalizeWorkingChannel`, and bounded here too.
     */
    workingChannel: text("working_channel"),
    /**
     * **The hull in the yard** (glossary "Out of service"): a
     * shop-local calendar window, both ends inclusive, and the shop's one-line
     * reason ("Hull repaint"). The builder's add and the trip's details refuse
     * to put a departure on the hull for a day inside it (`tripDetailsPatch`;
     * move), and the board warns about a
     * departure already on it. One window per boat, typed
     * over the last like the paper dates; null is in service.
     */
    outOfServiceFrom: date("out_of_service_from"),
    outOfServiceUntil: date("out_of_service_until"),
    outOfServiceReason: text("out_of_service_reason"),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Deleting a hull stamps this and leaves the row (ADR
     * 20260820-every-delete-is-soft). It has to: `trips.boat_id` is
     * `onDelete: "set null"`, so a real delete did not fail loudly — it quietly
     * erased which vessel sailed on **every past departure** that used the
     * boat, which is the first fact an insurer or an incident review asks for.
     *
     * The word on screen is still "Delete"; a shop is never told about this
     * column.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("boats_shop_id_idx").on(table.shopId),
    // Over the live rows only — the fleet list, the board's picker and the
    // capacity check all read this shape, and a deleted hull is not a boat the
    // shop has.
    index("boats_shop_live_idx").on(table.shopId).where(sql`${table.deletedAt} is null`),
    // A certificate that allows nobody aboard is a typo, not a vessel.
    check(
      "boats_certified_passengers_positive",
      sql`${table.certifiedPassengers} is null or ${table.certifiedPassengers} between 1 and 999`,
    ),
    // An MMSI is nine digits; anything else read over the radio is a wrong number.
    check("boats_mmsi_nine_digits", sql`${table.mmsi} is null or ${table.mmsi} ~ '^[0-9]{9}$'`),
    check(
      "boats_working_channel_short",
      sql`${table.workingChannel} is null or char_length(${table.workingChannel}) between 1 and 16`,
    ),
    check(
      "boats_certified_total_persons_positive",
      sql`${table.certifiedTotalPersons} is null or ${table.certifiedTotalPersons} between 1 and 999`,
    ),
    // Both ends or neither, in order: a yard window with one end is no window.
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
    // Passengers are some of the persons aboard: more passengers than persons
    // is a typo, refused at save too (`boatSeatsRefusal`).
    check(
      "boats_certified_passengers_within_total",
      sql`${table.certifiedPassengers} is null or ${table.certifiedTotalPersons} is null or ${table.certifiedPassengers} <= ${table.certifiedTotalPersons}`,
    ),
    uniqueIndex("boats_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **A lens is the shop's own word for a kind of day** — ADR
 * 20260904-reef-all-the-way-down, D02.
 *
 * "Easygoing reef", "Getting comfortable again", "Photography" — a vocabulary
 * the shop writes once and then hangs a departure on, so a diver reading the
 * public schedule can pick the day they want rather than the next open seat.
 * Deliberately the shop's prose rather than a DiveDay taxonomy: the whole
 * value is that it sounds like the shop, and a fixed enum would make every
 * shop's schedule read the same. The cost, stated plainly, is that a lens word
 * is not translated — it is the shop's own sentence, like a boat's line or a
 * site's fit tone.
 *
 * The slug is derived from the name once, on create, and never rewritten: a
 * shop that renames "Easygoing reef" to "Easy reef" must not break the link a
 * diver shared yesterday.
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
    /** Also the rail's order: the order the shop wrote its own vocabulary in. */
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * Deleting a lens stamps this and leaves the row (ADR
     * 20260820-every-delete-is-soft), because `trips.lens_id` points at it and
     * a real delete would erase which kind of day a past departure was. The
     * word on screen is still "Delete".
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
