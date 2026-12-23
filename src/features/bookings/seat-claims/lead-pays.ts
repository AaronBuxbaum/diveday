import type { AppDb } from "@/db/client";
import { depositBalanceOf } from "@/db/money/checkouts";
import type { bookings, courses, PaymentStatus } from "@/db/schema/index";
import type { ParticipantPricing } from "@/lib/bookings/participant-types";
import { seatListPriceCents } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";

type PartySeat = {
  booking: Pick<
    typeof bookings.$inferSelect,
    "id" | "status" | "groupHoldUntil" | "claimedAt" | "tripId" | "participantType"
  >;
  leadTripId: string | null;
  paymentStatus: PaymentStatus | null;
  trip: { priceCents: number | null } & ParticipantPricing;
  course: typeof courses.$inferSelect | null;
};

export async function seatPayableByLead(
  db: AppDb,
  shopId: string,
  { booking, leadTripId, paymentStatus, trip, course }: PartySeat,
  now: Date,
): Promise<{ payable: boolean; payableBalance: boolean }> {
  const leadMayPay =
    booking.status === "booked" &&
    (!booking.groupHoldUntil || booking.groupHoldUntil > now) &&
    booking.claimedAt === null &&
    booking.tripId === leadTripId;
  if (!leadMayPay || paymentStatus === "waived") return { payable: false, payableBalance: false };
  if (paymentStatus === "deposit_paid") {
    const balance = await depositBalanceOf(db, shopId, booking.id);
    const owes = balance !== null && !balance.deskCollects;
    return { payable: owes, payableBalance: owes };
  }
  const priced = seatListPriceCents(trip, course, booking.participantType) !== null;
  return { payable: priced && !isCapturedPaymentStatus(paymentStatus), payableBalance: false };
}
