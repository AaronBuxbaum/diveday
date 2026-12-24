import type { AppDb } from "@/db/client";
import { depositBalancesFor } from "@/db/money/checkouts";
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

export async function payableBalancesFor(
  db: AppDb,
  shopId: string,
  seats: readonly (PayingSeat & { id: string; email: string | null })[],
): Promise<Map<string, number>> {
  const balances = await depositBalancesFor(
    db,
    shopId,
    seats.map((seat) => seat.id),
  );
  if (balances.size === 0) return new Map(); // mutation-ok: only saves the account read, an empty map answers the same
  const account = await getShopStripeAccount(db, shopId);
  return new Map(
    seats.flatMap((seat) => {
      const balance = balances.get(seat.id);
      return balance && !balance.deskCollects && mayPayBalanceOnline(seat, seat.email, account)
        ? [[seat.id, balance.balanceCents] as const]
        : [];
    }),
  );
}
