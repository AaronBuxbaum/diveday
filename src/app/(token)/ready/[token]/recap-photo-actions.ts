"use server";

import { uploadRecapPhotos } from "@/app/(token)/recap/[token]/photo-upload";
import { recapTokenFor } from "@/db/after-the-dive/recap-links";
import { getDb } from "@/db/client";
import { seatOwnerFacts } from "@/features/boarding/ready-page";
import { defineTokenAction, go, leave } from "@/features/platform/token-action";
import { bounceTarget } from "./action-helpers";
import { readyDoor } from "./ready-doors";

/**
 * **A recap photo from the diver's own readiness link, the one door that may
 * share it with the boat** (H-20261014-share-photo-with-boat; security review of layer r5-4, F3).
 *
 * The verified readiness token names the booking, and a held seat shares
 * nothing (its holder may not be the person whose name the photo would carry).
 * Any other readiness link shares, the one a booking redirects to included.
 * The upload itself is the recap's own (`uploadRecapPhotos`), bound to a recap
 * token minted for that booking, so it lands where every recap action lands:
 * on `/recap/<token>`, which renders this same surface. The forwardable recap
 * link's own upload never honors the tick.
 */
export const uploadRecapPhotoFromReadyAction = defineTokenAction({
  door: readyDoor,
  run: async (context, _input, { form }) => {
    const { token } = context;
    if (!seatOwnerFacts(context.data)) return go(bounceTarget(token, "invalid"));
    const recapToken = await recapTokenFor(await getDb(), {
      shopId: context.data.shop.id,
      bookingId: context.bookingId,
    });
    if (!recapToken) return go(bounceTarget(token, "invalid"));
    return leave(
      await uploadRecapPhotos(recapToken, form, {
        // The sharer's own tick, off unless sent: only the literal "on" a checkbox
        // posts shares a photo with the rest of the boat.
        shareWithBoat: form.get("shareWithBoat") === "on",
      }),
    );
  },
});
