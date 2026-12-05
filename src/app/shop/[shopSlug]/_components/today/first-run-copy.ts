import type { FirstRunChecklistCopy } from "@/app/shop/[shopSlug]/_components/today/FirstRunChecklist";
import { DIVE_AREAS } from "@/content/dive-areas";
import { DIVE_SITE_TEMPLATES } from "@/content/dive-site-templates";
import type { Shop } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import { catalogAreasForShop } from "@/lib/shop-setup/curated-defaults";
import { FIRST_RUN_STEP_COUNT } from "@/lib/shop-setup/onboarding";

/**
 * Every sentence the first-run checklist shows, in this reader's language.
 * The dive-site step's body names how many catalog sites lie in the shop's own
 * dive areas, and asks for the shop's own first site where none do.
 */
export function firstRunChecklistCopy(
  t: StaffTranslator,
  shop: Shop,
  counts: {
    diveSiteCount: number;
    doneCount: number;
    /** The private departure sign-up made, named in its step. */
    privateTripTitle?: string | null;
    /** The switching guide the set-up request named, for the import step's words. */
    switchingFrom?: string | null;
  },
): FirstRunChecklistCopy {
  const leaving = counts.switchingFrom ? getMigrationGuide(counts.switchingFrom)?.competitor : null;
  const localAreas = new Set(catalogAreasForShop(shop, DIVE_AREAS).map((area) => area.code));
  const localTemplateCount = DIVE_SITE_TEMPLATES.filter((template) =>
    localAreas.has(template.area),
  ).length;
  return {
    groupLabel: t("shopHome.firstRun.groupLabel"),
    subtitle: t("shopHome.firstRun.subtitle"),
    progress: t("shopHome.firstRun.progress", {
      done: counts.doneCount,
      total: FIRST_RUN_STEP_COUNT,
    }),
    contactTitle: t("shopHome.firstRun.contactTitle"),
    contactBody: t("shopHome.firstRun.contactBody"),
    contactAction: t("shopHome.firstRun.contactAction"),
    contactDone: t("shopHome.firstRun.contactDone"),
    profileTitle: t("shopHome.firstRun.profileTitle"),
    profileBody: t("shopHome.firstRun.profileBody"),
    profileAction: t("shopHome.firstRun.profileAction"),
    profileDone: t("shopHome.firstRun.profileDone"),
    unitsTitle: t("shopHome.firstRun.unitsTitle"),
    unitsBody: t("shopHome.firstRun.unitsBody", {
      currency: shop.currency.toUpperCase(),
      depth: t(
        shop.depthUnit === "feet" ? "shopHome.firstRun.unitsFeet" : "shopHome.firstRun.unitsMeters",
      ),
      temperature: t(
        shop.temperatureUnit === "fahrenheit"
          ? "shopHome.firstRun.unitsFahrenheit"
          : "shopHome.firstRun.unitsCelsius",
      ),
    }),
    unitsAction: t("shopHome.firstRun.unitsAction"),
    unitsDone: t("shopHome.firstRun.unitsDone"),
    siteTitle: t("shopHome.firstRun.siteTitle"),
    siteBody:
      localTemplateCount > 0
        ? t("shopHome.firstRun.siteBody", { count: localTemplateCount })
        : t("shopHome.firstRun.siteBodyOwn"),
    siteAction: t("shopHome.firstRun.siteAction"),
    siteDone: t("shopHome.firstRun.siteDone", { count: counts.diveSiteCount }),
    releaseTitle: t("shopHome.firstRun.releaseTitle"),
    releaseBody: t("shopHome.firstRun.releaseBody"),
    releaseAction: t("shopHome.firstRun.releaseAction"),
    releaseDone: t("shopHome.firstRun.releaseDone"),
    emergencyTitle: t("shopHome.firstRun.emergencyTitle"),
    emergencyBody: t("shopHome.firstRun.emergencyBody"),
    emergencyAction: t("shopHome.firstRun.emergencyAction"),
    emergencyDone: t("shopHome.firstRun.emergencyDone"),
    tripTitle: t("shopHome.firstRun.tripTitle"),
    tripBody: t("shopHome.firstRun.tripBody"),
    tripAction: t("shopHome.firstRun.tripAction"),
    tripDone: t("shopHome.firstRun.tripDone"),
    tripPrivateTitle: t("shopHome.firstRun.tripPrivateTitle", {
      title: counts.privateTripTitle ?? "",
    }),
    tripPrivateBody: t("shopHome.firstRun.tripPrivateBody"),
    tripPrivateAction: t("shopHome.firstRun.tripPrivateAction"),
    diversTitle: t("shopHome.firstRun.diversTitle"),
    diversBody: leaving
      ? t("shopHome.firstRun.diversBodyFrom", { system: leaving })
      : t("shopHome.firstRun.diversBody"),
    diversAction: t("shopHome.firstRun.diversAction"),
    diversDone: t("shopHome.firstRun.diversDone"),
    teamTitle: t("shopHome.firstRun.teamTitle"),
    teamBody: t("shopHome.firstRun.teamBody"),
    teamAction: t("shopHome.firstRun.teamAction"),
    teamDone: t("shopHome.firstRun.teamDone"),
    hide: t("shopHome.firstRun.hide"),
    scheduleTitle: t("shopHome.firstRun.scheduleTitle"),
    scheduleBody: t("shopHome.firstRun.scheduleBody"),
    scheduleCopy: t("shopHome.firstRun.scheduleCopy"),
    scheduleCopied: t("words.did.copied"),
    scheduleCopyFailed: t("shopHome.firstRun.scheduleCopyFailed"),
    stripeTitle: t("shopHome.firstRun.stripeTitle"),
    stripeBody: t("shopHome.firstRun.stripeBody"),
    stripeAction: t("shopHome.firstRun.stripeAction"),
    stripeDone: t("shopHome.firstRun.stripeDone"),
    doneBadge: t("shopHome.firstRun.doneBadge"),
  };
}
