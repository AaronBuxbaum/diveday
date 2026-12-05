import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, courses, people, shops, trips } from "@/db/schema/index";
import { liveTrip, seatHeld } from "@/db/trips/trips";
import { courseMaterialsDoneByPerson } from "@/features/training/course-materials";

import { agencyCheckOffered } from "@/lib/certifications/agency-check";
import { type ElearningQuery, elearningCheckQuery } from "@/lib/training/elearning-check";

/**
 * One course seat the DiveDay browser extension may check against the
 * agency's eLearning page (H-20261008-padi-elearning-check), and what it would search for: a live seat
 * (booked or checked in) on a live course session at this shop, held by a live
 * person, on a course from an agency whose eLearning the extension reads, at
 * a shop that turned that agency's checks on (`agencyCheckOffered`).
 * `materialsDone` says whether the student's learning materials are already
 * ticked, and `materialsDoneBy` by whom, read the way the roster reads them
 * (`courseMaterialsDoneByPerson`: the person's, across every departure of the
 * course), so a check never re-stamps a colleague's tick and its Undo never
 * takes one back.
 * Null for anything else, including another shop's booking.
 */
export async function seatForElearningCheck(
  db: AppDb,
  input: { shopId: string; tripId: string; bookingId: string },
): Promise<{
  query: ElearningQuery;
  materialsDone: boolean;
  materialsDoneBy: string | null;
  materialsDoneAt: Date | null;
} | null> {
  const [row] = await db
    .select({
      agency: courses.agency,
      courseTitle: courses.title,
      fullName: people.fullName,
      email: people.email,
      personId: bookings.personId,
      courseId: trips.courseId,
      startsAt: trips.startsAt,
      padiChecksEnabled: shops.padiChecksEnabled,
    })
    .from(bookings)
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(courses, eq(courses.id, trips.courseId))
    .innerJoin(people, eq(people.id, bookings.personId))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.tripId, input.tripId),
        eq(bookings.shopId, input.shopId),
        eq(trips.shopId, input.shopId),
        eq(courses.shopId, input.shopId),
        eq(people.shopId, input.shopId),
        seatHeld,
        liveTrip(),
        isNull(people.deletedAt),
        isNull(people.anonymizedAt),
      ),
    )
    .limit(1);
  // PADI's eLearning waits for the shop's own switch (H-20261014-padi-divechek).
  if (!row || !agencyCheckOffered(row.agency, row)) return null;
  const query = elearningCheckQuery(row);
  if (!query || !row.courseId) return null;
  const done = (
    await courseMaterialsDoneByPerson(db, {
      shopId: input.shopId,
      courseId: row.courseId,
      personIds: [row.personId],
      around: row.startsAt,
    })
  ).get(row.personId);
  return {
    query,
    materialsDone: Boolean(done),
    materialsDoneBy: done?.byPersonId ?? null,
    materialsDoneAt: done?.at ?? null,
  };
}
