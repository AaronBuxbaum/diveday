import { afterEach, describe, expect, it, vi } from "vitest";
import type { getDb } from "@/db/client";
import { aLiveReadyPage, type LiveReadyPageOverrides } from "@/test/ready-page";
import { resolvePaymentReceipt } from "./payment-receipt";

const db = vi.hoisted(() => ({
  getBookingPayment: vi.fn(),
  depositBalanceOf: vi.fn(),
  tripCreditReceipt: vi.fn(),
  getLatestCheckoutForBooking: vi.fn(),
  refreshCheckoutFromStripe: vi.fn(),
}));

vi.mock("@/features/money/trip-credit", () => ({ tripCreditReceipt: db.tripCreditReceipt }));
vi.mock("@/db/money/payments", () => ({ getBookingPayment: db.getBookingPayment }));
vi.mock("@/db/money/checkouts", () => ({
  depositBalanceOf: db.depositBalanceOf,
  getLatestCheckoutForBooking: db.getLatestCheckoutForBooking,
  refreshCheckoutFromStripe: db.refreshCheckoutFromStripe,
}));

const handle = {} as Awaited<ReturnType<typeof getDb>>;

async function receiptFor(
  returnedFromCheckout: boolean,
  fullPriceCents: number | null,
  maySeeCreditBalance = false,
  overrides: LiveReadyPageOverrides = {},
) {
  const payment = (await db.getBookingPayment()) ?? null;
  return resolvePaymentReceipt(handle, {
    shopId: "shop",
    bookingId: "booking",
    returnedFromCheckout,
    fullPriceCents,
    maySeeCreditBalance,
    loaded: aLiveReadyPage({ payment, ...overrides }),
  });
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("resolvePaymentReceipt", () => {
  it("states a settled charge in the currency it was charged in", async () => {
    db.getBookingPayment.mockResolvedValue({
      status: "paid",
      amountCents: 18_000,
      currency: "eur",
    });
    expect(await receiptFor(false, 18_000)).toEqual({
      amountCents: 18_000,
      currency: "eur",
      balancePayableHere: false,
      isDeposit: false,
      balanceDueCents: 0,
    });
  });

  it("works out a deposit's balance from the fare, and quotes none on an unpriced trip", async () => {
    db.getBookingPayment.mockResolvedValue({
      status: "deposit_paid",
      amountCents: 5_000,
      currency: "usd",
    });
    expect(await receiptFor(false, 18_000)).toMatchObject({
      isDeposit: true,
      balanceDueCents: 13_000,
      currency: "usd",
    });
    expect(await receiptFor(false, null)).toMatchObject({
      isDeposit: true,
      balanceDueCents: 0,
    });
  });

  it("asks Stripe about an open checkout only on a return from Stripe", async () => {
    db.getBookingPayment.mockResolvedValue(null);
    db.getLatestCheckoutForBooking.mockResolvedValue({ id: "co", status: "pending" });
    expect(await receiptFor(false, 18_000)).toBeNull();
    expect(db.getLatestCheckoutForBooking).not.toHaveBeenCalled();
    expect(db.refreshCheckoutFromStripe).not.toHaveBeenCalled();

    db.refreshCheckoutFromStripe.mockResolvedValue({ status: "completed" });
    db.getBookingPayment
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: "paid", amountCents: 18_000, currency: "usd" });
    expect(await receiptFor(true, 18_000)).toMatchObject({
      amountCents: 18_000,
      isDeposit: false,
    });
    expect(db.refreshCheckoutFromStripe).toHaveBeenCalledWith(handle, "shop", "co");
  });

  it("asks Stripe about the balance on the way back from paying it", async () => {
    db.getLatestCheckoutForBooking.mockResolvedValue({ id: "co", status: "pending" });
    db.refreshCheckoutFromStripe.mockResolvedValue({ status: "completed" });
    db.getBookingPayment
      .mockResolvedValueOnce({ status: "deposit_paid", amountCents: 5_000, currency: "usd" })
      .mockResolvedValueOnce({ status: "paid", amountCents: 18_000, currency: "usd" });
    expect(
      await receiptFor(true, 18_000, false, {
        depositBalanceCents: 13_000,
        payableBalanceCents: 13_000,
      }),
    ).toMatchObject({ amountCents: 18_000, isDeposit: false, balancePayableHere: false });
  });

  it("keeps the deposit's receipt when the balance page was left unpaid", async () => {
    db.getLatestCheckoutForBooking.mockResolvedValue({ id: "co", status: "pending" });
    db.refreshCheckoutFromStripe.mockResolvedValue({ status: "pending" });
    db.getBookingPayment.mockResolvedValue({
      status: "deposit_paid",
      amountCents: 9_000,
      currency: "usd",
    });
    expect(
      await receiptFor(true, 18_000, false, {
        depositBalanceCents: 13_000,
        payableBalanceCents: 13_000,
      }),
    ).toMatchObject({ isDeposit: true, balanceDueCents: 13_000, balancePayableHere: true });
  });

  it("quotes the fare left, not the gear paid beside the deposit, when it cannot charge here", async () => {
    db.depositBalanceOf.mockResolvedValue({ balanceCents: 13_000 });
    db.getBookingPayment.mockResolvedValue({
      status: "deposit_paid",
      amountCents: 9_000,
      currency: "usd",
    });
    expect(await receiptFor(false, 18_000)).toMatchObject({
      balanceDueCents: 13_000,
      balancePayableHere: false,
    });
  });

  it("says nothing for a waived payment, even straight off Stripe", async () => {
    db.getBookingPayment.mockResolvedValue({ status: "waived" });
    expect(await receiptFor(true, 18_000)).toBeNull();
    expect(db.getLatestCheckoutForBooking).not.toHaveBeenCalled();
  });
});

it("states only verified promotional coverage and never refreshes Stripe for its zero-cash receipt", async () => {
  const { tripCreditReceipt } = await import("@/features/money/trip-credit");
  vi.mocked(tripCreditReceipt).mockResolvedValue({
    amountCents: 18_000,
    balanceCents: 5_000,
    currency: "usd",
  });
  db.getBookingPayment.mockResolvedValue({
    status: "paid",
    amountCents: 0,
    currency: "usd",
    provider: "trip_credit",
    providerRef: "credit-debit",
  });
  expect(await receiptFor(true, 18_000, true)).toMatchObject({
    amountCents: 0,
    isDeposit: false,
    balanceDueCents: 0,
    tripCredit: { amountCents: 18_000, balanceCents: 5_000 },
  });
  expect(db.getLatestCheckoutForBooking).not.toHaveBeenCalled();
  expect(db.refreshCheckoutFromStripe).not.toHaveBeenCalled();
  vi.mocked(tripCreditReceipt).mockResolvedValue(null);
  expect(await receiptFor(false, 18_000)).toBeNull();
});

it("does not expose the diver's remaining credit to a booking-browser link", async () => {
  db.tripCreditReceipt.mockResolvedValue({
    amountCents: 18_000,
    balanceCents: 5_000,
    currency: "usd",
  });
  db.getBookingPayment.mockResolvedValue({
    status: "paid",
    amountCents: 0,
    currency: "usd",
    provider: "trip_credit",
    providerRef: "credit-debit",
  });
  expect(await receiptFor(false, 18_000)).toMatchObject({
    tripCredit: { amountCents: 18_000, balanceCents: null },
  });
});
