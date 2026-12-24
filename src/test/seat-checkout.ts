import type { DbExecutor } from "@/db/client";
import { checkoutBookingsOfEitherPurpose, checkoutsOfEitherPurpose } from "@/db/schema";
import type { ShopCurrency } from "@/lib/money/money";

export async function openSeatCheckout(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    bookingIds: readonly string[];
    cents: number;
    isDeposit: boolean;
    accountId: string;
    sessionId: string;
    paymentIntentId: string;
    currency?: ShopCurrency;
    settledAt?: Date;
  },
) {
  const totalCents = input.cents * input.bookingIds.length;
  const settled = input.settledAt && {
    status: "completed" as const,
    completedAt: input.settledAt,
    settledTotalCents: totalCents,
  };
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      ...settled,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: input.shopId,
      tripId: input.tripId,
      currency: input.currency ?? "usd",
      amountPerDiverCents: input.cents,
      totalCents,
      taxCents: 0,
      isDeposit: input.isDeposit,
      stripeAccountId: input.accountId,
      stripeSessionId: input.sessionId,
      stripePaymentIntentId: input.paymentIntentId,
    })
    .returning();
  if (!checkout) throw new Error("checkout not opened");
  await db.insert(checkoutBookingsOfEitherPurpose).values(
    input.bookingIds.map((bookingId) => ({
      shopId: input.shopId,
      checkoutId: checkout.id,
      bookingId,
      tripCents: input.cents,
    })),
  );
  return checkout;
}
