import type { AppDb, AppTransaction } from "@/db/client";
import {
  type ClaimStripeWebhookEventInput,
  claimStripeWebhookEvent,
  releaseStripeWebhookEventClaim,
} from "./webhook-events";

export type StripeDelivery =
  | { kind: "duplicate" | "handled" | "deferred" }
  | { kind: "failed"; error: unknown };

/**
 * **Claim and work are one transaction**, so a function stopped part way leaves no claim behind for
 * Stripe's retry to read as done. Work that throws is rolled back; that or a deferral gives the claim back.
 */
export async function handleStripeEventOnce(
  db: AppDb,
  claim: ClaimStripeWebhookEventInput,
  work: (tx: AppTransaction) => Promise<"handled" | "deferred">,
  onReleaseFailure: (error: unknown) => Promise<void>,
): Promise<StripeDelivery> {
  let unhandled: StripeDelivery | null = null;
  return db
    .transaction(async (tx): Promise<StripeDelivery> => {
      if (!(await claimStripeWebhookEvent(tx, claim))) return { kind: "duplicate" };
      const delivery = await tx.transaction(work).then(
        (kind): StripeDelivery => ({ kind }),
        (error: unknown): StripeDelivery => ({ kind: "failed", error }),
      );
      if (delivery.kind === "handled") return delivery;
      unhandled = delivery;
      await releaseStripeWebhookEventClaim(tx, claim.id);
      return delivery;
    })
    .catch(async (error: unknown): Promise<StripeDelivery> => {
      if (!unhandled) return { kind: "failed", error };
      await onReleaseFailure(error);
      return unhandled;
    });
}
