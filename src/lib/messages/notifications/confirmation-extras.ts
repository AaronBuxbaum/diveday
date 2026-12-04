import type { ParticipantPricing, ParticipantType } from "@/lib/bookings/participant-types";
import {
  type CancellationTrip,
  cancellationDeadline,
  type DepositTrip,
  partyMoneyTerms,
} from "@/lib/money/deposits";
import type { DeskPayment } from "@/lib/money/desk-payment";
import { toShopCurrency } from "@/lib/money/money";
import { publicTripCalendarPath } from "@/lib/public-site/public-routes";
import type { CoursePricing } from "@/lib/training/courses";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";
import type { Notification } from "./kinds";

type BookingConfirmation = Extract<Notification, { kind: "booking_confirmation" }>;

/**
 * **What a confirmation carries besides the time** (ux review 2026-10-11,
 * items 4 and 5): where to go, a calendar link, this seat's money and the
 * free-cancellation window — the four things a diver used to reopen the trip
 * page for. One composer, so the confirmation sent at booking and the one a
 * staffer re-sends cannot say different things.
 *
 * The calendar link is the departure's public `.ics`, a page anybody may open:
 * it carries no capability. Absent with no public origin configured.
 */
export function confirmationExtras(input: {
  shop: Parameters<typeof meetingPointOfRows>[0] & {
    slug: string;
    currency: string | null;
    /** How the desk takes money, said after a figure due there (ideas item 21). */
    deskPayment?: DeskPayment | null;
  };
  trip: Parameters<typeof meetingPointOfRows>[1] &
    DepositTrip &
    ParticipantPricing &
    CancellationTrip & { id: string };
  course: CoursePricing | null;
  participantType: ParticipantType;
  /**
   * Every other seat the lead holds, by what it is (the party's unclaimed
   * seats). The money line then says the party's figure, "3 seats: $285.00,
   * due at the shop" (fourth UX review, item 5). Absent for a seat of one.
   */
  partyTypes?: readonly ParticipantType[];
  /** Whether this booking went to a card checkout (the shop takes payment online). */
  chargesOnline: boolean;
  origin: string | null;
  /** What the party's completed card checkout settled (`settledPartyPayment`), when it has. */
  partyPaid?: BookingConfirmation["partyPaid"] | null;
}): Pick<
  BookingConfirmation,
  "meetingPoint" | "calendarUrl" | "money" | "partyPaid" | "freeCancellationUntil"
> {
  const { shop, trip } = input;
  const money = partyMoneyTerms(
    trip,
    input.course,
    [input.participantType, ...(input.partyTypes ?? [])],
    input.chargesOnline,
  );
  const freeCancellationUntil = cancellationDeadline(trip);
  return {
    meetingPoint: meetingPointForMessage(meetingPointOfRows(shop, trip)),
    ...(input.origin
      ? {
          calendarUrl: new URL(
            publicTripCalendarPath(shop.slug, trip.id),
            `${input.origin}/`,
          ).toString(),
        }
      : {}),
    ...(money
      ? {
          money: {
            ...money,
            // One seat is the plain "Your seat" line; absent keeps the stored
            // shape of every confirmation sent before parties were summed.
            seats: money.seats > 1 ? money.seats : undefined,
            currency: toShopCurrency(shop.currency),
            ...(money.due === "at_shop" && shop.deskPayment
              ? { deskPayment: shop.deskPayment }
              : {}),
          },
        }
      : {}),
    ...(input.partyPaid ? { partyPaid: input.partyPaid } : {}),
    ...(freeCancellationUntil ? { freeCancellationUntil } : {}),
  };
}
