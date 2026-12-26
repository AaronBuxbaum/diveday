// @vitest-environment node

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { groupOfFourOnABoatOfFour, HOLD_MS } from "@/db/trips/group-hold-lapse.test-support";
import { heldSeatCounts } from "@/db/trips/trips";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking } from "./cancel";
import { createBooking } from "./create";
import { restoreBooking } from "./restore";

const ctx = fileScopedShopContext();

describe("restoreBooking on a boat a lapsed group hold was filling", () => {
  it("restores a removed diver into a lapsed seat, and lapses the holds first", async () => {
    const { db, shop } = ctx;
    const { trip, seatId } = await groupOfFourOnABoatOfFour(ctx);
    await cancelBooking(db, shop.id, seatId);
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Jon Undone",
    });
    if (!seat.ok) throw new Error("the diver to restore was not seated");
    await cancelBooking(db, shop.id, seat.bookingId);
    await db.update(tripsWithDeleted).set({ capacity: 3 }).where(eq(tripsWithDeleted.id, trip.id));
    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe("trip_full");
    advanceClock(HOLD_MS);
    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe("restored");
    expect(await heldSeatCounts(db, shop.id, trip.id)).toEqual({ aboard: 1, divers: 1 });
  });
});
