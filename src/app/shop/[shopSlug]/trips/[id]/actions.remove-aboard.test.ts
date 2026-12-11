import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { setBookingPayment } from "@/db/money/payments";
import {
  activityEventsAllAudiences,
  bookings,
  notificationDeliveries,
  tripsWithDeleted,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

/**
 * **A diver marked aboard a boat that has left stays on the roster** (H-20261015-aboard-diver-removal-at).
 * An owner, who may refund, is refused all the same: no cancellation, no
 * refund, no email, no trail line, and the row says why. `cancelBooking`'s own
 * contract is `src/db/boarding/aboard-at-sea.test.ts`.
 */

const ctx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(),
  requireStaffSession: vi.fn(),
}));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
// The money seam, so a refusal is checked where the refund would have gone.
vi.mock("@/db/money/refunds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/refunds")>();
  return { ...actual, refundBookingOnCancellation: vi.fn() };
});

const { getDb } = await import("@/db/client");
const { requireShopSurface, requireStaffSession } = await import("@/features/accounts/session");
const { refundBookingOnCancellation } = await import("@/db/money/refunds");
const { removeBookingAction } = await import("./roster-seating-actions");

/** A paid, booked seat on a departure that left two hours ago, boarded at the dock. */
async function paidSeatAboardAtSea(db: AppDb, shopId: string, recorder: string) {
  const [seat] = await db
    .select({ id: bookings.id, tripId: bookings.tripId })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "booked"),
        isNull(tripsWithDeleted.courseId),
      ),
    )
    .limit(1);
  if (!seat) throw new Error("seeded shop has no booked seat");
  await setBookingPayment(db, {
    shopId,
    bookingId: seat.id,
    status: "paid",
    amountCents: 12_000,
    currency: "usd",
  });
  const departed = new Date(nowMs() - 2 * 60 * 60 * 1000);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * 60 * 1000) })
    .where(eq(tripsWithDeleted.id, seat.tripId));
  await seedRollCallEvidence(db, {
    shopId,
    tripId: seat.tripId,
    bookingId: seat.id,
    recordedByPersonId: recorder,
    status: "boarded",
    occurredAt: new Date(departed.getTime() + 5 * 60 * 1000),
  });
  return seat;
}

describe("removing a diver marked aboard at sea", () => {
  it("refuses an owner, moves no money and tells nobody the seat was cancelled", async () => {
    const { db, shop } = ctx;
    vi.mocked(getDb).mockResolvedValue(db);
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    vi.mocked(requireShopSurface).mockResolvedValue({
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
      db,
      shop,
    } as never);
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    );
    const seat = await paidSeatAboardAtSea(db, shop.id, owner);
    const formData = new FormData();
    formData.set("bookingId", seat.id);

    const to = await redirectedTo(() => removeBookingAction(seat.tripId, formData));

    expect(to).toBe(
      `/shop/${shop.slug}/trips/${seat.tripId}?notice=booking-remove-aboard&bid=${seat.id}`,
    );
    const [row] = await db.select().from(bookings).where(eq(bookings.id, seat.id));
    expect(row?.status).toBe("booked");
    expect(refundBookingOnCancellation).not.toHaveBeenCalled();
    expect(
      await db
        .select({ id: activityEventsAllAudiences.id })
        .from(activityEventsAllAudiences)
        .where(
          and(
            eq(activityEventsAllAudiences.bookingId, seat.id),
            eq(activityEventsAllAudiences.code, "booking_removed"),
          ),
        ),
    ).toEqual([]);
    expect(
      await db
        .select({ id: notificationDeliveries.id })
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.bookingId, seat.id)),
    ).toEqual([]);
  });
});
