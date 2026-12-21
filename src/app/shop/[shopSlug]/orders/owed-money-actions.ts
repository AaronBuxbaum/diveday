"use server";

import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { refundOrder } from "@/db/money/orders";
import { markReconciliationHoldHandled } from "@/db/money/payment-operations";
import { listUnfinished } from "@/db/platform/unfinished";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { requireStaffSession } from "@/features/accounts/session";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import {
  clearCancellationRefundOwed,
  markOwedCancellationReturned,
  refundOwedCancellationByCard,
} from "@/features/money/owed-cancellation-refunds";
import { parseForm } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { defineAction, land } from "@/features/platform/server-action";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";

const idForm = z.object({ id: z.string().default("") });

/**
 * The money queues' one gate: owner/manager work like every refund (H-20260724-staff-role-reach),
 * behind the money step-up. The id is only a handle, read again under the session's own shop.
 */
async function moneyGate(formData: FormData) {
  const session = await requireStaffSession();
  const db = await getDb();
  const back = shopPath(session.user.shopSlug, "orders");
  if (!(await canPerson(db, session.user.shopId, session.user.personId, "refund"))) {
    revalidateAndRedirect(back, noticeUrl(back, "not-authorized-refund"));
  }
  if (!(await hasRequiredStepUp(db, session, "money"))) {
    revalidateAndRedirect(back, stepUpChallengeUrl(session.user.shopSlug, "money", back));
  }
  const parsed = parseForm(idForm, formData);
  const id = (parsed.ok && uuidParam(parsed.data.id)) || "";
  if (!id) revalidateAndRedirect(back, noticeUrl(back, "owed-money-gone"));
  return { db, back, id, shopId: session.user.shopId, personId: session.user.personId };
}

/** Send a cancelled seat's money back to the card it came from. */
export const refundOwedCancellationAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, back, id, shopId } = await moneyGate(ctx.form);
    const outcome = await refundOwedCancellationByCard(db, { shopId, bookingId: id });
    const notice =
      outcome.status === "refunded" || outcome.status === "already_refunded"
        ? "owed-refund-sent"
        : outcome.status === "in_progress"
          ? "paid-after-close-in-progress"
          : outcome.status === "needs_reconciliation"
            ? "paid-after-close-needs-check"
            : outcome.status === "manual"
              ? "owed-refund-not-by-card"
              : outcome.status === "failed"
                ? "paid-after-close-failed"
                : "owed-money-gone";
    return land(back, notice);
  },
});

/** The money went back by hand: the seat reads refunded and leaves the list. */
export const markOwedCancellationReturnedAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, back, id, shopId, personId } = await moneyGate(ctx.form);
    const t = staffTranslator(await requestLocale());
    const outcome = await markOwedCancellationReturned(db, {
      shopId,
      bookingId: id,
      personId,
      note: t("orders.index.owedCancellationRefunds.returnedNote"),
    });
    return land(back, outcome === "returned" ? "owed-refund-marked" : "owed-money-gone");
  },
});

/** The shop keeps this money: the seat leaves the list, its payment untouched. */
export const keepCancelledSeatMoneyAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, back, id, shopId } = await moneyGate(ctx.form);
    await clearCancellationRefundOwed(db, { shopId, bookingId: id });
    return land(back, "owed-refund-kept");
  },
});

export const markPaymentHoldHandledAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, back, id, shopId, personId } = await moneyGate(ctx.form);
    const outcome = await markReconciliationHoldHandled(db, {
      shopId,
      holdId: id,
      actorPersonId: personId,
    });
    return land(back, outcome === "handled" ? "payment-hold-handled" : "owed-money-gone");
  },
});

/** Refund again a refund Stripe reported failed, for what is still owed on its order. */
export const refundFailedRefundAgainAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, back, id, shopId } = await moneyGate(ctx.form);
    const failure = (await listUnfinished(db, shopId, "failed_refund")).find(
      (row) => row.id === id,
    );
    if (!failure?.orderId) {
      return land(back, "owed-money-gone");
    }
    const outcome = await refundOrder(db, shopId, failure.orderId, undefined, {
      amountCents: failure.amountCents,
    });
    const notice =
      outcome.status === "refunded"
        ? "owed-refund-sent"
        : outcome.status === "in_progress"
          ? "paid-after-close-in-progress"
          : outcome.status === "needs_reconciliation"
            ? "paid-after-close-needs-check"
            : "paid-after-close-failed";
    return land(back, notice);
  },
});
