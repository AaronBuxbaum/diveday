import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { formBuddyTeam } from "@/db/boarding/buddy-teams";
import { recordCrewRollCall } from "@/db/boarding/manifests";
import { confirmBookingIdentity } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, tripAssignments } from "@/db/schema/index";
import { seedDemo } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { recordTripStage } from "@/features/trips/trip-stages";
import { mustExist } from "@/lib/platform/must-exist";
import { keysOf } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { changeTripCrewOutcome, getTripRoster, listStaff } from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

async function boatLeavingSoon(db: AppDb) {
  await seedDemo(db, "lean");
  const shop = mustExist(await getShopBySlug(db, "blue-mantis"), "the demo shop");
  const trip = mustExist(
    (await upcomingTripsWithCounts(db, shop.id)).find((row) =>
      row.title.startsWith("Two-Tank Reef — Molasses"),
    ),
    "the seeded boat",
  );
  const [boss] = await listStaff(db, shop.id);
  const [held, other] = await getTripRoster(db, shop.id, trip.id);
  const bookingId = mustExist(held, "a seat").booking.id;
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Jo Harbor" })
    .where(eq(bookings.id, bookingId));
  const roster = await getTripRoster(db, shop.id, trip.id);
  const staff = await listStaff(db, shop.id);
  return {
    third: mustExist(roster[2], "a third seat").booking.id,
    staffIds: staff.map((row) => row.person.id),
    shopId: shop.id,
    tripId: trip.id,
    actorPersonId: mustExist(boss, "a staffer").person.id,
    bookingId,
    otherBookingId: mustExist(other, "another seat").booking.id,
  };
}

/** While a confirm waits for its one seat, which of the crew's other taps get an answer within 3 seconds? */
describePostgres("a confirm that waits for its seat, and the rest of the crew's taps", () => {
  const taps = {
    "we are underway": (db: AppDb, b: Boat) =>
      recordTripStage(db, {
        shopId: b.shopId,
        tripId: b.tripId,
        stage: "underway",
        recordedByPersonId: b.actorPersonId,
      }),
    "crew roll call": (db: AppDb, b: Boat) =>
      recordCrewRollCall(db, {
        shopId: b.shopId,
        tripId: b.tripId,
        personId: b.crewId,
        recordedByPersonId: b.actorPersonId,
        checkpoint: "departure",
        status: "boarded",
      }),
    "form a buddy team": (db: AppDb, b: Boat) =>
      formBuddyTeam(db, {
        shopId: b.shopId,
        tripId: b.tripId,
        members: [
          { kind: "diver", bookingId: b.otherBookingId },
          { kind: "diver", bookingId: b.third },
        ],
        recordedByPersonId: b.actorPersonId,
      }),
    "swap a crew member": (db: AppDb, b: Boat) =>
      changeTripCrewOutcome(db, b.shopId, b.tripId, {
        operation: "unassign",
        personId: b.crewId,
      }),
  };
  type Boat = Awaited<ReturnType<typeof boatLeavingSoon>> & { crewId: string };

  it.each(keysOf(taps))("answers: %s", async (name) => {
    const pg = await postgresTestDb();
    const boat = await boatLeavingSoon(pg.db);
    const [crew] = await pg.db
      .select({ id: tripAssignments.personId })
      .from(tripAssignments)
      .where(eq(tripAssignments.tripId, boat.tripId));
    const b = { ...boat, crewId: mustExist(crew, "a crew member").id };
    let confirming: Promise<unknown> | undefined;
    let answer: unknown;
    await pg.connect().transaction(async (tx) => {
      // What a message being sent to this diver does to their seat.
      await tx.execute(sql`select id from bookings where id = ${b.bookingId} for share`);
      confirming = confirmBookingIdentity(pg.connect(), b);
      confirming.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      const tapped = taps[name](pg.connect(), b).catch((error: unknown) => `threw ${error}`);
      const late = new Promise((resolve) => setTimeout(resolve, 3_000, "still waiting"));
      answer = await Promise.race([tapped, late]);
    });
    expect(await confirming).toBe(true);
    // Any answer will do, a refusal included: what fails is silence.
    expect(answer).not.toBe("still waiting");
    expect(String(answer)).not.toContain("threw");
  });
});
