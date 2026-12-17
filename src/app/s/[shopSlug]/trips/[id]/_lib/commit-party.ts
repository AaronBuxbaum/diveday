import type { BookingRequest } from "@/db/bookings/bookings";
import type { ParticipantType } from "@/lib/bookings/participant-types";

/** The rows the public form commits for a party, one per seat. */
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
