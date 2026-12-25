import type { PaymentStatus } from "@/db/schema";
import type { ParticipantPricing, ParticipantType } from "@/lib/bookings/participant-types";
import { seatBalanceOwedCents, seatListPriceCents } from "@/lib/money/deposits";
import type { CoursePricing } from "@/lib/training/courses";

type JoinedSeatPrice = {
  trip: { priceCents: number | null } & ParticipantPricing;
  participantType: ParticipantType;
  courseTitle: string | null;
  coursePriceCents: number | null;
  courseELearningPriceCents: number | null;
};

export function seatListPriceCentsFromJoinedRow(input: JoinedSeatPrice): number | null {
  const course: CoursePricing | null =
    input.courseTitle !== null
      ? {
          title: input.courseTitle,
          priceCents: input.coursePriceCents,
          eLearningPriceCents: input.courseELearningPriceCents,
        }
      : null;
  return seatListPriceCents(input.trip, course, input.participantType);
}

/**
 * The balance for a seat represented by joined trip, course, and payment
 * columns. The course title is the join-presence sentinel; its price columns
 * remain independently nullable. Callers keep their joins and tenant scope.
 */
export function seatBalanceOwedCentsFromJoinedRow(
  input: JoinedSeatPrice & {
    paymentStatus: PaymentStatus | null;
    paidTowardFareCents: number | null;
  },
): number | null {
  return seatBalanceOwedCents(
    seatListPriceCentsFromJoinedRow(input),
    input.paymentStatus
      ? { status: input.paymentStatus, amountCents: input.paidTowardFareCents }
      : null,
  );
}
