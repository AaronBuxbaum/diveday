import { describe, expect, it, vi } from "vitest";
import {
  getBookingPayment,
  listBookingPaymentEvents,
  setBookingPayment,
} from "@/db/money/payments";
import type { PaymentStatus } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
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

async function ownerOnSeat(
  start: {
    status: PaymentStatus;
    amountCents: number | null;
    manualHeldCents: number;
    provider: string | null;
  },
  role: "owner" | "captain" = "owner",
) {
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
  const staffer = await seededStaffPersonId(
    db,
    shop.id,
    role === "owner" ? SEEDED_OWNER_EMAIL : SEEDED_CAPTAIN_EMAIL,
  );
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: staffer, roles: [role] }),
  );
  return {
    tripId: trip.id,
    bookingId,
    payment,
    row: () => getBookingPayment(db, shop.id, bookingId),
    trail: async () =>
      (await listBookingPaymentEvents(db, shop.id, bookingId)).map((event) => event.status),
  };
}

const REFUSED_MOVES = [
  ["waived", "unpaid", null],
  ["waived", "deposit_paid", "30.00"],
  ["waived", "paid", "30.00"],
  ["refunded", "unpaid", null],
  ["refunded", "paid", ""],
] as const;

describe("an owner's hand mark only moves a payment forward", () => {
  for (const [from, to, amount] of REFUSED_MOVES) {
    it(`refuses ${from} -> ${to}${amount === "" ? " with no amount" : ""}, leaving the row as it was`, async () => {
      const seat = await ownerOnSeat({
        status: from,
        amountCents: 0,
        manualHeldCents: 0,
        provider: null,
      });
      const form =
        amount === null ? paymentForm(seat.bookingId, to) : moneyForm(seat.bookingId, to, amount);
      form.set("paymentEntryId", seat.payment.id);
      expect(await redirectedTo(() => markPaymentAction(seat.tripId, form))).toContain(
        "notice=invalid",
      );
      expect(await seat.row()).toEqual(seat.payment);
    });
  }

  for (const [to, amount, heldCents] of [
    ["paid", "120.00", 12_000],
    ["deposit_paid", "30.00", 3_000],
  ] as const) {
    for (const provider of [null, "stripe"] as const) {
      it(`takes new cash on a seat refunded ${provider ? "online" : "by hand"} as ${to}`, async () => {
        const seat = await ownerOnSeat(
          { status: "refunded", amountCents: 0, manualHeldCents: 0, provider },
          "captain",
        );
        const form = moneyForm(seat.bookingId, to, amount);
        form.set("paymentEntryId", seat.payment.id);
        expect(await redirectedTo(() => markPaymentAction(seat.tripId, form))).toContain(
          "notice=payment",
        );
        expect(await seat.row()).toMatchObject({
          status: to,
          amountCents: heldCents,
          manualHeldCents: heldCents,
          provider: null,
          method: "cash",
        });
        expect(await seat.trail()).toEqual([to, "refunded"]);
      });
    }
  }

  it("asks crew who take less than the whole seat after a refund for the write-off right", async () => {
    const seat = await ownerOnSeat(
      { status: "refunded", amountCents: 0, manualHeldCents: 0, provider: null },
      "captain",
    );
    const form = moneyForm(seat.bookingId, "paid", "30.00");
    form.set("paymentEntryId", seat.payment.id);
    expect(await redirectedTo(() => markPaymentAction(seat.tripId, form))).toContain(
      "notice=payment-short",
    );
    expect(await seat.row()).toEqual(seat.payment);
  });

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
