import type { getDb } from "@/db/client";
import {
  depositBalanceOf,
  getLatestCheckoutForBooking,
  refreshCheckoutFromStripe,
} from "@/db/money/checkouts";
import { getBookingPayment } from "@/db/money/payments";
import type { LiveReadyPage } from "@/features/boarding/ready-page";
import { tripCreditReceipt } from "@/features/money/trip-credit";

/**
 * What this booking has actually been charged, or null when nothing has
 * settled. **Only the settled case**, on purpose: the unpaid states — an open
 * Stripe session, a payable balance — are the payment checklist row's job on
 * this page, and a second "Pay now" card beside it would be the duplication
 * this page was collapsed to remove (ADR 20260820-one-page-after-booking). The
 * receipt is the one thing the checklist genuinely cannot say: *how much*.
 *
 * The pending-checkout refresh comes with it, but **only on a return from
 * Stripe**. A diver who has just paid routinely beats the webhook home, and
 * without asking Stripe directly they would read "payment due" on the page
 * they were sent to by paying. On every *other* visit the webhook has long
 * since landed — and unlike the confirmation this replaced, which a diver saw
 * once, this page is opened from every reminder for as long as the trip is
 * ahead. Refreshing unconditionally would turn each of those into an outbound
 * Stripe call for an abandoned session that is never going to change.
 */
export async function resolvePaymentReceipt(
  db: Awaited<ReturnType<typeof getDb>>,
  {
    shopId,
    bookingId,
    returnedFromCheckout,
    fullPriceCents,
    maySeeCreditBalance,
    loaded,
  }: {
    shopId: string;
    bookingId: string;
    /** This request is Stripe's own return, so an open session is worth asking about. */
    returnedFromCheckout: boolean;
    /** The full per-diver fare; null on an unpriced departure, which quotes no balance. */
    fullPriceCents: number | null;
    maySeeCreditBalance: boolean;
    loaded: Pick<LiveReadyPage, "payment" | "depositBalanceCents" | "payableBalanceCents">;
  },
): Promise<PaymentReceipt> {
  const receipt = async (
    settled: Awaited<ReturnType<typeof getBookingPayment>>,
  ): Promise<PaymentReceipt> => {
    if (settled?.status !== "paid" && settled?.status !== "deposit_paid") return null;
    const isDeposit = settled.status === "deposit_paid";
    if (settled.provider === "trip_credit") {
      const credit = settled.providerRef
        ? await tripCreditReceipt(db, { shopId, bookingId, entryId: settled.providerRef })
        : null;
      return credit && credit.currency === settled.currency
        ? {
            amountCents: 0,
            currency: settled.currency,
            isDeposit: false,
            balanceDueCents: 0,
            balancePayableHere: false,
            tripCredit: {
              amountCents: credit.amountCents,
              balanceCents: maySeeCreditBalance ? credit.balanceCents : null,
            },
          }
        : null;
    }
    const known = isDeposit
      ? (loaded.depositBalanceCents ??
        (await depositBalanceOf(db, shopId, bookingId))?.balanceCents)
      : undefined;
    return {
      amountCents: settled.amountCents ?? null,
      currency: settled.currency,
      isDeposit,
      balanceDueCents:
        isDeposit && fullPriceCents !== null
          ? (known ?? Math.max(0, fullPriceCents - (settled.amountCents ?? 0)))
          : 0,
      balancePayableHere: isDeposit && loaded.payableBalanceCents !== null,
    };
  };

  const settled = loaded.payment;
  if (settled?.status === "paid") return receipt(settled);
  if (settled?.status === "waived" || !returnedFromCheckout) return receipt(settled);

  const checkout = await getLatestCheckoutForBooking(db, shopId, bookingId);
  if (checkout?.status !== "pending") return receipt(settled);
  // The diver may have just paid and beaten the webhook home; ask Stripe.
  const refreshed = await refreshCheckoutFromStripe(db, shopId, checkout.id);
  return receipt(
    refreshed?.status === "completed" ? await getBookingPayment(db, shopId, bookingId) : settled,
  );
}

/** A settled charge, as this page states it back. Null when nothing has settled. */
export type PaymentReceipt = {
  tripCredit?: { amountCents: number; balanceCents: number | null };
  amountCents: number | null;
  currency: string;
  /** True when only a deposit has been paid; a balance is still owed. */
  isDeposit: boolean;
  /** The per-diver balance still due after a deposit, or 0 when paid in full. */
  balanceDueCents: number;
  balancePayableHere: boolean;
} | null;
