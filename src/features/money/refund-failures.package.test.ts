import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  releasePackageCoverageForBooking,
  settleConfirmedPackageCoverage,
} from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { GEAR_CENTS, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();

describe("a gear refund that fails on a seat a dive package paid for", () => {
  it.each([
    { dives: "are still spent", released: false, status: "paid" },
    { dives: "went back", released: true, status: "deposit_paid" },
  ])("reads $status when the dives $dives", async ({ released, status }) => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    const { shopId } = world;
    const bookingId = world.seatIds.ana;
    const { personId } = firstRow(
      await ctx.db.select().from(bookings).where(eq(bookings.id, bookingId)),
      "Ana's seat",
    );
    await world.payForGear(ctx.db);
    advanceClock();
    await settleConfirmedPackageCoverage(ctx.db, { shopId, bookingId, personId });
    expect(await getBookingPayment(ctx.db, shopId, bookingId)).toMatchObject({ status: "paid" });
    await world.refundGear(ctx.db);
    advanceClock();
    if (released) await releasePackageCoverageForBooking(ctx.db, shopId, bookingId);
    await world.gearRefundFailed(ctx.db);
    expect(await getBookingPayment(ctx.db, shopId, bookingId)).toMatchObject({
      status,
      amountCents: GEAR_CENTS,
      provider: "stripe",
    });
  });
});
