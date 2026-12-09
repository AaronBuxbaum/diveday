"use server";

import QRCode from "qrcode";
import { z } from "zod";
import { defineAnswer } from "@/features/platform/server-action";
import { issuePartyWaiver } from "@/features/waivers/party-waiver-queue";
import { publicAppUrl } from "@/lib/messages/notifications";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * The seat the desk picked in a party's queue. `guardianPresent` is the desk's
 * word that a parent or guardian is here to co-sign a minor's release, and only
 * a literal `true` says so.
 */
const partySeatBound = z.object({
  tripId: z.string(),
  leadBookingId: z.string(),
  bookingId: z.string(),
  guardianPresent: z.unknown().optional(),
});

/**
 * The counter tablet's QR for one seat's release: a `waiver_link` capability
 * (to the end of the departure day, spent by the signature; a code shown before keeps working), returned only as the locally encoded
 * image, never as a URL a staffer could copy.
 */
export const issuePartyWaiverQrAction = defineAnswer({
  gate: "staff",
  bound: partySeatBound,
  run: async (
    { db, shopId, personId },
    _input,
    { tripId, leadBookingId, bookingId, guardianPresent },
  ): Promise<{ ok: true; qr: string } | { ok: false; guardianCheck?: true }> => {
    const origin = publicAppUrl();
    if (!origin || !uuidParam(tripId) || !uuidParam(leadBookingId) || !uuidParam(bookingId))
      return { ok: false };
    const issued = await issuePartyWaiver(db, {
      shopId,
      tripId,
      leadBookingId,
      bookingId,
      // On the diver's trail: who showed the code.
      actorPersonId: personId,
      guardianPresent: guardianPresent === true,
    });
    if (!issued) return { ok: false };
    if ("guardianCheck" in issued) return { ok: false, guardianCheck: true };
    const url = new URL(`/waivers/${issued.token}`, `${origin}/`).toString();
    return { ok: true, qr: await QRCode.toDataURL(url, { margin: 4, width: 256 }) };
  },
});
