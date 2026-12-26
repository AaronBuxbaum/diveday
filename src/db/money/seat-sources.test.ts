import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { bookingPaymentEvents } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import type { ReceiptSource, SeatSourceChange } from "@/lib/money/seat-source";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { openSeatCheckout } from "@/test/seat-checkout";
import { seatAfter } from "./seat-sources";

const ctx = fileScopedShopContext();

async function party() {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Two sources",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: 4,
  });
  if (!trip) throw new Error("departure not created");
  const booked = await createBookingParty(
    db,
    ["ana", "ben"].map((name) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId: trip.id,
      fullName: `${name} source`,
      email: `${name}.source@example.com`,
    })),
  );
  if (!booked.ok) throw new Error(booked.reason);
  const [ana, ben] = booked.bookings.map((booking) => booking.bookingId);
  if (!ana || !ben) throw new Error("party not booked");
  const open = async (name: string) => {
    const checkout = await openSeatCheckout(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingIds: [ana, ben],
      cents: 3_000,
      isDeposit: true,
      accountId: "acct_sources",
      sessionId: `cs_sources_${name}`,
      paymentIntentId: `pi_sources_${name}`,
      settledAt: nowDate(),
    });
    return { checkoutId: checkout.id };
  };
  return { ana, ben, deposit: await open("deposit"), balance: await open("balance") };
}

async function write(
  bookingId: string,
  source: SeatSourceChange,
  status: "deposit_paid" | "partly_refunded" | "unpaid" = "deposit_paid",
) {
  advanceClock();
  return setSeatSource(ctx.db, {
    shopId: ctx.shop.id,
    bookingId,
    status,
    currency: "usd",
    provider: status === "unpaid" ? null : "stripe",
    providerRef: "cs_sources",
    source,
  });
}

async function lines(bookingId: string) {
  const rows = await ctx.db
    .select({
      kind: bookingPaymentEvents.sourceKind,
      checkoutId: bookingPaymentEvents.checkoutId,
      held: bookingPaymentEvents.sourceHeldCents,
    })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.bookingId, bookingId))
    .orderBy(asc(bookingPaymentEvents.seq));
  return rows.map(({ kind, checkoutId, held }) => [checkoutId ?? kind, held]);
}

const lineFor = (bookingId: string, change: SeatSourceChange, shopId = ctx.shop.id) =>
  seatAfter(ctx.db, { shopId, bookingId }, change, "deposit_paid");

const heldAfter = async (bookingId: string, from: ReceiptSource, shopId?: string) =>
  (await lineFor(bookingId, { from, gaveBack: 0 }, shopId)).line.sourceHeldCents;

describe("setSeatSource", () => {
  it("records what each payment still holds beside the seat's total", async () => {
    const { ana, deposit, balance } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    await write(ana, { from: balance, holds: 7_000 });
    await write(ana, { from: deposit, gaveBack: 1_000 }, "partly_refunded");
    await write(ana, { from: deposit, tookBack: 1_000 });
    expect(await lines(ana)).toEqual([
      [deposit.checkoutId, 3_000],
      [balance.checkoutId, 7_000],
      [deposit.checkoutId, 2_000],
      [deposit.checkoutId, 3_000],
    ]);
  });

  it("writes nothing when a message repeats itself", async () => {
    const { ana, deposit } = await party();
    const first = await write(ana, { from: deposit, holds: 3_000 });
    const again = await write(ana, { from: deposit, holds: 3_000 });
    expect(again?.id).toBe(first?.id);
    expect(await lines(ana)).toHaveLength(1);
  });

  it("takes the seat's total from its payments when one gives money back or takes it back", async () => {
    const { ana, deposit } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    await write(ana, { from: deposit, gaveBack: 1_000 });
    expect(await lines(ana)).toEqual([
      [deposit.checkoutId, 3_000],
      [deposit.checkoutId, 2_000],
    ]);
    expect((await getBookingPayment(ctx.db, ctx.shop.id, ana))?.amountCents).toBe(2_000);
    await write(ana, { from: deposit, tookBack: 1_000 });
    expect((await getBookingPayment(ctx.db, ctx.shop.id, ana))?.amountCents).toBe(3_000);
  });

  it("takes the seat's total from its payments when one states what it holds", async () => {
    const { ana, deposit, balance } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    await write(ana, { from: balance, holds: 7_000 });
    expect((await getBookingPayment(ctx.db, ctx.shop.id, ana))?.amountCents).toBe(10_000);
    await write(ana, { from: deposit, holds: 2_000 });
    expect((await getBookingPayment(ctx.db, ctx.shop.id, ana))?.amountCents).toBe(9_000);
  });

  it("counts nothing held before the desk started the seat again", async () => {
    const { ana, deposit } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    await write(ana, { from: "decision" }, "unpaid");
    expect(await heldAfter(ana, deposit)).toBe(0);
    await write(ana, { from: deposit, tookBack: 1_000 });
    expect(await heldAfter(ana, deposit)).toBe(1_000);
  });
});

describe("seatAfter", () => {
  it("reads only this seat, in this shop, from this payment", async () => {
    const { ana, ben, deposit, balance } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    expect(await heldAfter(ana, deposit)).toBe(3_000);
    expect(await heldAfter(ben, deposit)).toBe(0);
    expect(await heldAfter(ana, balance)).toBe(0);
    expect(await heldAfter(ana, deposit, "00000000-0000-4000-8000-000000000000")).toBe(0);
  });

  it("says whether the payment's own amount moved", async () => {
    const { ana, deposit } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    expect((await lineFor(ana, { from: deposit, holds: 3_000 })).moved).toBe(false);
    expect((await lineFor(ana, { from: deposit, holds: 2_000 })).moved).toBe(true);
    expect((await lineFor(ana, { from: "hand", holds: 0 })).moved).toBe(false);
    expect((await lineFor(ana, { from: "hand", holds: 500 })).moved).toBe(true);
  });

  it("adds the hand money to the seat's total and says how much of it is by hand", async () => {
    const { ana, deposit } = await party();
    await write(ana, { from: deposit, holds: 3_000 });
    expect(await lineFor(ana, { from: "hand", holds: 7_000 })).toMatchObject({
      amountCents: 10_000,
      handHeldCents: 7_000,
    });
    await write(ana, { from: "hand", holds: 7_000 });
    expect(await lineFor(ana, { from: deposit, gaveBack: 1_000 })).toMatchObject({
      amountCents: 9_000,
      handHeldCents: 7_000,
    });
    expect(await lineFor(ana, { from: "decision" })).toMatchObject({
      amountCents: null,
      handHeldCents: 0,
    });
  });
});
