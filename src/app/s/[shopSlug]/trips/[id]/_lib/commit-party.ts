import type { BookingRequest } from "@/db/bookings/bookings";
import type { ParticipantType } from "@/lib/bookings/participant-types";

/**
 * The rows the public form commits for a party, one per seat.
 *
 * The form asks nothing about anybody's diving, so no row carries a declaration or a dive
 * purpose: `/ready/<token>` asks the diver whose seat it is, after the sale. A member who chose
 * "use the main contact's email" has none, and never borrows the lead's. Only the lead's phone
 * is collected. The partner referral rides on every seat, the lead's included: one person
 * booking four through a hotel's link is four divers that hotel sent.
 */
export function commitParty({
  shopId,
  tripId,
  party,
  partyTypes,
  phone,
  referralSource,
  holdUntil,
}: {
  shopId: string;
  tripId: string;
  party: readonly {
    fullName: string;
    email: string;
    minorDeclared: boolean;
    declaredAge?: number;
    unnamedGuest: boolean;
  }[];
  partyTypes: readonly (ParticipantType | undefined)[];
  phone: string;
  referralSource: string | null;
  holdUntil: Date | null;
}): { requests: BookingRequest[]; options: { holdUntil?: Date } } {
  return {
    requests: party.map((entry, index) => ({
      shopId,
      tripId,
      actor: "public" as const,
      ...entry,
      participantType: partyTypes[index] ?? "diver",
      email: entry.email || undefined,
      phone: index === 0 && phone ? phone : undefined,
      referralSource,
    })),
    options: holdUntil ? { holdUntil } : {},
  };
}
