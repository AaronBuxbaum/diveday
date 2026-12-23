import type { AppDb } from "@/db/client";
import { depositBalanceOf } from "@/db/money/checkouts";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import type { bookings } from "@/db/schema/index";
import { publicAppUrl } from "@/lib/messages/notifications";

type PayingSeat = Pick<typeof bookings.$inferSelect, "identityUnconfirmedAt">;

export function mayPayBalanceOnline(
  seat: PayingSeat,
  email: string | null,
  account: Parameters<typeof canAcceptPayments>[0],
): boolean {
  return Boolean(
    email && seat.identityUnconfirmedAt === null && publicAppUrl() && canAcceptPayments(account),
  );
}

export async function payableBalanceCents(
  db: AppDb,
  shopId: string,
  booking: PayingSeat & { id: string },
  email: string | null,
): Promise<number | null> {
  const balance = await depositBalanceOf(db, shopId, booking.id);
  if (!balance || balance.deskCollects) return null;
  const account = await getShopStripeAccount(db, shopId);
  return mayPayBalanceOnline(booking, email, account) ? balance.balanceCents : null;
}
