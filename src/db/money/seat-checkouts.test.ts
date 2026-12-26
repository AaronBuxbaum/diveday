import { expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { seatHeldFromCheckout, seatsHeldFromCheckouts } from "./seat-checkouts";

const ctx = fileScopedShopContext();
const ANOTHER_SHOP = "00000000-0000-4000-8000-000000000000";

it("says what each checkout still holds on the seat", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  const deposit = { id: two.checkoutIds.deposit };
  const balance = { id: two.checkoutIds.balance };
  const heldBy = (checkout: { id: string }, shopId = two.shopId) =>
    seatHeldFromCheckout(ctx.db, shopId, two.bookingId, checkout);
  expect(await heldBy(deposit)).toBeNull();

  await two.pay("deposit");
  expect((await heldBy(balance))?.heldCents).toBe(0);
  await two.pay("balance");
  await two.refunded("deposit", 1_000);

  const held = await seatsHeldFromCheckouts(ctx.db, two.shopId, [
    { bookingId: two.bookingId, checkout: balance },
    { bookingId: two.bookingId, checkout: deposit },
  ]);
  expect(held.map((each) => each?.heldCents)).toEqual([BALANCE_CENTS, DEPOSIT_CENTS - 1_000]);
  expect(held[0]?.seat).toMatchObject({ id: (await two.seat())?.id, status: "partly_refunded" });
  expect(await heldBy(deposit, ANOTHER_SHOP)).toBeNull();
});
