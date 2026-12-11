import { describe, expect, it } from "vitest";
import { heldSeatCounts } from "@/db/trips/trips-queries";
import { fileScopedShopContext } from "@/test/db";
import { departedTwoSeatBoat } from "@/test/dock-sightings";
import { settleDockObservations } from "./no-show";
import { turnBookingAway } from "./turn-away";

const ctx = fileScopedShopContext();

describe("a turn-away spends the sightings of the seat it releases", () => {
  it("frees the seat and keeps the diver ashore when an old They're here was still open on it", async () => {
    const { db, shop } = ctx;
    const dock = await departedTwoSeatBoat(db, shop.id);
    const { early } = await dock.heldAgainUnderAnOldSighting();
    expect(await dock.openSightings([early])).toHaveLength(1);

    const turned = await turnBookingAway(db, { ...dock.asStaff(early), reason: "waiver" });
    await settleDockObservations(db, { shopId: shop.id, tripId: dock.tripId, by: "desk" });

    expect(turned).toMatchObject({ ok: true });
    expect(await dock.openSightings([early])).toEqual([]);
    expect(await dock.statusOf(early)).toBe("no_show");
    expect(await heldSeatCounts(db, shop.id, dock.tripId)).toEqual({ aboard: 1, divers: 1 });
  });

  it("leaves another diver's waiting sighting standing", async () => {
    const { db, shop } = ctx;
    const dock = await departedTwoSeatBoat(db, shop.id);
    const { first, late } = await dock.waitingBehindAFullBoat();

    expect(await turnBookingAway(db, { ...dock.asStaff(first), reason: "waiver" })).toMatchObject({
      ok: true,
    });

    expect(await dock.openSightings([late])).toEqual([{ bookingId: late, code: "trip_full" }]);
  });
});
