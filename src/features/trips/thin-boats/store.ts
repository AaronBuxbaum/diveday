import { and, asc, count, eq, gt, isNull, lte } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { bookings, shops, tripsWithDeleted } from "@/db/schema/index";
import { tripPrimarySiteId } from "@/db/trips/trip-primary-site";
import {
  notRehearsal,
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips";

import { sellableSeats } from "@/lib/safety/boat-safety";
import {
  THIN_BOATS_HORIZON_MS,
  THIN_BOATS_SHOWN,
  type ThinBoatNeed,
  thinBoatDealOpen,
  thinBoatNeed,
} from "./rules";

export type ThinBoat = {
  tripId: string;
  title: string;
  startsAt: Date;
  booked: number;
  capacity: number;
  need: ThinBoatNeed;
  /**
   * "Invite past divers" has someone to suggest: a fun dive with a site. A
   * course session never offers it (dive-domain review F2): the people who
   * dived its site are certified divers, the least likely to want the course.
   */
  invitesPastDivers: boolean;
  /** A course session: its door points at the course ladder instead. */
  isCourseSession: boolean;
  /** Close enough to sailing for "Send a last-minute deal" (`thinBoatDealOpen`). */
  dealOpen: boolean;
};

/**
 * **The next two weeks' departures that could use divers**, soonest first
 * (the rule is `thinBoatNeed`). Public, scheduled,
 * real departures only: a private charter is not filled from a quiet day, and
 * a rehearsal is not a boat.
 */
export async function listThinBoats(
  db: DbExecutor,
  shopId: string,
  now: Date,
  limit: number = THIN_BOATS_SHOWN,
): Promise<{ shown: ThinBoat[]; total: number }> {
  // The deal door is the last-minute list's: a shop that switched the list
  // off on the Features page sends no deals (`shops.last_minute_list_enabled`).
  // The invite door is past-diver invites' (`shops.past_diver_invites_enabled`).
  const switchesRead = async () =>
    (
      await db
        .select({ deals: shops.lastMinuteListEnabled, invites: shops.pastDiverInvitesEnabled })
        .from(shops)
        .where(eq(shops.id, shopId))
    )[0] ?? { deals: false, invites: false };
  const [switches, rows] = await queryAll(db, [
    switchesRead,
    () =>
      db
        .select({
          id: tripsWithDeleted.id,
          title: tripsWithDeleted.title,
          startsAt: tripsWithDeleted.startsAt,
          capacity: tripsWithDeleted.capacity,
          minimumBookings: tripsWithDeleted.minimumBookings,
          minimumDecisionHours: tripsWithDeleted.minimumDecisionHours,
          diveSiteId: tripPrimarySiteId(tripsWithDeleted),
          courseId: tripsWithDeleted.courseId,
          certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
          boatCapacity: tripBoatCapacity(tripsWithDeleted),
          assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
          booked: count(bookings.id),
        })
        .from(tripsWithDeleted)
        .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
        .where(
          and(
            and(
              eq(tripsWithDeleted.shopId, shopId),
              notRehearsal(tripsWithDeleted),
              eq(tripsWithDeleted.status, "scheduled"),
              eq(tripsWithDeleted.isPrivate, false),
              gt(tripsWithDeleted.startsAt, now),
              lte(tripsWithDeleted.startsAt, new Date(now.getTime() + THIN_BOATS_HORIZON_MS)),
            ),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
        .groupBy(tripsWithDeleted.id)
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        ),
  ]);

  const thin = rows.flatMap((row) => {
    const capacity = sellableSeats(
      row.capacity,
      row.certifiedPassengers,
      row.boatCapacity,
      row.assignedCrewCount,
    );
    const need = thinBoatNeed({ ...row, capacity }, now);
    return need
      ? [
          {
            tripId: row.id,
            title: row.title,
            startsAt: row.startsAt,
            booked: row.booked,
            capacity,
            need,
            invitesPastDivers: switches.invites && row.diveSiteId !== null && row.courseId === null,
            isCourseSession: row.courseId !== null,
            dealOpen: switches.deals && thinBoatDealOpen(row.startsAt, now),
          },
        ]
      : [];
  });
  return { shown: thin.slice(0, limit), total: thin.length };
}
