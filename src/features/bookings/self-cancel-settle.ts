import type { PartyCancelOutcome } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { recordDiverSelfCancel } from "@/db/platform/operations";
import {
  type CancellationRefundSeen,
  sendBookingCancelledNotice,
} from "@/features/bookings/booking-cancelled-notice";
import { refundCancelledSeat } from "@/features/money/owed-cancellation-refunds";
import type { NotificationProvider } from "@/lib/messages/notifications/index";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";

type NoticeOptions = { provider?: NotificationProvider; now?: Date };

/**
 * What a party lead's cancel did to the seats they booked, as the email says
 * it: how many went with them and how many stayed booked. Counts only, read
 * off the same {@link PartyCancelOutcome} the settle acted on, and absent for a
 * lead with no party seats so their email reads exactly as it always did.
 */
export function partyCounts(
  party: PartyCancelOutcome | undefined,
): { cancelled: number; stayed: number } | undefined {
  if (!party) return undefined;
  const cancelled = party.cancelled.length;
  const stayed = party.stayed.length;
  return cancelled + stayed > 0 ? { cancelled, stayed } : undefined;
}

/**
 * **The refund, the trail line and the cancellation email for one seat a
 * diver's own cancel released** (`/ready` and the reply keyword alike).
 *
 * Caught, not left to throw: the cancellation already committed and the
 * diver's link is already revoked, so a refund failure (a transient DB error,
 * say) must never turn an already-successful cancellation into an error
 * response — the diver would see a generic failure with no way to tell the
 * destructive action actually went through. A refund that needs a person is
 * listed on Orders and Today (`refundCancelledSeat`); the diver just needs the
 * confirmation either way.
 */
export async function settleSelfCancelledSeat(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    notify: boolean;
    party?: { leadBookingId: string; seatName: string };
    /** A lead's own cancel: what happened to the party seats, told in their email. */
    partyOutcome?: PartyCancelOutcome;
  },
  options: NoticeOptions = {},
): Promise<CancellationRefundSeen> {
  const { shopId, bookingId } = input;
  let refund: CancellationRefundSeen = { status: "not_attempted" };
  try {
    refund = await refundCancelledSeat(db, { shopId, bookingId, by: "diver" });
    if (
      refund.status !== "no_policy" &&
      refund.status !== "unpaid" &&
      refund.status !== "credit_returned"
    ) {
      await trackEvent({ name: "refund_issued", auto: true, status: refund.status });
    }
  } catch (error) {
    log("booking.self_cancel_refund_failed", "error", {
      bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  // The departure's trail names the diver, so the owner's "who refunded what"
  // has an answer that is not a staffer. Caught for the same reason as the
  // refund: the cancellation has already happened.
  try {
    const recorded = await recordDiverSelfCancel(db, {
      shopId,
      bookingId,
      refunded: refund.status === "refunded",
      party: input.party,
    });
    // Null when the departure was deleted under the diver: no trail to write
    // on, so the act is at least in the log for a disputed refund (#2471).
    if (!recorded) log("booking.self_cancel_activity_skipped", "warn", { bookingId });
  } catch (error) {
    log("booking.self_cancel_activity_failed", "error", {
      bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  // The written record of what just happened, with the money in it: the page
  // says it once, and this is what the diver still has tomorrow.
  if (!input.notify) return refund;
  await sendBookingCancelledNotice(
    db,
    {
      shopId,
      bookingId,
      cancelledBy: "diver",
      // `selfCancelBooking` only ever cancels a booked seat.
      from: "booked",
      refund,
      party: partyCounts(input.partyOutcome),
    },
    options,
  );
  return refund;
}

/**
 * **Each party seat that went with its lead's cancel** (batch 6 item 10),
 * refunded under the same policy and named on the trail as the lead's act.
 * A seat with an address of its own is that diver's to hear about, so it gets
 * its own cancellation notice (glossary "Cancellation notice"); a seat on the
 * lead's address, or with none, stays quiet, since the lead already knows.
 */
export async function settleReleasedPartySeats(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; party: PartyCancelOutcome | undefined },
  options: NoticeOptions = {},
): Promise<void> {
  for (const seat of input.party?.cancelled ?? []) {
    await settleSelfCancelledSeat(
      db,
      {
        shopId: input.shopId,
        bookingId: seat.bookingId,
        notify: seat.ownAddress,
        party: { leadBookingId: input.leadBookingId, seatName: seat.seatName },
      },
      options,
    );
  }
}
