import { describe, expect, it, vi } from "vitest";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { log } from "@/lib/platform/log";
import { fileScopedShopContext } from "@/test/db";
import { markOwedCancellationReturned, refundCancelledSeat } from "./owed-cancellation-refunds";
import { cancelledSeat, checkout } from "./owed-seat.test-support";

vi.mock("@/db/bookings/seat-locks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/bookings/seat-locks")>();
  return { ...actual, lockSeatsInOrder: vi.fn(actual.lockSeatsInOrder) };
});
vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const ctx = fileScopedShopContext();

describe("a mark that could not be checked after a cancel", () => {
  it.each([
    [new TypeError("lock refused"), "TypeError"],
    ["lock refused", "unknown_error"],
  ])("keeps the refund's answer and says why the mark stayed (%s)", async (thrown, errorCode) => {
    const seat = await cancelledSeat(ctx, "card");
    vi.mocked(lockSeatsInOrder).mockRejectedValueOnce(thrown);

    await expect(
      refundCancelledSeat(
        ctx.db,
        { shopId: ctx.shop.id, bookingId: seat.bookingId, by: "diver" },
        checkout({ status: "refunded", refundId: "re_owed" }),
      ),
    ).resolves.toMatchObject({ status: expect.any(String) });

    expect(log).toHaveBeenCalledWith("booking.owed_mark_not_cleared", "warn", {
      bookingId: seat.bookingId,
      errorCode,
    });
  });
});

describe("marking owed money given back by hand", () => {
  it("holds the seat's lock while it reads and writes the seat", async () => {
    const seat = await cancelledSeat(ctx, "counter");
    const [person] = await listStaff(ctx.db, ctx.shop.id);
    if (!person) throw new Error("no staff");
    vi.mocked(lockSeatsInOrder).mockClear();

    await markOwedCancellationReturned(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat.bookingId,
      personId: person.person.id,
      note: "cash",
    });

    expect(lockSeatsInOrder).toHaveBeenCalledWith(expect.anything(), [seat.bookingId]);
  });
});
