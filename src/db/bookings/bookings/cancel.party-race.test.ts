import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/db/client";
import { bookings } from "@/db/schema";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { seededContextFor } from "../bookings.test-support";
import { selfCancelBooking } from "./cancel";
import { createBookingParty } from "./create";

const between = vi.hoisted(() => ({
  seatReadAndWrite: null as
    | null
    | ((tx: DbExecutor, bookingIds: readonly string[]) => Promise<void>),
}));
vi.mock("@/db/boarding/aboard-at-sea", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/boarding/aboard-at-sea")>();
  return {
    ...actual,
    aboardAtSeaBookingIds: async (...args: Parameters<typeof actual.aboardAtSeaBookingIds>) => {
      const [tx, { bookingIds = [] }] = args;
      await between.seatReadAndWrite?.(tx, bookingIds);
      return actual.aboardAtSeaBookingIds(...args);
    },
  };
});

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

afterEach(() => {
  between.seatReadAndWrite = null;
});

describe("a party seat checked in while its lead cancels", () => {
  it("stays booked, and the lead is told it stayed", async () => {
    const { db, shop, open } = await seededContext();
    const party = await createBookingParty(
      db,
      ["Lena Ortiz", "Milo Ortiz"].map((fullName) => ({
        actor: "public" as const,
        shopId: shop.id,
        tripId: open.id,
        fullName,
      })),
    );
    if (!party.ok) throw new Error("setup party failed");
    const [lead, member] = party.bookings;
    if (!lead || !member) throw new Error("setup party failed");
    between.seatReadAndWrite = async (tx, bookingIds) => {
      if (bookingIds.includes(member.bookingId)) await markArrived(tx, member.bookingId);
    };

    expect(
      await selfCancelBooking(db, {
        shopId: shop.id,
        bookingId: lead.bookingId,
        withUnclaimedParty: true,
      }),
    ).toEqual({
      ok: true,
      party: {
        cancelled: [],
        stayed: [{ bookingId: member.bookingId, seatName: "Milo Ortiz" }],
      },
    });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, member.bookingId));
    expect(seat?.status).toBe("booked");
  });
});
