import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripRequirements } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { checkInBooking, undoCheckInBooking } from "@/features/boarding/check-in/store";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertStaff } from "@/test/rows";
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
  const staffer = await insertStaff(db, shop.id, ["divemaster"]);
  const seat = { shopId: shop.id, bookingId: booked.bookingId, recordedByPersonId: staffer.id };
  return { db, seat, tripId: open.id, lapse, status };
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

  it.each(["boarded", "not_boarded"] as const)(
    "never releases a seat the crew marked %s",
    async (mark) => {
      const { db, seat, tripId, lapse, status } = await seatHeldUntil(nowDate());
      await seedRollCallEvidence(db, {
        ...seat,
        tripId,
        status: mark,
        checkpoint: "departure",
        occurredAt: nowDate(),
      });
      expect(await lapse(nowDate())).toEqual({ ok: false, reason: "not_found" });
      expect(await status()).toBe("booked");
    },
  );

  it("never releases a seat the desk checked in, until the check-in is undone", async () => {
    const { db, seat, tripId, lapse, status } = await seatHeldUntil(nowDate());
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null, requiresWaiver: false })
      .where(eq(tripRequirements.tripId, tripId));
    expect(await checkInBooking(db, seat)).toMatchObject({ ok: true });
    expect(await lapse(nowDate())).toEqual({ ok: false, reason: "not_found" });
    expect(await status()).toBe("booked");
    expect(await undoCheckInBooking(db, seat)).toMatchObject({ ok: true });
    expect(await lapse(nowDate())).toMatchObject({ ok: true });
    expect(await status()).toBe("cancelled");
  });
});
