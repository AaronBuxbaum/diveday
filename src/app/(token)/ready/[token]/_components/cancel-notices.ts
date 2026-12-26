import type { PaymentStatus } from "@/db/schema";
import type { ReadyThreadData } from "@/features/boarding/ready-page";
import type { DiverMessageKey } from "@/i18n/messages";

const CANCEL_NOTICE: Record<PaymentStatus, DiverMessageKey | null> = {
  unpaid: null,
  deposit_paid: "ready.refundManual",
  paid: "ready.refundManual",
  partly_refunded: "ready.refundManual",
  waived: null,
  refunded: "ready.refundIssued",
};

/**
 * What to tell a diver whose seat is gone about money they had already paid —
 * derived from the booking's own current payment status and nothing else. It has
 * never been read off the query string: `?cancelled=1` is a trigger telling the
 * page to look, so a hand-edited URL can neither claim a refund that did not
 * happen nor hide one that did.
 *
 * Several distinct outcomes (past the free-cancellation window, no stated
 * window, a failed or part refund) read as one honest "the shop handles it"
 * message, since only the payment row's status survives to verify against.
 */
export function verifiedCancelNotice(
  paymentStatus: PaymentStatus | null | undefined,
): DiverMessageKey | null {
  return paymentStatus ? CANCEL_NOTICE[paymentStatus] : null;
}

/**
 * What cancelling right now would mean for money already paid. This is the one
 * consequence the button cannot show on its own, which is why it is the only
 * sentence beside it — a diver past the free-cancellation window learning that
 * *after* the irreversible tap is the failure this exists to prevent.
 */
export const CANCEL_PREVIEW_KEY: Record<ReadyThreadData["cancelPreview"], DiverMessageKey | null> =
  {
    refund: "ready.cancelPreviewRefund",
    forfeit: "ready.cancelPreviewForfeit",
    no_policy: "ready.cancelPreviewNoPolicy",
    unpaid: null,
  };
