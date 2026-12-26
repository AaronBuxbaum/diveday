import type { DepositBalance } from "@/db/money/checkouts";
import type { bookings, courses, PaymentStatus } from "@/db/schema/index";
import type { ParticipantPricing } from "@/lib/bookings/participant-types";
import { seatListPriceCents } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";

type PartySeat = {
  booking: Pick<
    typeof bookings.$inferSelect,
    "id" | "status" | "claimedAt" | "tripId" | "participantType"
  >;
  payByDeadline: Date | null;
  leadTripId: string | null;
  paymentStatus: PaymentStatus | null;
  trip: { priceCents: number | null } & ParticipantPricing;
  course: typeof courses.$inferSelect | null;
};

export function seatPayableByLead(
  { booking, payByDeadline, leadTripId, paymentStatus, trip, course }: PartySeat,
  balance: DepositBalance | undefined,
  now: Date,
): { payable: boolean; payableBalance: boolean } {
  const leadMayPay =
    booking.status === "booked" &&
    (!payByDeadline || payByDeadline > now) &&
    booking.claimedAt === null &&
    booking.tripId === leadTripId;
  if (!leadMayPay || paymentStatus === "waived") return { payable: false, payableBalance: false };
  if (paymentStatus === "deposit_paid") {
    const owes = balance !== undefined && !balance.deskCollects;
    return { payable: owes, payableBalance: owes };
  }
  const priced = seatListPriceCents(trip, course, booking.participantType) !== null;
  return { payable: priced && !isCapturedPaymentStatus(paymentStatus), payableBalance: false };
}
