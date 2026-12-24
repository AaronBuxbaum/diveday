import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripsWithDeleted, waiverTemplates } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { charterContext, markSeat, seatBlockerCodes } from "@/test/training-mark-context";
import { getBookingReadiness, listTripReadiness } from "./load";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000001";

async function seatAt(shopId: string) {
  const trip = await insertTrip(ctx.db, shopId);
  const person = await insertPerson(ctx.db, shopId);
  return insertBooking(ctx.db, { shopId, tripId: trip.id, personId: person.id });
}

describe("one seat's readiness", () => {
  it("is nothing for a seat this shop does not have, and for one that was cancelled", async () => {
    const { db, shop } = ctx;
    const seat = await seatAt(shop.id);
    expect(await getBookingReadiness(db, shop.id, seat.id)).not.toBeNull();
    expect(await getBookingReadiness(db, shop.id, NOBODY)).toBeNull();
    expect(await getBookingReadiness(db, NOBODY, seat.id)).toBeNull();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat.id));
    expect(await getBookingReadiness(db, shop.id, seat.id)).toBeNull();
  });

  it("still asks for a release at a shop that has written none yet", async () => {
    const { db } = ctx;
    const shop = await insertShop(db, { name: "No Release Yet" });
    const seat = await seatAt(shop.id);
    expect(await db.$count(waiverTemplates, eq(waiverTemplates.shopId, shop.id))).toBe(0);
    const [row] = await listTripReadiness(db, shop.id, seat.tripId);
    expect(row?.readiness.status).toBe("blocked");
  });
});

it("lets no training mark stand on a departure that was deleted", async () => {
  const charter = await charterContext(ctx);
  expect(await markSeat(charter)).toMatchObject({ ok: true });
  expect(await seatBlockerCodes(charter)).not.toContain("training_mark_invalid");
  await ctx.db
    .update(tripsWithDeleted)
    .set({ deletedAt: nowDate() })
    .where(eq(tripsWithDeleted.id, charter.charter.id));
  expect(await seatBlockerCodes(charter)).toContain("training_mark_invalid");
});
