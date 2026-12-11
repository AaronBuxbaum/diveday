import { describe, expect, it } from "vitest";
import { restoreBooking } from "@/db/bookings/bookings";
import { heldSeatCounts } from "@/db/trips/trips-queries";
import { fileScopedShopContext } from "@/test/db";
import { departedTwoSeatBoat } from "@/test/dock-sightings";
import { markBookingNoShow, settleDockObservations } from "./no-show";

const ctx = fileScopedShopContext();

describe("a no-show spends the sightings of the seat it releases", () => {
  it("frees the seat for the walk-up when an old They're here was still open on it", async () => {
    const { db, shop } = ctx;
    const dock = await departedTwoSeatBoat(db, shop.id);
    const { early, walkUp } = await dock.heldAgainUnderAnOldSighting();
    expect(await dock.openSightings([early])).toHaveLength(1);

    expect(await markBookingNoShow(db, dock.asStaff(early))).toMatchObject({ ok: true });

    expect(await dock.openSightings([early])).toEqual([]);
    expect(await heldSeatCounts(db, shop.id, dock.tripId)).toEqual({ aboard: 1, divers: 1 });
    expect(await restoreBooking(db, shop.id, walkUp)).toBe("restored");
  });

  it("is not put back on the boat by the next settle pass", async () => {
    const { db, shop } = ctx;
    const dock = await departedTwoSeatBoat(db, shop.id);
    const { early } = await dock.heldAgainUnderAnOldSighting();
    expect(await dock.openSightings([early])).toHaveLength(1);
    await markBookingNoShow(db, dock.asStaff(early));

    await settleDockObservations(db, { shopId: shop.id, tripId: dock.tripId, by: "desk" });

    expect(await dock.statusOf(early)).toBe("no_show");
  });

  it("leaves another diver's waiting sighting standing", async () => {
    const { db, shop } = ctx;
    const dock = await departedTwoSeatBoat(db, shop.id);
    const { first, late } = await dock.waitingBehindAFullBoat();

    expect(await markBookingNoShow(db, dock.asStaff(first))).toMatchObject({ ok: true });

    expect(await dock.openSightings([late])).toEqual([{ bookingId: late, code: "trip_full" }]);
  });
});
