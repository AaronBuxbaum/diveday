import type { DiverTranslator } from "@/i18n/messages";

/**
 * How the storefront's identity band lays out: how many panels it has, and whether they sit beside
 * the shop's name or under it.
 */
export function identityBand(
  quiet: boolean,
  nextBoat: boolean,
  shop: { brandHeroImageUrl: string | null; description: string | null },
) {
  const heroImageUrl = shop.brandHeroImageUrl;
  const description = shop.description;
  const panels = (quiet ? 1 : 0) + (nextBoat ? 1 : 0);
  const beside = panels > 0 && (heroImageUrl !== null || Boolean(description));
  return { identityPanels: panels, panelsBeside: beside, nextBoatFlat: !beside && panels === 1 };
}

/** The month rail's two sides: the schedule a month either way, filters kept. */
export function monthRailSides(
  previousKey: string | null,
  nextKey: string | null,
  monthHref: (monthKey: string) => string,
  t: DiverTranslator,
) {
  const side = (key: string | null, label: string) =>
    key ? { href: monthHref(key), label } : null;
  return {
    previous: side(previousKey, t("schedule.previousMonth")),
    next: side(nextKey, t("schedule.nextMonth")),
  };
}
