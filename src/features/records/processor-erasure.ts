/**
 * The processor half of diver erasure (ADR 20260803-processor-erasure-obligations):
 * - `stripe_customer_id` is deleted on the connected account; charges, invoices and refunds stand.
 * - `stripe_invoice_id` and `stripe_session_id` are recorded, not deleted: no API rewrites their customer
 *   snapshot, so the shop clears them through Stripe's data-deletion request.
 * The delete never runs inside or gates the erasure transaction: a failure leaves a retryable `owed` row.
 */

import { and, asc, eq, lt } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { idempotencyKeyFor } from "@/db/money/payment-operations";
import { customerProviderFromEnvironment } from "@/db/money/stripe-providers";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  type ProcessorErasureObligation,
  type ProcessorErasureTarget,
  processorErasureObligations,
  shopStripeAccounts,
} from "@/db/schema/index";
import type { CustomerProvider } from "@/lib/money/payments/customers";
import { ERASURE_FAILURE_DETAIL } from "@/lib/money/payments/erasure-failure";
import { errorClassToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/** After the cap a row stays `owed` and owner-visible, and stops costing a Stripe call every night. */
export const MAX_AUTOMATIC_DELETE_ATTEMPTS = 5;

export type ProcessorErasureTargetInput = {
  target: ProcessorErasureTarget;
  externalId: string;
  stripeAccountId: string;
};

export type RecordProcessorErasureObligationsInput = {
  shopId: string;
  personId: string;
  targets: ProcessorErasureTargetInput[];
};

/**
 * A handle with no account is dropped loudly (the erasure would report finished while Stripe holds the
 * object); a blank handle quietly. The log never carries the handle.
 */
function recordableTargets(
  input: RecordProcessorErasureObligationsInput,
): ProcessorErasureTargetInput[] {
  return input.targets.filter((entry) => {
    if (entry.externalId.trim().length === 0) return false;
    if (entry.stripeAccountId.trim().length > 0) return true;
    log("anonymize.processor_erasure_target_dropped", "warn", {
      shopId: input.shopId,
      personId: input.personId,
      target: entry.target,
    });
    return false;
  });
}

/**
 * Inside the erasure transaction: an obligation must never depend on a later step. Idempotent on
 * `(shop_id, target, external_id)`. Returns the rows created, for the post-commit deletes.
 */
export async function recordProcessorErasureObligations(
  db: DbExecutor,
  input: RecordProcessorErasureObligationsInput,
): Promise<ProcessorErasureObligation[]> {
  const seen = new Set<string>();
  const values = recordableTargets(input)
    .filter((entry) => {
      const key = `${entry.target}:${entry.externalId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((entry) => ({
      shopId: input.shopId,
      personId: input.personId,
      target: entry.target,
      externalId: entry.externalId,
      stripeAccountId: entry.stripeAccountId,
    }));
  if (values.length === 0) return [];
  return db
    .insert(processorErasureObligations)
    .values(values)
    .onConflictDoNothing({
      target: [
        processorErasureObligations.shopId,
        processorErasureObligations.target,
        processorErasureObligations.externalId,
      ],
    })
    .returning();
}

export type AttemptProcessorErasureOutcome =
  | { status: "discharged" }
  | { status: "failed"; error: string }
  /** A snapshot needs a human. */
  | { status: "manual" };

/**
 * Takes the loaded row from `anonymizeDiver`. Permission is not re-checked, but the account is re-proved
 * to belong to the row's shop before any destructive call.
 */
export async function attemptProcessorErasure(
  db: DbExecutor,
  obligation: ProcessorErasureObligation,
  provider: CustomerProvider,
): Promise<AttemptProcessorErasureOutcome> {
  if (obligation.target !== "stripe_customer") return { status: "manual" };
  if (obligation.status === "discharged") return { status: "discharged" };

  // The delete goes out on the platform key, which can act on every connected account: a reconnected
  // `acct_X` now held by another shop must not be hit. Unprovable pairs are refused; the row stays `owed`.
  const owned = await accountBelongsToShop(db, obligation.stripeAccountId, obligation.shopId);
  if (!owned) return recordFailedAttempt(db, obligation, ERASURE_FAILURE_DETAIL.accountNotOwned);

  const result = await provider.deleteCustomer(
    obligation.stripeAccountId,
    obligation.externalId,
    // The attempt ordinal is in the key: Stripe caches errors for 24h, so a fixed key replays the old failure.
    idempotencyKeyFor(obligation.id, `customer-delete-${obligation.attempts + 1}`),
  );

  if (result.status === "deleted" || result.status === "already_deleted") {
    await db
      .update(processorErasureObligations)
      .set({
        status: "discharged",
        dischargedAt: nowDate(),
        attempts: obligation.attempts + 1,
        lastError: null,
      })
      // Still owed: an attestation landing meanwhile keeps its own stamps.
      .where(
        and(
          eq(processorErasureObligations.id, obligation.id),
          eq(processorErasureObligations.status, "owed"),
        ),
      );
    return { status: "discharged" };
  }

  // `not_configured` is a failure: nothing was erased at the processor.
  const error =
    result.status === "not_configured" ? ERASURE_FAILURE_DETAIL.notConfigured : result.error;
  return recordFailedAttempt(db, obligation, error);
}

/** The shop predicate is in the query, so a moved account reads "no". */
async function accountBelongsToShop(
  db: DbExecutor,
  stripeAccountId: string,
  shopId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ shopId: shopStripeAccounts.shopId })
    .from(shopStripeAccounts)
    .where(
      and(
        eq(shopStripeAccounts.stripeAccountId, stripeAccountId),
        eq(shopStripeAccounts.shopId, shopId),
      ),
    )
    .limit(1);
  return !!row;
}

/** Every failure path leaves the same shape: still `owed`, with a code the owner reads in shop words. */
async function recordFailedAttempt(
  db: DbExecutor,
  obligation: ProcessorErasureObligation,
  error: string,
): Promise<{ status: "failed"; error: string }> {
  await db
    .update(processorErasureObligations)
    .set({ attempts: obligation.attempts + 1, lastError: error })
    .where(
      and(
        eq(processorErasureObligations.id, obligation.id),
        eq(processorErasureObligations.status, "owed"),
      ),
    );
  return { status: "failed", error };
}

/** Failures are swallowed: the local erasure is done, and a throw would only make it look failed. */
export async function attemptProcessorErasures(
  db: DbExecutor,
  obligations: ProcessorErasureObligation[],
  provider: CustomerProvider,
): Promise<{ discharged: number; stillOwed: number }> {
  let discharged = 0;
  let stillOwed = 0;
  for (const obligation of obligations) {
    try {
      const outcome = await attemptProcessorErasure(db, obligation, provider);
      if (outcome.status === "discharged") discharged += 1;
      else stillOwed += 1;
    } catch (error) {
      // The row stays `owed`, and one obligation's problem must not stop the others.
      stillOwed += 1;
      log("anonymize.processor_erasure_attempt_threw", "error", {
        shopId: obligation.shopId,
        obligationId: obligation.id,
        // The class, never the message.
        errorCode: errorClassToken(error),
      });
    }
  }
  return { discharged, stillOwed };
}

export type RetryProcessorErasureResult =
  | { ok: true; outcome: AttemptProcessorErasureOutcome }
  | { ok: false; reason: "not_found" };

/** Re-read under the shop scope, as `retryMediaDeletion`, so another tenant's id resolves to nothing. */
export async function retryProcessorErasure(
  db: AppDb,
  shopId: string,
  obligationId: string,
  provider: CustomerProvider = customerProviderFromEnvironment(),
): Promise<RetryProcessorErasureResult> {
  const [obligation] = await db
    .select()
    .from(processorErasureObligations)
    .where(
      and(
        eq(processorErasureObligations.id, obligationId),
        eq(processorErasureObligations.shopId, shopId),
        eq(processorErasureObligations.status, "owed"),
      ),
    );
  if (!obligation) return { ok: false, reason: "not_found" };
  return { ok: true, outcome: await attemptProcessorErasure(db, obligation, provider) };
}

/**
 * Bounded cross-shop retry for the nightly tick, `stripe_customer` rows under the cap only. The cap is in
 * the query, not after the `LIMIT`: capped rows keep their `created_at` and would fill every oldest-first
 * page, silently stopping every other shop's retries.
 */
export async function retryPendingProcessorErasures(
  db: AppDb,
  options: { limit?: number; provider?: CustomerProvider } = {},
): Promise<{ attempted: number; discharged: number }> {
  const limit = options.limit ?? 25;
  const provider = options.provider ?? customerProviderFromEnvironment();
  const eligible = await db
    .select()
    .from(processorErasureObligations)
    .where(
      and(
        eq(processorErasureObligations.status, "owed"),
        eq(processorErasureObligations.target, "stripe_customer"),
        lt(processorErasureObligations.attempts, MAX_AUTOMATIC_DELETE_ATTEMPTS),
      ),
    )
    .orderBy(
      ...unshownOrder(
        asc(processorErasureObligations.createdAt),
        asc(processorErasureObligations.id),
      ),
    )
    .limit(limit);

  // One obligation's throw must not leave the rest of the night's queue undrained.
  const { discharged } = await attemptProcessorErasures(db, eligible, provider);
  return { attempted: eligible.length, discharged };
}

export type DischargeProcessorErasureResult =
  | { ok: true }
  /** No owed obligation with this id at this shop — wrong shop, or already discharged. */
  | { ok: false; reason: "not_found" };

/**
 * Mark one obligation done on a human's word: the only way a snapshot row closes (the owner filed Stripe's
 * data-deletion request), and available for a customer delete that cannot work. `status = 'owed'` makes a
 * double-submit a no-op.
 */
export async function dischargeProcessorErasure(
  db: AppDb,
  input: { shopId: string; obligationId: string; actorPersonId: string },
): Promise<DischargeProcessorErasureResult> {
  const discharged = await db
    .update(processorErasureObligations)
    .set({
      status: "discharged",
      dischargedAt: nowDate(),
      dischargedByPersonId: input.actorPersonId,
    })
    .where(
      and(
        eq(processorErasureObligations.id, input.obligationId),
        eq(processorErasureObligations.shopId, input.shopId),
        eq(processorErasureObligations.status, "owed"),
      ),
    )
    .returning({ id: processorErasureObligations.id });
  return discharged.length > 0 ? { ok: true } : { ok: false, reason: "not_found" };
}
