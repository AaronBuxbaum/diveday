"use server";

import { canPersonRefund } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { getOrder, refreshOrderStatus, refundOrder, voidOrder } from "@/db/money/orders";
import { getShopById } from "@/db/shop-setup/shops";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { defineAction, land } from "@/features/platform/server-action";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { majorToMinor } from "@/lib/money/money";
import { postedOrderId, postedRefundAmount } from "./order-form";
import { afterOrderRefunded } from "./refund-activity";

/**
 * Demo shops carry seeded orders whose Stripe invoice ids are fabricated (the demo never connects a
 * real Stripe account).
 */
// i18n-exempt: scanner false positive — the copy scanner reads the `>` closing this generic as JSX and treats the rest of the signature as a text node; it is code, not copy.
async function isDemoShop(db: AppDb, shopId: string): Promise<boolean> {
  const shop = await getShopById(db, shopId);
  return shop?.isDemo ?? false;
}

/** Every action on this page narrows the posted `orderId` (`postedOrderId`). */
export const refreshAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const { session, db, form: formData } = ctx;
    const orderId = postedOrderId(formData);
    const back = ctx.path("orders", orderId);
    if (await isDemoShop(db, session.user.shopId)) {
      return land(back, "demo-disabled");
    }
    // Reading whether money came in asks no step-up.
    const updated = orderId ? await refreshOrderStatus(db, session.user.shopId, orderId) : null;
    // A refresh can settle the order to paid or refunded, which enqueues an
    // integration event; drain it now rather than at the next cron tick (ADR
    // 20260919-integration-delivery-is-write-driven).
    if (updated) dispatchIntegrationsAfterResponse();
    return land(back, updated ? "refreshed" : "refresh-failed");
  },
});

export const voidAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const { session, db, form: formData } = ctx;
    const orderId = postedOrderId(formData);
    const back = ctx.path("orders", orderId);
    if (await isDemoShop(db, session.user.shopId)) {
      return land(back, "demo-disabled");
    }
    if (!(await hasRequiredStepUp(db, session, "money"))) {
      return land(stepUpChallengeUrl(session.user.shopSlug, "money", back), undefined, {
        also: [back],
      });
    }
    const updated = orderId ? await voidOrder(db, session.user.shopId, orderId) : null;
    if (updated) dispatchIntegrationsAfterResponse();
    return land(back, updated ? "voided" : "void-failed");
  },
});

export const refundAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const { session, db, form: formData } = ctx;
    const orderId = postedOrderId(formData);
    const back = ctx.path("orders", orderId);
    // Money leaving the account is owner/manager work, re-checked against live
    // roles (H-20260724-staff-role-reach, ADR 20260724-role-authorization).
    if (!(await canPersonRefund(db, session.user.shopId, session.user.personId))) {
      return land(back, "not-authorized");
    }
    if (!(await hasRequiredStepUp(db, session, "money"))) {
      // Back from the challenge with the amount the staffer typed.
      const typed = postedRefundAmount(formData);
      const returnTo = typed ? `${back}?refundAmount=${encodeURIComponent(typed)}` : back;
      return land(stepUpChallengeUrl(session.user.shopSlug, "money", returnTo), undefined, {
        also: [back],
      });
    }
    if (await isDemoShop(db, session.user.shopId)) {
      return land(back, "demo-disabled");
    }
    // **What to send back.** The field carries major units because that is what a staffer types;
    // the domain works in minor ones.
    const typedAmount = postedRefundAmount(formData);
    const existing = orderId ? await getOrder(db, session.user.shopId, orderId) : null;
    if (typedAmount === null || (typedAmount && !existing)) {
      return land(back, "refund-invalid-amount");
    }
    const requestedCents =
      typedAmount && existing
        ? majorToMinor(Number(typedAmount), existing.order.currency)
        : undefined;
    // A code, never a sentence — `refundOrder` says *why* it did not move money
    // and this picks the words (docs ADR 20260731-domain-layer-copy-leaks).
    // `in_progress` is its own notice on purpose: the honest answer to a
    // double-tapped button is "the first one is still running", not "it failed",
    // which would send staff back to press it again (PAY-L3).
    const outcome = orderId
      ? await refundOrder(db, session.user.shopId, orderId, undefined, {
          amountCents: requestedCents,
        })
      : ({ status: "not_found" } as const);
    const notice =
      outcome.status === "refunded"
        ? outcome.order.status === "partly_refunded"
          ? "partly-refunded"
          : "refunded"
        : outcome.status === "in_progress"
          ? "refund-in-progress"
          : outcome.status === "invalid_amount"
            ? "refund-invalid-amount"
            : // Stripe already moved money on an earlier attempt whose local
              // write never landed.
              outcome.status === "needs_reconciliation"
              ? "refund-needs-reconciliation"
              : "refund-failed";
    // Only a refund that moved money is logged and drained (`./refund-activity`).
    if (outcome.status === "refunded") await afterOrderRefunded(db, session.user, orderId);
    return land(back, notice);
  },
});
