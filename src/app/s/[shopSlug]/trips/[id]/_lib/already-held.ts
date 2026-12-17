import { after } from "next/server";
import type { AppDb } from "@/db/client";
import {
  heldSeatOnTrip,
  tellPartyNotBooked,
  tellSeatAlreadyHeld,
} from "@/features/bookings/seat-already-held";
import type { DiverLocale } from "@/i18n/settings";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";

/**
 * **An address that already holds a seat, or a party rolled back because one member does, is
 * answered by email and nothing else** (H-20260724-minimum-age-gate-fail).
 */
export function answerAlreadyHeld(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    /** The party as submitted, the lead first. */
    party: ReadonlyArray<{ fullName: string; email: string }>;
    /** Which member `createBookingParty` rolled back on. */
    failedIndex: number;
    /** The language the lead's own device asked for. */
    leadLocale: DiverLocale;
  },
): void {
  const { shopId, tripId, party, failedIndex } = input;
  const member = party[failedIndex];
  const lead = party[0];
  after(async () => {
    await trackEvent({ name: "booking_blocked", source: "diver", reason: "already_booked" });
    // The holder's note and the lead's are independent: a failed lookup of the
    // held seat is logged by code alone and never costs the lead their answer.
    try {
      const held = member?.email
        ? await heldSeatOnTrip(db, { shopId, tripId, email: member.email })
        : null;
      if (held) await tellSeatAlreadyHeld(db, held);
    } catch (error) {
      log("already_held.failed", "error", {
        tripId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
    // A lead who is the holder has just been told their own seat stands.
    if (failedIndex > 0 && lead?.email) {
      await tellPartyNotBooked(db, {
        shopId,
        tripId,
        to: lead.email,
        leadName: lead.fullName,
        locale: input.leadLocale,
      });
    }
  });
}
