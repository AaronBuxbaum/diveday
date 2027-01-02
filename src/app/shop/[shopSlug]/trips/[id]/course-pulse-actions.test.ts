import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { claimCourseFollowupAction } from "./course-pulse-actions";

const ctx = fileScopedShopContext();

it("refuses a request that is neither a claim nor a release, and leaves the claim standing", async () => {
  const { db, shop } = ctx;
  const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"));
  const session = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find(
    (trip) => trip.courseId,
  );
  if (!owner || !session) throw new Error("the seeded shop has no owner or course session");
  const [student] = await getTripRoster(db, shop.id, session.id);
  if (!student) throw new Error("the seeded course session has no student");
  await signInAsPerson(owner.person.id);
  const ofStudent = eq(bookings.id, student.booking.id);
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Student awaiting identity check" })
    .where(ofStudent);

  const post = (intent: string, expectedRevision: number) => {
    const form = new FormData();
    form.set("intent", intent);
    form.set("expectedRevision", String(expectedRevision));
    const seat = { tripId: session.id, bookingId: student.booking.id };
    return claimCourseFollowupAction(seat, null, form);
  };
  const claimedBy = async () =>
    (await db.select({ by: bookings.courseFollowupByPersonId }).from(bookings).where(ofStudent))[0]
      ?.by;

  expect(await post("claim", 0)).toEqual({ ok: true });
  expect(await post("invalid", 1)).toEqual({ ok: false, reason: "unavailable" });
  expect(await claimedBy()).toBe(owner.person.id);
  expect(await post("release", 1)).toEqual({ ok: true });
  expect(await claimedBy()).toBeNull();
});
