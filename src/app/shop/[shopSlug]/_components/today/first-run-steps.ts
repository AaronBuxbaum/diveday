import { DIVE_AREAS } from "@/content/dive-areas";
import { DIVE_SITE_TEMPLATES } from "@/content/dive-site-templates";
import type { Shop } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { settingsFragmentHref } from "@/lib/platform/settings-fragments";
import { shopPath } from "@/lib/platform/staff-notices";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import { catalogAreasForShop } from "@/lib/shop-setup/curated-defaults";

/** What the shop has done so far, as the checklist reads it (`FirstRunFacts["steps"]`). */
export type FirstRunProgress = {
  contactDone: boolean;
  profileDone: boolean;
  diveSiteCount: number;
  /** The shop has saved its units at least once. */
  unitsDone: boolean;
  /** The live release is no longer DiveDay's sample text (`isSampleRelease`). */
  releaseDone: boolean;
  /** The emergency card carries a number to dial (`emergencyCardHasNumbers`). */
  emergencyDone: boolean;
  /** A public departure exists. */
  tripDone?: boolean;
  /** The private departure sign-up made, while nothing is on sale. */
  privateTrip?: { id: string; title: string } | null;
  /** Any diver is on file. */
  diversDone?: boolean;
  /** Anyone besides the owner has been invited. */
  teamDone?: boolean;
  /** The switching guide the set-up request named: the import opens on it. */
  switchingFrom?: string | null;
};

/** One step: where it leads, and its words open and settled. */
export type FirstRunStep = {
  id: string;
  done: boolean;
  title: string;
  /** The sentence under the title: what to do, or what is now true. */
  body: string;
  action: string;
  href: string;
};

/** How many of the published site templates are in this shop's own waters. */
function localTemplateCount(shop: Shop): number {
  const localAreas = new Set(catalogAreasForShop(shop, DIVE_AREAS).map((area) => area.code));
  return DIVE_SITE_TEMPLATES.filter((template) => localAreas.has(template.area)).length;
}

/** The units sentence names every unit the shop was started on, so the guess is checkable. */
function unitsBody(t: StaffTranslator, shop: Shop): string {
  return t("shopHome.firstRun.unitsBody", {
    currency: shop.currency.toUpperCase(),
    depth: t(
      shop.depthUnit === "feet" ? "shopHome.firstRun.unitsFeet" : "shopHome.firstRun.unitsMeters",
    ),
    temperature: t(
      shop.temperatureUnit === "fahrenheit"
        ? "shopHome.firstRun.unitsFahrenheit"
        : "shopHome.firstRun.unitsCelsius",
    ),
  });
}

/** The steps that get a shop ready for its first departure, in the order they are walked. */
function shopSteps(
  t: StaffTranslator,
  shop: Shop,
  shopSlug: string,
  progress: FirstRunProgress,
): FirstRunStep[] {
  const { contactDone, profileDone, unitsDone, diveSiteCount, releaseDone, emergencyDone } =
    progress;
  const templates = localTemplateCount(shop);
  return [
    {
      id: "contact",
      done: contactDone,
      title: t("shopHome.firstRun.contactTitle"),
      body: t(contactDone ? "shopHome.firstRun.contactDone" : "shopHome.firstRun.contactBody"),
      action: t("shopHome.firstRun.contactAction"),
      // Straight to the open contact row — the settings hub keeps its forms behind summary
      // rows, and a link that promises a form must land on it open.
      href: settingsFragmentHref(shopSlug, "contact"),
    },
    {
      id: "profile",
      done: profileDone,
      title: t("shopHome.firstRun.profileTitle"),
      body: t(profileDone ? "shopHome.firstRun.profileDone" : "shopHome.firstRun.profileBody"),
      action: t("shopHome.firstRun.profileAction"),
      href: `/shop/${shopSlug}/settings/profile`,
    },
    {
      id: "units",
      done: unitsDone,
      title: t("shopHome.firstRun.unitsTitle"),
      body: unitsDone ? t("shopHome.firstRun.unitsDone") : unitsBody(t, shop),
      action: t("shopHome.firstRun.unitsAction"),
      href: settingsFragmentHref(shopSlug, "units"),
    },
    {
      id: "site",
      done: diveSiteCount > 0,
      title: t("shopHome.firstRun.siteTitle"),
      body:
        diveSiteCount > 0
          ? t("shopHome.firstRun.siteDone", { count: diveSiteCount })
          : templates > 0
            ? t("shopHome.firstRun.siteBody", { count: templates })
            : t("shopHome.firstRun.siteBodyOwn"),
      action: t("shopHome.firstRun.siteAction"),
      // The **library**, not its blank form (slice 10d). A shop with no sites is offered two
      // doors there — write one, or take one of the published templates — and a link that lands
      // straight on an empty form has quietly made that choice for them (ADR
      // 20260827-the-shops-shelves).
      href: `/shop/${shopSlug}/dive-sites`,
    },
    // **The one legal document, read before anyone can sign it.** Sign-up publishes DiveDay's
    // sample release as version 1, so the first departure saved below lists a trip whose divers
    // sign words nobody at the shop has read. Placed before the departure for that reason, and
    // done only when the live text is the shop's own. The door lands on the editor open
    // (`#release`).
    {
      id: "release",
      done: releaseDone,
      title: t("shopHome.firstRun.releaseTitle"),
      body: t(releaseDone ? "shopHome.firstRun.releaseDone" : "shopHome.firstRun.releaseBody"),
      action: t("shopHome.firstRun.releaseAction"),
      href: `${shopPath(shopSlug, "settings", "waivers")}#release`,
    },
    {
      id: "emergency",
      done: emergencyDone,
      title: t("shopHome.firstRun.emergencyTitle"),
      body: t(
        emergencyDone ? "shopHome.firstRun.emergencyDone" : "shopHome.firstRun.emergencyBody",
      ),
      action: t("shopHome.firstRun.emergencyAction"),
      href: shopPath(shopSlug, "settings", "emergency-reference"),
    },
  ];
}

/**
 * The departure step. The one sign-up made is private until the shop prices it, so the step
 * opens that departure's edit rather than a blank one beside it.
 */
function tripStep(
  t: StaffTranslator,
  shopSlug: string,
  { tripDone = false, privateTrip = null }: FirstRunProgress,
): FirstRunStep {
  const settled = tripDone ? t("shopHome.firstRun.tripDone") : null;
  return privateTrip
    ? {
        id: "trip",
        done: tripDone,
        title: t("shopHome.firstRun.tripPrivateTitle", { title: privateTrip.title }),
        body: settled ?? t("shopHome.firstRun.tripPrivateBody"),
        action: t("shopHome.firstRun.tripPrivateAction"),
        href: `${shopPath(shopSlug, "trips", privateTrip.id)}?view=edit`,
      }
    : {
        id: "trip",
        done: tripDone,
        title: t("shopHome.firstRun.tripTitle"),
        body: settled ?? t("shopHome.firstRun.tripBody"),
        action: t("shopHome.firstRun.tripAction"),
        href: `/shop/${shopSlug}/schedule/board?add=1`,
      };
}

/** The people steps, after the schedule has something on it: the divers, then the team. */
function peopleSteps(
  t: StaffTranslator,
  shopSlug: string,
  { diversDone = false, teamDone = false, switchingFrom = null }: FirstRunProgress,
): FirstRunStep[] {
  const leaving = switchingFrom ? getMigrationGuide(switchingFrom)?.competitor : null;
  return [
    {
      id: "divers",
      done: diversDone,
      title: t("shopHome.firstRun.diversTitle"),
      body: diversDone
        ? t("shopHome.firstRun.diversDone")
        : leaving
          ? t("shopHome.firstRun.diversBodyFrom", { system: leaving })
          : t("shopHome.firstRun.diversBody"),
      action: t("shopHome.firstRun.diversAction"),
      href: `${shopPath(shopSlug, "settings", "import")}${
        switchingFrom ? `?from=${encodeURIComponent(switchingFrom)}` : ""
      }`,
    },
    {
      id: "team",
      done: teamDone,
      title: t("shopHome.firstRun.teamTitle"),
      body: t(teamDone ? "shopHome.firstRun.teamDone" : "shopHome.firstRun.teamBody"),
      action: t("shopHome.firstRun.teamAction"),
      href: shopPath(shopSlug, "settings", "team"),
    },
  ];
}

/**
 * **Every step of the first-run checklist, in order.** The schedule link sits between the two
 * lists, and Stripe's row is a plain link of its own after them.
 */
export function firstRunSteps(
  t: StaffTranslator,
  shop: Shop,
  shopSlug: string,
  progress: FirstRunProgress,
): { beforeSchedule: FirstRunStep[]; afterSchedule: FirstRunStep[] } {
  return {
    beforeSchedule: [...shopSteps(t, shop, shopSlug, progress), tripStep(t, shopSlug, progress)],
    afterSchedule: peopleSteps(t, shopSlug, progress),
  };
}
