import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { lockSeat, lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb } from "@/db/client";
import { setBookingPayment } from "@/db/money/payments";
import { claimBookingRefund } from "@/db/money/refunds/cancellation";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { startTipCheckout } from "@/db/money/tips";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import * as bounds from "./lock-bounds";

vi.mock("./lock-bounds", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lock-bounds")>();
  return { ...real, boundLockWaits: vi.fn(real.boundLockWaits) };
});

async function lockTimeout(db: AppDb): Promise<string> {
  const result = await db.execute(sql`show lock_timeout`);
  const rows = Array.isArray(result) ? result : (result as { rows: unknown[] }).rows;
  return (rows[0] as { lock_timeout: string }).lock_timeout;
}

async function seat(db: AppDb, shopId: string, email?: string) {
  const startsAt = new Date(Date.UTC(2031, 5, 3, 13));
  const trip = await createTrip(db, {
    shopId,
    title: "Bounded",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 4,
  });
  if (!trip) throw new Error("trip not created");
  const party = await createBookingParty(db, [
    { actor: "staff" as const, shopId, tripId: trip.id, fullName: "Bounded Diver", email },
  ]);
  if (!party.ok) throw new Error(`seat refused: ${party.reason}`);
  return party.bookings[0].bookingId;
}

describe("boundLockWaits", () => {
  const ctx = fileScopedShopContext();
  const spy = vi.mocked(bounds.boundLockWaits);

  beforeEach(async () => {
    // Every test runs inside one transaction; start each from the server default.
    await ctx.db.execute(sql`set local lock_timeout = 0`);
    spy.mockClear();
  });

  it("sets the transaction's lock_timeout to five seconds", async () => {
    expect(await lockTimeout(ctx.db)).toBe("0");
    await bounds.boundLockWaits(ctx.db);
    expect(await lockTimeout(ctx.db)).toBe("5s");
  });

  it("is applied by the booking transaction", async () => {
    await seat(ctx.db, ctx.shop.id);
    expect(spy).toHaveBeenCalled();
    expect(await lockTimeout(ctx.db)).toBe("5s");
  });

  it("is applied by lockSeat, the counter's seat lock", async () => {
    const bookingId = await seat(ctx.db, ctx.shop.id);
    await ctx.db.execute(sql`set local lock_timeout = 0`);
    await lockSeat(ctx.db, { shopId: ctx.shop.id, bookingId });
    expect(await lockTimeout(ctx.db)).toBe("5s");
  });

  it("is applied by lockSeatsInOrder, the checkout's seat lock", async () => {
    const bookingId = await seat(ctx.db, ctx.shop.id);
    await ctx.db.execute(sql`set local lock_timeout = 0`);
    await ctx.db.transaction(async (tx) => {
      await lockSeatsInOrder(tx, [bookingId]);
      expect(await lockTimeout(tx as unknown as AppDb)).toBe("5s");
    });
  });

  it("is applied by the payment lock every booking_payments write takes", async () => {
    const bookingId = await seat(ctx.db, ctx.shop.id);
    spy.mockClear();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId,
      status: "paid",
      amountCents: 10_000,
      currency: "usd",
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("is applied by the tip transaction that holds a seat across Stripe", async () => {
    await upsertShopStripeAccount(ctx.db, ctx.shop.id, "acct_bounded");
    await setShopStripeAccountStatus(ctx.db, "acct_bounded", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const bookingId = await seat(ctx.db, ctx.shop.id, "bounded-diver@example.com");
    await ctx.db.execute(sql`set local lock_timeout = 0`);
    spy.mockClear();
    const outcome = await startTipCheckout(
      ctx.db,
      {
        shopId: ctx.shop.id,
        bookingId,
        amountCents: 1000,
        successUrl: "https://diveday.example/recap/tok?tip=paid",
        cancelUrl: "https://diveday.example/recap/tok?tip=cancelled",
        lineDescription: "Tip",
      },
      fakeCheckout(),
    );
    expect(outcome.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await lockTimeout(ctx.db)).toBe("5s");
  });

  it("is applied by the refund claim that holds a seat across Stripe", async () => {
    const bookingId = await seat(ctx.db, ctx.shop.id);
    await ctx.db.execute(sql`set local lock_timeout = 0`);
    spy.mockClear();
    const claim = await claimBookingRefund(
      ctx.db,
      { shopId: ctx.shop.id, bookingId },
      async () => ({ proceed: false, outcome: "nothing" }),
    );
    expect(claim).toEqual({ status: "refused", outcome: "nothing" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await lockTimeout(ctx.db)).toBe("5s");
  });
});

describe("isLockWaitRefusal", () => {
  it("finds 55P03 under drizzle's wrapper, and nothing else", () => {
    const driver = Object.assign(new Error("canceling statement due to lock timeout"), {
      code: "55P03",
    });
    expect(bounds.isLockWaitRefusal(new Error("Failed query", { cause: driver }))).toBe(true);
    expect(bounds.isLockWaitRefusal(driver)).toBe(true);
    const deadlock = Object.assign(new Error("deadlock detected"), { code: "40P01" });
    expect(bounds.isLockWaitRefusal(new Error("Failed query", { cause: deadlock }))).toBe(false);
    expect(bounds.isLockWaitRefusal(new Error("plain"))).toBe(false);
    expect(bounds.isLockWaitRefusal(undefined)).toBe(false);
  });
});
