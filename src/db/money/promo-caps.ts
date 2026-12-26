import { and, count, eq, gt, isNotNull, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { checkoutsOfEitherPurpose, deals, paymentOperationIntents } from "@/db/schema";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";

/**
 * **A capped discount's cap, held locally where Stripe cannot see it.**
 *
 * Stripe enforces a code's `max_redemptions` only when the code itself is
 * handed to a Checkout session. The pass-through-fee guard hands
 * Stripe a one-off coupon worked out here instead, and Stripe counts that
 * against no cap at all — so on that path the cap is DiveDay's to hold, or a
 * "first 10 divers" code is unlimited for any trip with a park fee.
 */
export type DiscountRef = { shopId: string; source: "shop" | "trip"; promoId: string };

/**
 * The most uses this discount allows, or null for no cap at all: a shop-wide
 * code's own `max_redemptions`, or the cap a trip deal gave Stripe when it went
 * out (always set, `deals_trip_shape`). A discount that is not this shop's has
 * nothing to give (zero).
 */
async function discountCap(db: DbExecutor, ref: DiscountRef): Promise<number | null> {
  const [deal] = await db
    .select({ maxRedemptions: deals.maxRedemptions })
    .from(deals)
    .where(
      and(
        eq(deals.id, ref.promoId),
        eq(deals.shopId, ref.shopId),
        ref.source === "shop" ? isNull(deals.tripId) : isNotNull(deals.tripId),
      ),
    )
    .limit(1);
  return deal ? deal.maxRedemptions : 0;
}

/**
 * How many uses this discount has spent or is holding: paid checkouts that
 * applied it (completed), pending ones whose hosted page can still be paid, and attempts
 * that reserved it and have not heard back from Stripe yet. `exceptIntentId`
 * leaves the asking attempt out of its own count.
 */
async function discountUses(
  db: DbExecutor,
  ref: DiscountRef,
  now: Date,
  exceptIntentId?: string,
): Promise<number> {
  const livePending = and(
    eq(checkoutsOfEitherPurpose.status, "pending"),
    gt(checkoutsOfEitherPurpose.expiresAt, now),
  );
  // A paid use is a completed checkout that applied the discount; a pending one
  // whose hosted page can still be paid is held, not yet spent.
  const held = db
    .select({ total: count().as("total") })
    .from(checkoutsOfEitherPurpose)
    .where(
      and(
        eq(checkoutsOfEitherPurpose.shopId, ref.shopId),
        eq(checkoutsOfEitherPurpose.dealId, ref.promoId),
        or(eq(checkoutsOfEitherPurpose.status, "completed"), livePending),
      ),
    );
  const reserved = db
    .select({ total: count().as("total") })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, ref.shopId),
        eq(paymentOperationIntents.dealId, ref.promoId),
        eq(paymentOperationIntents.status, "started"),
        // A crashed attempt stops holding a use once it is stale, on the same
        // horizon the booking claim uses.
        gt(
          paymentOperationIntents.startedAt,
          new Date(now.getTime() - PAYMENT_CLAIM_STALE_AFTER_MS),
        ),
        ...(exceptIntentId ? [ne(paymentOperationIntents.id, exceptIntentId)] : []),
        // An attempt whose checkout row already landed is counted there, as a
        // live pending page; until its intent resolves it must not count twice.
        notExists(
          db
            .select({ one: sql`1` })
            .from(checkoutsOfEitherPurpose)
            .where(
              and(
                eq(checkoutsOfEitherPurpose.shopId, ref.shopId),
                eq(
                  checkoutsOfEitherPurpose.stripeSessionId,
                  paymentOperationIntents.stripeObjectId,
                ),
              ),
            ),
        ),
      ),
    );
  const countsFromOneSnapshot = await unionAll(held, reserved);
  return countsFromOneSnapshot.reduce((sum, { total }) => sum + total, 0);
}

/** Whether this discount has nothing left to give. */
export async function discountCapReached(
  db: DbExecutor,
  input: DiscountRef & { now: Date; exceptIntentId?: string },
): Promise<boolean> {
  const cap = await discountCap(db, input);
  if (cap === null) return false;
  return (await discountUses(db, input, input.now, input.exceptIntentId)) >= cap;
}

/**
 * `not_reserved`: the attempt's intent was no longer this shop's `started`
 * row to tag, so nothing was held for it and it must not go on to Stripe.
 */
export type DiscountReservation = "uncapped" | "reserved" | "used_up" | "not_reserved";

/**
 * **Take one use of a capped discount for this checkout attempt, before Stripe
 * is called.**
 *
 * Under a transaction-scoped advisory lock keyed on the discount, so attempts
 * at the same code take turns: each re-counts, and a winner tags its
 * payment-operation intent with the discount before the lock lets go. That tag
 * is the reservation the next attempt counts, which is what keeps two attempts
 * at the last use from both reaching Stripe. It is superseded by the pending
 * checkout row once Stripe answers, and lapses when the attempt resolves or
 * goes stale.
 */
export async function reserveDiscountUse(
  db: AppDb,
  input: DiscountRef & { intentId: string; now: Date },
): Promise<DiscountReservation> {
  return db.transaction(async (tx) => {
    // Namespaced, like the gear register's lock (src/db/gear/gear.ts), so a hash
    // collision with another feature's key can never serialize the two.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('promo_cap'), hashtext(${input.promoId}::text))`,
    );
    if (await discountCapReached(tx, { ...input, exceptIntentId: input.intentId })) {
      return "used_up";
    }
    if ((await discountCap(tx, input)) === null) return "uncapped";
    const tagged = await tx
      .update(paymentOperationIntents)
      .set({ dealId: input.promoId })
      .where(
        and(
          eq(paymentOperationIntents.id, input.intentId),
          eq(paymentOperationIntents.shopId, input.shopId),
          eq(paymentOperationIntents.status, "started"),
        ),
      )
      .returning({ id: paymentOperationIntents.id });
    return tagged.length > 0 ? "reserved" : "not_reserved";
  });
}
