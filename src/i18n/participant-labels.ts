import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { DiverTranslator } from "./messages";

export {
  STAFF_PASSENGER_COUNT_KEYS,
  staffJoinedDivingLabel,
  staffLeftDivingLabel,
  staffParticipantTypeLabel,
  staffPassengerCount,
  staffPassengerSplit,
  staffSeatTypeNote,
  staffSoulsOnBoardLine,
} from "./staff-participant-labels";

/**
 * The words on one trip line of a Stripe checkout: the trip's title, marked
 * as a deposit when it is one, and naming the seat when it is not a diver's,
 * so a party of a diver and a rider reads as two different things on the
 * hosted page and the receipt.
 */
export function describeCheckoutLine(
  t: DiverTranslator,
  parts: { isDeposit: boolean; tripTitle: string; participantType?: ParticipantType },
): string {
  const { isDeposit, tripTitle, participantType } = parts;
  if (participantType && participantType !== "diver") {
    const type = t(`participants.type.${participantType}`);
    return isDeposit
      ? t("checkoutLine.seatDeposit", { tripTitle, type })
      : t("checkoutLine.seatFull", { tripTitle, type });
  }
  return isDeposit
    ? t("checkoutLine.deposit", { tripTitle })
    : t("checkoutLine.full", { tripTitle });
}
