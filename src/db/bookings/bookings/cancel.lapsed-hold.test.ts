import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { bookVisitor, seededContextFor } from "../bookings.test-support";
import { cancelBookingRow } from "./cancel";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);
const HOUR = 3_600_000;

async function seatHeldUntil(groupHoldUntil: Date | null) {
  const { db, shop, open } = await seededContext();
  const booked = await bookVisitor(db, shop.id, open.id);
  if (!booked.ok) throw new Error("setup booking failed");
  await db.update(bookings).set({ groupHoldUntil }).where(eq(bookings.id, booked.bookingId));
  const lapse = (now: Date) =>
    cancelBookingRow(db, { shopId: shop.id, bookingId: booked.bookingId, now, expireHold: true });
  const status = async () =>
    (await db.select().from(bookings).where(eq(bookings.id, booked.bookingId)))[0]?.status;
  return { lapse, status };
}

describe("cancelBookingRow lapsing a payment hold", () => {
  it("leaves a seat that holds no deadline alone", async () => {
    const { lapse, status } = await seatHeldUntil(null);
    expect(await lapse(nowDate())).toEqual({ ok: false, reason: "not_found" });
    expect(await status()).toBe("booked");
  });

  it("keeps the seat until the deadline, and releases it at the deadline, once", async () => {
    const until = new Date(nowDate().getTime() + HOUR);
    const { lapse, status } = await seatHeldUntil(until);
    expect(await lapse(new Date(until.getTime() - 1))).toEqual({ ok: false, reason: "not_found" });
    expect(await status()).toBe("booked");
    expect(await lapse(until)).toMatchObject({ ok: true });
    expect(await status()).toBe("cancelled");
    expect(await lapse(until)).toEqual({ ok: false, reason: "not_found" });
  });
});
