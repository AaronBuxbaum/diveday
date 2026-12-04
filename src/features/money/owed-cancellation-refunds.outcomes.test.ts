import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings";
import type { AppDb } from "@/db/client";
import { getBookingPayment, setBookingPayment } from "@/db/payments";
import type { CancellationRefundOutcome, ShopCancellationRefundOutcome } from "@/db/refunds";
import { bookings } from "@/db/schema";
import { listStaff } from "@/db/trips-crew";
import { upcomingTripsWithCounts } from "@/db/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";

/**
 * **What each refund outcome does to the "owed" mark.** The refund paths are stubbed so every
 * outcome is reached on purpose; the mark itself is read from the seat.
 */
const refunds = vi.hoisted(() => ({
  onCancellation: vi.fn(),
  onShopCancellation: vi.fn(),
}));
vi.mock("@/db/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/refunds")>();
  return {
    ...actual,
    refundBookingOnCancellation: refunds.onCancellation,
    refundBookingOnShopCancellation: refunds.onShopCancellation,
  };
});

const {
  cancellationRefundNeedsAPerson,
  clearCancellationRefundOwed,
  markCancellationRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
  refundOwedCancellationByCard,
} = await import("./owed-cancellation-refunds");

const ctx = fileScopedShopContext();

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
  const [row] = await db
    .select({ at: bookings.cancellationRefundOwedAt })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
  return row?.at ?? null;
}

describe("cancellationRefundNeedsAPerson", () => {
  it.each([
    ["manual", true],
    ["failed", true],
    ["needs_reconciliation", true],
    ["no_policy", true],
    ["refunded", false],
    ["forfeit", false],
    ["unpaid", false],
    ["credit_returned", false],
  ])("%s needs a person: %s", (status, needs) => {
    expect(cancellationRefundNeedsAPerson({ status } as CancellationRefundOutcome)).toBe(needs);
  });
});

describe("refundCancelledSeat", () => {
  it("marks the seat when the refund throws, and still throws", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    refunds.onCancellation.mockRejectedValueOnce(new Error("stripe down"));
    await expect(refundCancelledSeat(db, { shopId: shop.id, bookingId })).rejects.toThrow(
      "stripe down",
    );
    expect(await owedAt(db, shop.id, bookingId)).not.toBeNull();
  });

  it("marks a seat a person must reconcile, and leaves a refunded one alone", async () => {
    const { db, shop } = ctx;
    const reconcile = await seat(db, shop.id);
    refunds.onCancellation.mockResolvedValueOnce({ status: "needs_reconciliation" });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId: reconcile });
    expect(await owedAt(db, shop.id, reconcile)).not.toBeNull();

    const refunded = await seat(db, shop.id);
    refunds.onCancellation.mockResolvedValueOnce({ status: "refunded", amountCents: 100 });
    await refundCancelledSeat(db, { shopId: shop.id, bookingId: refunded });
    expect(await owedAt(db, shop.id, refunded)).toBeNull();
  });
});

describe("refundOwedCancellationByCard", () => {
  it.each(["refunded", "already_refunded", "unpaid", "credit_returned", "dive_returned"] as const)(
    "clears the mark on %s",
    async (status) => {
      const { db, shop } = ctx;
      const bookingId = await seat(db, shop.id);
      await markCancellationRefundOwed(db, { shopId: shop.id, bookingId });
      refunds.onShopCancellation.mockResolvedValueOnce({
        status,
        amountCents: 100,
      } as ShopCancellationRefundOutcome);
      await refundOwedCancellationByCard(db, { shopId: shop.id, bookingId });
      expect(refunds.onShopCancellation).toHaveBeenCalledWith(
        db,
        { shopId: shop.id, bookingId, owedAfterCancel: true },
        undefined,
      );
      expect(await owedAt(db, shop.id, bookingId)).toBeNull();
    },
  );

  it("keeps the mark when the card refund fails", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId });
    refunds.onShopCancellation.mockResolvedValueOnce({ status: "failed" });
    await refundOwedCancellationByCard(db, { shopId: shop.id, bookingId });
    expect(await owedAt(db, shop.id, bookingId)).not.toBeNull();
  });
});

describe("markOwedCancellationReturned", () => {
  it("clears a seat that holds no money, and says so", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    expect(
      await markOwedCancellationReturned(db, {
        shopId: shop.id,
        bookingId,
        personId: staff.person.id,
      }),
    ).toBe("nothing_held");
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });

  it("records the hand return as a refund of nothing still held, and clears the mark", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 5000,
    });
    await markCancellationRefundOwed(db, { shopId: shop.id, bookingId });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("demo staff missing");
    expect(
      await markOwedCancellationReturned(db, {
        shopId: shop.id,
        bookingId,
        personId: staff.person.id,
      }),
    ).toBe("returned");
    const payment = await getBookingPayment(db, shop.id, bookingId);
    expect(payment).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await owedAt(db, shop.id, bookingId)).toBeNull();
  });
});

describe("clearCancellationRefundOwed", () => {
  it("answers true when it cleared the shop's own seat", async () => {
    const { db, shop } = ctx;
    const bookingId = await seat(db, shop.id);
    expect(await clearCancellationRefundOwed(db, { shopId: shop.id, bookingId })).toBe(true);
  });
});
