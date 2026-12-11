import { describe, expect, it, vi } from "vitest";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import type { PaymentStatus } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import {
  moneyForm,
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
const { requireStaffSession } = await import("@/features/accounts/session");
const { markPaymentAction } = await import("./roster-payment-actions");

async function crewOnSeatAt120(status: PaymentStatus, heldCents: number) {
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
    currency: "usd",
    status,
    amountCents: heldCents,
    manualHeldCents: heldCents,
    provider: null,
    method: heldCents > 0 ? "cash" : null,
  });
  if (!payment) throw new Error("payment missing");
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: captain, roles: ["captain"] }),
  );
  const mark = async (to: PaymentStatus, amount: string) => {
    const form = moneyForm(bookingId, to, amount);
    form.set("paymentEntryId", payment.id);
    return redirectedTo(() => markPaymentAction(trip.id, form));
  };
  return { mark, row: () => getBookingPayment(db, shop.id, bookingId) };
}

describe("a hand mark over the seat's price still saves", () => {
  it("records a tip on top of a $120 fare in full", async () => {
    const seat = await crewOnSeatAt120("unpaid", 0);

    expect(await seat.mark("paid", "135.00")).toContain("notice=payment");

    expect(await seat.row()).toMatchObject({ status: "paid", amountCents: 13_500 });
  });

  it("records a balance that overshoots after a hand deposit", async () => {
    const seat = await crewOnSeatAt120("deposit_paid", 3_000);

    expect(await seat.mark("paid", "100.00")).toContain("notice=payment");

    expect(await seat.row()).toMatchObject({ status: "paid", amountCents: 13_000 });
  });
});
