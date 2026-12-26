import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import { confirmBookingIdentity } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings } from "@/db/schema/index";
import { seedDemo } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { checkInBooking } from "@/features/boarding/check-in";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { getTripRoster, listStaff } from "./trips";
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
  return {
    shopId: shop.id,
    tripId: trip.id,
    actorPersonId: mustExist(boss, "a staffer").person.id,
    bookingId,
    otherBookingId: mustExist(other, "another seat").booking.id,
  };
}

describePostgres("a confirm that waits for its seat while the boat boards", () => {
  it("lets a departure tap for another diver through", async () => {
    const pg = await postgresTestDb();
    const { shopId, tripId, actorPersonId, bookingId, otherBookingId } = await boatLeavingSoon(
      pg.db,
    );
    let confirming: Promise<unknown> | undefined;
    await pg.connect().transaction(async (tx) => {
      await tx.execute(sql`select id from bookings where id = ${bookingId} for update`);
      confirming = confirmBookingIdentity(pg.connect(), { shopId, bookingId, actorPersonId });
      confirming.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      const marked = recordRollCall(pg.connect(), {
        shopId,
        tripId,
        bookingId: otherBookingId,
        recordedByPersonId: actorPersonId,
        checkpoint: "departure",
        status: "not_boarded",
        source: "live",
      });
      marked.catch(() => undefined);
      const stillWaiting = new Promise((resolve) => setTimeout(resolve, 3_000, "still waiting"));
      expect(await Promise.race([marked, stillWaiting])).toMatchObject({ ok: true });
    });
    expect(await confirming).toBe(true);
  });

  it.each(["mark", "check in"])(
    "settles a %s and a confirm racing for the same seat",
    async (tap) => {
      const pg = await postgresTestDb();
      const { shopId, tripId, actorPersonId, bookingId } = await boatLeavingSoon(pg.db);
      const seat = { shopId, bookingId, recordedByPersonId: actorPersonId };
      let tapped: Promise<unknown> | undefined;
      let confirming: Promise<unknown> | undefined;
      await pg.connect().transaction(async (tx) => {
        await tx.execute(sql`select id from bookings where id = ${bookingId} for update`);
        tapped =
          tap === "mark"
            ? recordRollCall(pg.connect(), {
                ...seat,
                tripId,
                checkpoint: "departure",
                status: "not_boarded",
                source: "live",
              })
            : checkInBooking(pg.connect(), seat);
        tapped.catch(() => undefined);
        await waitForLockWaiters(pg.db, 1);
        confirming = confirmBookingIdentity(pg.connect(), { shopId, bookingId, actorPersonId });
        confirming.catch(() => undefined);
        await waitForLockWaiters(pg.db, 2);
      });
      const settled = await Promise.allSettled([tapped, confirming]);
      expect(settled.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    },
  );
});
