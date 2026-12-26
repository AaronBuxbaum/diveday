import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkoutBookingsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  GEAR_CENTS,
  type MoneyWorld,
  openMoneyWorld,
} from "@/test/seat-money-world";
import { getTripMoney } from "./store";

const ctx = fileScopedShopContext();

const PAID_BY = {
  "a gear invoice": (world: MoneyWorld) => world.payForGear(ctx.db),
  "a gear invoice, part refunded by card": async (world: MoneyWorld) => {
    await world.payForGear(ctx.db);
    await world.refundGear(ctx.db, 1_000);
  },
  "a checkout with gear": async (world: MoneyWorld) => {
    await ctx.db
      .update(checkoutBookingsOfEitherPurpose)
      .set({ tripCents: DEPOSIT_CENTS - 1_000, gearCents: 1_000 })
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, world.chargeIds.deposit));
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  },
};

const HELD = {
  "a gear invoice": GEAR_CENTS,
  "a gear invoice, part refunded by card": GEAR_CENTS - 1_000,
  "a checkout with gear": 1_000,
};

describe("rental gear paid for by", () => {
  it.each([
    "a gear invoice",
    "a gear invoice, part refunded by card",
    "a checkout with gear",
  ] as const)(
    "%s leaves the card once the money is handed back and the seat booked again",
    async (paidBy) => {
      const world = await openMoneyWorld(ctx, { seats: ["ana"] });
      const rental = async () => {
        const money = await getTripMoney(
          ctx.db,
          { id: world.shopId, currency: "usd" },
          world.tripId,
        );
        return { cents: money.rentalCents, guests: money.rentalGuests };
      };
      await PAID_BY[paidBy](world);
      expect(await rental()).toEqual({ cents: HELD[paidBy], guests: 1 });

      await world.cancel(ctx.db, "ana", () => "refused");
      await world.returnAfterCancel(ctx.db, "ana");
      await world.restore(ctx.db, "ana");
      expect(await rental()).toEqual({ cents: 0, guests: 0 });
    },
  );
});
