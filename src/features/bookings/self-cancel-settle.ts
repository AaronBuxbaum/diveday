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

/** Counts read off the same {@link PartyCancelOutcome}; absent for a lead with no party seats. */
export function partyCounts(
  party: PartyCancelOutcome | undefined,
): { cancelled: number; stayed: number } | undefined {
  if (!party) return undefined;
  const cancelled = party.cancelled.length;
  const stayed = party.stayed.length;
  return cancelled + stayed > 0 ? { cancelled, stayed } : undefined;
}

/** Refund, trail line and email for a seat the diver's own cancel released. Caught, never thrown: the cancel already committed, and an error page would hide that it went through. A refund needing a person is listed on Orders and Today. */
export async function settleSelfCancelledSeat(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    notify: boolean;
    party?: { leadBookingId: string; seatName: string };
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
      refund.status !== "not_owed" &&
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
  // Names the diver as the refunder. Caught: the cancel already happened.
  try {
    const refunded = refund.status === "refunded";
    const recorded = await db.transaction((tx) =>
      recordDiverSelfCancel(tx, { shopId, bookingId, refunded, party: input.party }),
    );
    // The departure was deleted: at least log it for a disputed refund.
    if (!recorded) log("booking.self_cancel_activity_skipped", "warn", { bookingId });
  } catch (error) {
    log("booking.self_cancel_activity_failed", "error", {
      bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  if (!input.notify) return refund;
  await sendBookingCancelledNotice(
    db,
    {
      shopId,
      bookingId,
      cancelledBy: "diver",
      from: "booked",
      refund,
      party: partyCounts(input.partyOutcome),
    },
    options,
  );
  return refund;
}

/** Refunded under the same policy, on the trail as the lead's act. A seat with its own address gets its own notice; the lead's own address stays quiet. */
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
