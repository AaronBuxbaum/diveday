import { describe, expect, it, vi } from "vitest";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import type { PaymentStatus } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import {
  moneyForm,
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
const { requireStaffSession } = await import("@/features/accounts/session");
const { markPaymentAction } = await import("./roster-payment-actions");

async function ownerOnSeat(start: {
  status: PaymentStatus;
  amountCents: number | null;
  manualHeldCents: number;
  provider: string | null;
}) {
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
    method: start.manualHeldCents > 0 ? "cash" : null,
    providerRef: start.provider ? "cs_forward_test" : null,
    ...start,
  });
  if (!payment) throw new Error("payment missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner, roles: ["owner"] }),
  );
  return {
    tripId: trip.id,
    bookingId,
    payment,
    row: () => getBookingPayment(db, shop.id, bookingId),
  };
}

describe("an owner's hand mark only moves a payment forward", () => {
  for (const from of ["refunded", "waived"] as const) {
    for (const to of ["unpaid", "deposit_paid", "paid"] as const) {
      it(`refuses ${from} -> ${to}, leaving the row as it was`, async () => {
        const seat = await ownerOnSeat({
          status: from,
          amountCents: 0,
          manualHeldCents: 0,
          provider: null,
        });
        const form =
          to === "unpaid"
            ? paymentForm(seat.bookingId, to)
            : moneyForm(seat.bookingId, to, "30.00");
        form.set("paymentEntryId", seat.payment.id);
        expect(await redirectedTo(() => markPaymentAction(seat.tripId, form))).toContain(
          "notice=invalid",
        );
        expect(await seat.row()).toEqual(seat.payment);
      });
    }
  }

  it("still records a second cash return on a mixed seat an online refund already touched", async () => {
    const seat = await ownerOnSeat({
      status: "partly_refunded",
      amountCents: 7_000,
      manualHeldCents: 3_000,
      provider: "mixed",
    });
    const form = paymentForm(seat.bookingId, "refunded");
    form.set("paymentEntryId", seat.payment.id);
    form.set("refundAmount", "10.00");
    expect(await redirectedTo(() => markPaymentAction(seat.tripId, form))).toContain(
      "notice=payment",
    );
    expect(await seat.row()).toMatchObject({
      status: "partly_refunded",
      amountCents: 6_000,
      manualHeldCents: 2_000,
      provider: "mixed",
    });
  });
});
