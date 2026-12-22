import type { AppDb } from "@/db/client";
import { depositBalanceOf } from "@/db/money/checkouts";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import type { bookings } from "@/db/schema/index";
import { publicAppUrl } from "@/lib/messages/notifications";

export async function payableBalanceCents(
  db: AppDb,
  shopId: string,
  booking: Pick<typeof bookings.$inferSelect, "id" | "identityUnconfirmedAt">,
  email: string | null,
): Promise<number | null> {
  if (!email || booking.identityUnconfirmedAt !== null || !publicAppUrl()) return null;
  const balance = await depositBalanceOf(db, shopId, booking.id);
  if (!balance || !canAcceptPayments(await getShopStripeAccount(db, shopId))) return null;
  return balance.balanceCents;
}
