import type { DiverMessageKey } from "@/i18n/messages";
import type { ExposureSuit } from "@/lib/sites/diver-planning";

/**
 * `exposureSuitFor` returns a band code (src/lib/sites/diver-planning.ts); this is where each one
 * becomes the sentence a diver reads.
 */
export const EXPOSURE_SUIT_KEYS: Record<ExposureSuit, DiverMessageKey> = {
  swimwear: "trip.exposureSuit.swimwear",
  shorty: "trip.exposureSuit.shorty",
  wetsuit5mm: "trip.exposureSuit.wetsuit5mm",
  wetsuit7mm: "trip.exposureSuit.wetsuit7mm",
  drysuit: "trip.exposureSuit.drysuit",
};
