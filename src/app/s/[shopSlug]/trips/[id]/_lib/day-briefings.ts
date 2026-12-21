import { fieldGuideCards } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";

/**
 * Each of the day's dives with what the shop says lives at its site (the field-guide cards, in the
 * reader's words).
 */
export function dayBriefings<Dive, Site extends { id: string }>(
  tripDives: readonly { dive: Dive; diveSite: Site | null }[],
  extras: { creatures: ReadonlyMap<string, Parameters<typeof fieldGuideCards>[0]> },
  t: DiverTranslator,
) {
  return tripDives.map(({ dive, diveSite }) => ({
    dive,
    diveSite,
    creatures: fieldGuideCards(diveSite ? (extras.creatures.get(diveSite.id) ?? []) : [], t),
  }));
}
