import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelBooking, createBookingParty, restoreBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { getBookingPayment, listBookingPaymentEvents } from "@/db/money/payments";
import type * as Refunds from "@/db/money/refunds";
import { bookings } from "@/db/schema";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { countQueries } from "@/test/query-count";
import { setBookingPayment } from "@/test/seat-payment";

/**
 * **What each refund outcome does to the "owed" mark.** The refund paths are stubbed so every
 * outcome is reached on purpose; the mark itself is read from the seat.
 */
const refunds = vi.hoisted(() => ({
  onCancellation: vi.fn<typeof Refunds.refundBookingOnCancellation>(),
  onShopCancellation: vi.fn<typeof Refunds.refundBookingOnShopCancellation>(),
}));
vi.mock("@/db/money/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/refunds")>();
  return {
    ...actual,
    refundBookingOnCancellation: refunds.onCancellation,
    refundBookingOnShopCancellation: refunds.onShopCancellation,
  };
});

const {
  owedAfterCancelReasonOf,
  clearCancellationRefundOwed,
  markCancellationRefundOwed,
  markFailedRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
  refundOwedCancellationByCard,
} = await import("./owed-cancellation-refunds");

const ctx = fileScopedShopContext();
const OWED = { reason: "counter_payment", by: "diver" } as const;

afterEach(() => {
  vi.clearAllMocks();
});

let seq = 0;

async function seat(db: AppDb, shopId: string) {
  const trips = await upcomingTripsWithCounts(db, shopId, new Date(0));
  const trip = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!trip) throw new Error("demo trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId,
      tripId: trip.id,
      fullName: `Ola Owed ${++seq}`,
      email: `ola.${seq}@example.com`,
    },
  ]);
  if (!party.ok) throw new Error("booking failed");
  return party.bookings[0].bookingId;
}

async function owedAt(db: AppDb, shopId: string, bookingId: string) {
  return (await owedMark(db, shopId, bookingId))?.at ?? null;
}

async function owedMark(db: AppDb, shopId: string, bookingId: string) {
  const [row] = await db
    .select({
      at: bookings.cancellationRefundOwedAt,
      reason: bookings.cancellationRefundOwedReason,
      by: bookings.cancellationRefundOwedBy,
    })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
  return row?.at ? row : null;
}

describe("owedAfterCancelReasonOf", () => {
  it.each<[Refunds.CancellationRefundOutcome, string | null]>([
    [{ status: "manual", reason: "not_stripe" }, "counter_payment"],
    [{ status: "manual", reason: "not_connected" }, "card_not_sent"],
    [{ status: "manual", reason: "not_refundable" }, "card_not_sent"],
    [{ status: "manual", reason: "turned_away" }, "turned_away"],
    [{ status: "failed" }, "refund_failed"],
    [{ status: "needs_reconciliation" }, "refund_failed"],
    [{ status: "no_policy" }, "no_policy"],
    [{ status: "refunded", amountCents: 100 }, null],
    [{ status: "forfeit" }, null],
    [{ status: "unpaid" }, null],
    [{ status: "credit_returned" }, null],
    [{ status: "in_progress" }, null],
    [{ status: "not_owed" }, null],
  ])("%o is held as %s", (outcome, reason) => {
    expect(owedAfterCancelReasonOf(outcome)).toBe(reason);
  });
});

describe("refundCancelledSeat", () => {
  it("marks the seat as a failed refund when the refund throws, and still throws", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    refunds.onCancellation.mockRejectedValueOnce(new Error("stripe down"));
    await expect(
      refundCancelledSeat(db, { shopId: shop.id, bookingId, by: "diver" }),
    ).rejects.toThrow("stripe down");
    expect(await owedMark(db, shop.id, bookingId)).toMatchObject({
      reason: "refund_failed",
      by: "diver",
    });
  });

  it("marks a seat a person must reconcile, and leaves a refunded one alone", async () => {
    const { db, shop } = ctx;
    const reconcile = await seat(db, shop.id);
    await cancelBooking(db, shop.id, reconcile);
    refunds.onCancellation.mockResolvedValueOnce({ status: "needs_reconciliation" });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId: reconcile, by: "diver" });
    expect(await owedAt(db, shop.id, reconcile)).not.toBeNull();

    const refunded = await seat(db, shop.id);
    await cancelBooking(db, shop.id, refunded);
    refunds.onCancellation.mockResolvedValueOnce({ status: "refunded", amountCents: 100 });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId: refunded, by: "diver" });
    expect(await owedAt(db, shop.id, refunded)).toBeNull();
  });

  it("records a turned-away seat the shop removed as the shop's decision", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    refunds.onCancellation.mockResolvedValueOnce({ status: "manual", reason: "turned_away" });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId, by: "shop" });
    expect(await owedMark(db, shop.id, bookingId)).toMatchObject({
      reason: "turned_away",
      by: "shop",
    });
  });

  it("marks nothing on a seat staff put back while the refund failed", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    refunds.onCancellation.mockImplementationOnce(async () => {
      expect(await restoreBooking(db, shop.id, bookingId)).toBe("restored");
      return { status: "failed" };
    });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId, by: "shop" });
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });
});

describe("markFailedRefundOwed", () => {
  it("writes to a cancelled seat and never to one still on the boat", async () => {
    const { db, shop } = await seededShopContext();
    const bookingId = await seat(db, shop.id);
    const log = countQueries(db);
    const writes = () => log.statements.filter((sent) => sent.startsWith("update"));

    await markFailedRefundOwed(log.db, { shopId: shop.id, bookingId });
    expect(writes()).toEqual([]);
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();

    await cancelBooking(db, shop.id, bookingId);
    await markFailedRefundOwed(log.db, { shopId: shop.id, bookingId });
    expect(writes()).toHaveLength(1);
    expect(await owedMark(db, shop.id, bookingId)).toMatchObject({ reason: "refund_failed" });
  });
});

describe("refundOwedCancellationByCard", () => {
  it.each<Refunds.ShopCancellationRefundOutcome>([
    { status: "refunded", amountCents: 100 },
    { status: "already_refunded" },
    { status: "unpaid" },
    { status: "credit_returned" },
    { status: "dive_returned" },
  ])("clears the mark on $status", async (outcome) => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId, ...OWED });
    refunds.onShopCancellation.mockResolvedValueOnce(outcome);
    await refundOwedCancellationByCard(db, { shopId: shop.id, bookingId });
    expect(refunds.onShopCancellation).toHaveBeenCalledWith(
      db,
      { shopId: shop.id, bookingId, owedAfterCancel: true },
      undefined,
    );
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });

  it("keeps the mark when the card refund fails", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId, ...OWED });
    refunds.onShopCancellation.mockResolvedValueOnce({ status: "failed" });
    await refundOwedCancellationByCard(db, { shopId: shop.id, bookingId });
    expect(await owedAt(db, shop.id, bookingId)).not.toBeNull();
  });
});

describe("markOwedCancellationReturned", () => {
  it("clears a seat that holds no money, and says so", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId, ...OWED });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    expect(
      await markOwedCancellationReturned(db, {
        shopId: shop.id,
        bookingId,
        personId: staff.person.id,
        note: "Given back by hand",
      }),
    ).toBe("nothing_held");
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });

  it("records the hand return as a refund that leaves nothing held, with the staffer's note", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 5000,
    });
    await cancelBooking(db, shop.id, bookingId);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId, ...OWED });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    expect(
      await markOwedCancellationReturned(db, {
        shopId: shop.id,
        bookingId,
        personId: staff.person.id,
        note: "Given back by hand",
      }),
    ).toBe("returned");
    const payment = await getBookingPayment(db, shop.id, bookingId);
    expect(payment).toMatchObject({
      status: "refunded",
      amountCents: 0,
      note: "Given back by hand",
    });
    expect(
      (await listBookingPaymentEvents(db, shop.id, bookingId)).map((e) => e.amountCents),
    ).toEqual([0, 5000]);
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });
});

describe("clearCancellationRefundOwed", () => {
  it("answers true when it cleared the shop's own seat", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await cancelBooking(db, shop.id, bookingId);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId, ...OWED });
    expect(await clearCancellationRefundOwed(db, { shopId: shop.id, bookingId })).toBe(true);
    expect(await owedMark(db, shop.id, bookingId)).toBeNull();
  });
});
