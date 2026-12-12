import {
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { BoatPaperRecord, BoatRadioRecord, BoatSafetyNotice } from "@/lib/safety/boat-safety";
import { sameShopKey } from "./columns";
import { shops } from "./core";
import { boats, tripsWithDeleted } from "./trips";

/**
 * **The boat's papers and kit notices as they stood at the departure
 * checkpoint**. The live boat-safety section reads
 * the boat as it is *now*, so once a departure has sailed it is hidden: paper
 * dates are typed over when renewed and kit moves between hulls. This is the
 * record the departure log and its incident export read instead.
 *
 * One row per departure, rewritten by each departure-checkpoint roll-call
 * write until the boat sails (`hasSailed`) and never after, so it holds what
 * the crew had in front of them as the boat left. No row means nobody recorded
 * roll call at the departure checkpoint before it sailed, which the log says.
 *
 * `papers` keeps the certificate's limits and every paper date verbatim;
 * `notices` keeps the codes the pre-departure check raised about papers and
 * kit (never the head-count lines, which the roll call itself records), worded
 * at render time like every other code on that document.
 */
export const departureBoatSafetySnapshots = pgTable(
  "departure_boat_safety_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id),
    boatId: uuid("boat_id")
      .notNull()
      .references(() => boats.id),
    /** The hull's name then: a boat renamed later still reads as it sailed. */
    boatName: text("boat_name").notNull(),
    /** The departure's own local day the notices were judged on. */
    judgedOn: date("judged_on").notNull(),
    /**
     * The scheduled departure instant this record belongs to. Rebound only
     * by an unsailed reschedule; kept sailed evidence never follows a later
     * schedule edit. Null means the safety provenance is unknown, so the
     * existing record cannot safely be rewritten.
     */
    departureStartsAt: timestamp("departure_starts_at", { withTimezone: true }),
    papers: jsonb("papers").$type<BoatPaperRecord>().notNull(),
    /**
     * The radio identity the emergency card printed for this departure (call
     * sign, MMSI, working channel), written at the
     * same checkpoint as `papers`. A snapshot kept before it existed reads
     * every fact as not recorded.
     */
    radio: jsonb("radio")
      .$type<BoatRadioRecord>()
      .notNull()
      .default({ callSign: null, mmsi: null, workingChannel: null }),
    notices: jsonb("notices").$type<BoatSafetyNotice[]>().notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("departure_boat_safety_snapshots_trip_idx").on(table.tripId),
    index("departure_boat_safety_snapshots_shop_idx").on(table.shopId),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.boatId, boats),
  ],
);
