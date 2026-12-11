import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { shopClock } from "@/features/day/shop-clock";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import {
  paymentForm,
  unpaidSeatAt120,
} from "@/test/substrate-fixtures/db/roster-payment-action.test-support";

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

const { getDb } = await import("@/db/client");
const { requireShopSurface, requireStaffSession } = await import("@/features/accounts/session");
const { markPaymentAction } = await import("./roster-payment-actions");

async function partlyRefundedSeat() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!trip) throw new Error("expected seeded trip missing");
  const bookingId = await unpaidSeatAt120(db, shop.id, trip.id);
  const payment = await setBookingPayment(db, {
    shopId: shop.id,
    bookingId,
    status: "partly_refunded",
    amountCents: 9_000,
    manualHeldCents: 9_000,
    currency: "usd",
    method: "cash",
  });
  if (!payment) throw new Error("payment missing");
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const session = staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: captain });
  vi.mocked(requireStaffSession).mockResolvedValue(session);
  vi.mocked(requireShopSurface).mockImplementation(async () => ({
    session,
    db,
    shop,
    clock: shopClock(shop),
  }));
  return { db, shopId: shop.id, tripId: trip.id, bookingId, payment };
}

async function paymentRow(db: AppDb, shopId: string, bookingId: string) {
  return getBookingPayment(db, shopId, bookingId);
}

describe("the roster payment control on a part-refunded seat", () => {
  it("lands an unchanged submit, which posts no status, as the no-op it is", async () => {
    const { db, shopId, tripId, bookingId, payment } = await partlyRefundedSeat();
    const unchanged = paymentForm(bookingId, "partly_refunded");
    unchanged.delete("status");
    unchanged.set("paymentEntryId", payment.id);
    const to = await redirectedTo(() => markPaymentAction(tripId, unchanged));
    expect(to).toContain("notice=payment");
    expect(to).toContain(`bid=${bookingId}`);
    expect(await paymentRow(db, shopId, bookingId)).toEqual(payment);
  });

  it("refuses a posted part-refunded status, which no hand mark may set", async () => {
    const { db, shopId, tripId, bookingId, payment } = await partlyRefundedSeat();
    const posted = paymentForm(bookingId, "partly_refunded");
    posted.set("paymentEntryId", payment.id);
    expect(await redirectedTo(() => markPaymentAction(tripId, posted))).toContain("notice=invalid");
    expect(await paymentRow(db, shopId, bookingId)).toEqual(payment);
  });
});
