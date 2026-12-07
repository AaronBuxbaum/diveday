"use server";

import { z } from "zod";
import { openMinorSeatWaiver } from "@/features/bookings/seat-claims";
import { parseForm, single } from "@/features/platform/form-parse";
import { defineTokenAction, go } from "@/features/platform/token-action";
import { base, partySeatWaiverPath } from "./action-helpers";
import { readyWriteDoor } from "./ready-doors";

const seatSchema = z.string().uuid();

/**
 * **"Sign Mia's waiver"** (H-20261014-parent-signs-minor-release, ADR 20261014-parent-signs-minor-release).
 * The lead opens the release of a seat they booked and declared "Under 18",
 * on their own device, and signs it as the parent: the waiver page asks for
 * the guardian's card beside the diver's signature for a declared minor.
 *
 * The lead's verified link is the authority and the posted seat id only says
 * which of *their* seats: `openMinorSeatWaiver` re-reads that the seat is in
 * this lead's party, in this shop, unclaimed, declared a minor, not held and
 * still owing a release, and refuses anything else with one answer. The
 * release is signed on the lead's own link, at
 * `partySeatWaiverPath`: no waiver link is minted, and nothing carries the
 * lead's token anywhere but the lead's own URL.
 */
const minorSeatForm = z.object({ bookingId: single(seatSchema) });

export const signMinorWaiverAction = defineTokenAction({
  door: readyWriteDoor,
  run: async (ctx, _input, { form: formData }) => {
    const { token } = ctx;
    const seat = parseForm(minorSeatForm, formData);
    if (!seat.ok) return go(`${base(token)}?error=minor-waiver#party-seats`);
    const opened = await openMinorSeatWaiver(ctx.db, {
      shopId: ctx.data.shop.id,
      leadBookingId: ctx.bookingId,
      seatBookingId: seat.data.bookingId,
    });
    if (!opened.ok) return go(`${base(token)}?error=minor-waiver#party-seats`);
    return go(partySeatWaiverPath(token, seat.data.bookingId));
  },
});
