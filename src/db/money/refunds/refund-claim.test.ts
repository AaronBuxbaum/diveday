import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { paymentOperationIntents } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import { claimBookingRefund } from "./refund-claim";

const ctx = fileScopedShopContext();

it("finds no seat for another shop, and starts no refund of it", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  expect(
    await claimBookingRefund(ctx.db, { shopId: randomUUID(), bookingId: two.bookingId }, () =>
      Promise.reject(new Error("decided on a seat it cannot see")),
    ),
  ).toEqual({ status: "not_found" });
  expect(
    await ctx.db
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.bookingId, two.bookingId)),
  ).toEqual([]);
});
