"use server";

import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { refundPaidAfterCloseCheckout } from "@/features/money/checkouts-paid-after-close";
import { attributeUnattributedRefund } from "@/features/money/unattributed-refunds";
import { parseForm } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";

const refundForm = z.object({ checkoutId: z.string().default("") });

const NOTICE_FOR = {
  refunded: "paid-after-close-refunded",
  not_owed: "paid-after-close-refunded",
  in_progress: "paid-after-close-in-progress",
  needs_reconciliation: "paid-after-close-needs-check",
  not_connected: "paid-after-close-not-connected",
  failed: "paid-after-close-failed",
} as const;

/**
 * Refund money a diver paid on a checkout DiveDay had already closed, from the Orders index queue.
 * Owner/manager work like every refund (H-20260724-staff-role-reach), behind the money step-up; the
 * checkout is read under the session's own shop, never trusted from the form beyond its id.
 */
export const refundPaidAfterCloseAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const session = ctx.session;
    const db = ctx.db;
    const back = shopPath(session.user.shopSlug, "orders");
    if (!(await canPerson(db, session.user.shopId, session.user.personId, "refund"))) {
      return land(back, "not-authorized-refund");
    }
    if (!(await hasRequiredStepUp(db, session, "money"))) {
      return land(stepUpChallengeUrl(session.user.shopSlug, "money", back));
    }
    const parsed = parseForm(refundForm, ctx.form);
    const checkoutId = (parsed.ok && uuidParam(parsed.data.checkoutId)) || "";
    const outcome = checkoutId
      ? await refundPaidAfterCloseCheckout(db, {
          shopId: session.user.shopId,
          checkoutId: checkoutId,
          actorPersonId: session.user.personId,
        })
      : ({ status: "failed" } as const);
    return land(back, NOTICE_FOR[outcome.status]);
  },
});

const matchForm = z.object({
  intentId: z.string().default(""),
  bookingId: z.string().default(""),
  holdId: z.string().default(""),
  failedRefund: z.string().default(""),
});

const MATCH_NOTICE_FOR = {
  matched: "stripe-refund-matched",
  partly: "stripe-refund-partly-matched",
  not_found: "stripe-refund-not-matched",
  not_on_checkout: "stripe-refund-not-matched",
  nothing_held: "stripe-refund-not-matched",
} as const;

/**
 * Say which seat a refund made in the Stripe dashboard on a party's checkout was for, from the
 * Orders index queue. Owner/manager work like every refund (H-20260724-staff-role-reach), behind
 * the money step-up; both ids are only handles, read again under the session's own shop.
 */
export const matchStripeRefundAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const session = ctx.session;
    const db = ctx.db;
    const back = shopPath(session.user.shopSlug, "orders");
    if (!(await canPerson(db, session.user.shopId, session.user.personId, "refund"))) {
      return land(back, "not-authorized-refund");
    }
    if (!(await hasRequiredStepUp(db, session, "money"))) {
      return land(stepUpChallengeUrl(session.user.shopSlug, "money", back));
    }
    const parsed = parseForm(matchForm, ctx.form);
    const intentId = (parsed.ok && uuidParam(parsed.data.intentId)) || "";
    const bookingId = (parsed.ok && uuidParam(parsed.data.bookingId)) || "";
    const holdId = (parsed.ok && uuidParam(parsed.data.holdId)) || "";
    const failedRefund = parsed.ok && parsed.data.failedRefund === "yes";
    const seat = holdId ? { holdId } : bookingId ? { bookingId } : null;
    const target = failedRefund ? "failed_refund" : seat;
    const outcome =
      intentId && target
        ? await attributeUnattributedRefund(db, {
            shopId: session.user.shopId,
            intentId,
            actorPersonId: session.user.personId,
            target,
          })
        : ({ status: "not_found" } as const);
    const notice =
      outcome.status === "attributed"
        ? MATCH_NOTICE_FOR[outcome.remainingCents > 0 ? "partly" : "matched"]
        : MATCH_NOTICE_FOR[outcome.status];
    return land(back, notice);
  },
});
