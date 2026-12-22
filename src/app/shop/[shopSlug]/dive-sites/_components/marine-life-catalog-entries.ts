import { marineLifeCatalogCards } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";
import { capturePhoto } from "@/lib/sites/marine-life-tiles";
import type { FieldGuideCatalogEntry } from "./FieldGuideEditor";

/**
 * DiveDay's species catalog, resolved and flattened for the picker's `<datalist>`. The whole
 * catalog rides to the browser — about 330 short records, roughly the weight of one of the photos
 * on this same form — because a `<datalist>` is a real autocomplete only when it holds the options.
 */
export function marineLifeCatalogEntries(t: DiverTranslator): FieldGuideCatalogEntry[] {
  return marineLifeCatalogCards(t).map((card) => ({
    slug: card.slug,
    name: card.name,
    scientificName: card.scientificName,
    kind: card.kind,
    description: card.description,
    // Minted here, on the server, and passed into the `"use client"` editor as data — which is what
    // lets the capture rewrite read a server-only flag.
    imageUrl: capturePhoto(card.imageUrl, 80),
  }));
}
