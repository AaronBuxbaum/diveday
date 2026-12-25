import { eq } from "drizzle-orm";
import { recordShopActivity, recordShopActivityWithin } from "@/db/day/shop-activity";
import { sharedWelcomeSeatsByTrip } from "@/db/day/welcome-cues";
import { bookings } from "@/db/schema";
import { call, type Scene, scene } from "../scene";

const refundOf = (orderId: string) => ({ code: "order_refunded" as const, orderId });

export const DAY_SCENES: readonly Scene[] = [
  scene(
    (db, a) =>
      db.update(bookings).set({ welcomeSharedAt: a.now }).where(eq(bookings.id, a.bookingId)),
    ({ shopId, staffId }, _arranged, a) => [
      call(sharedWelcomeSeatsByTrip, shopId, [a.tripId]),
      call(recordShopActivity, { shopId, actorPersonId: staffId, write: refundOf(a.orderId) }),
      call(recordShopActivityWithin, {
        shopId,
        actorPersonId: staffId,
        write: refundOf(a.orderId),
      }),
    ],
  ),
];
