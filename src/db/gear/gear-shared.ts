/**
 * Gear: what every gear module shares — the live-rows filters for units and
 * reservations, and the holder of a reservation. Imported by the `gear-*` siblings only.
 */

import { and, isNull, sql } from "drizzle-orm";
import { asText } from "@/db/platform/sql-values";
import { bookings, gearItems, gearReservations } from "@/db/schema";

/**
 * The register's own live-rows filter (ADR 20260820-every-delete-is-soft).
 * Every read that means "the fleet" carries it; the three that deliberately do
 * not are the deleted-units list this page offers Restore from, one unit's own
 * record (`getGearItemDetail`, which reports the state instead of hiding the
 * row), and the export bundle, where a shop takes everything it owns,
 * tombstones included.
 */
export const liveGearItem = () => isNull(gearItems.deletedAt);

/**
 * **A hold still standing**: neither home (`returned_at`) nor let go
 * (`released_at`). Releasing stamps the row instead of deleting
 * it (ADR 20260820-every-delete-is-soft), so every read and write that means
 * "the open reservations" carries this, exactly the WHERE of the
 * `gear_reservations_no_overlap` exclusion constraint. A reader of returned
 * rows (`returned_at is not null`) already skips a released one, which the
 * `gear_reservations_release_never_left` check keeps unreturned.
 */
export const openGearReservation = () =>
  and(isNull(gearReservations.returnedAt), isNull(gearReservations.releasedAt));

/**
 * Who holds a reservation, as one person id for either holder shape (the
 * `gear_reservations_one_holder` check): the booking's diver for a seat, the
 * row's own `person_id` for a counter rental. A reader that answers "what's
 * out, who has it" joins `people` on this, with `bookings` left-joined, so a
 * counter rental is never invisible. Trip-scoped reads stay booking-only.
 */
export const reservationHolder = () =>
  sql`coalesce(${bookings.personId}, ${gearReservations.personId})`.mapWith(asText);
