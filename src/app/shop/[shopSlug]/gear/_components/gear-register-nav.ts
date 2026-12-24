import type { FilterChip } from "@/components/ui/FilterChips";
import type { getGearRegisterPage } from "@/features/gear/gear-register-page";
import { gearItemKindLabel } from "@/i18n/gear-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { GEAR_KIND_ORDER, type GearItemKind } from "@/lib/gear/gear";
import { shopPath } from "@/lib/platform/staff-notices";

export type GearRegister = Awaited<ReturnType<typeof getGearRegisterPage>>;

/** Which of the register's readings is on screen: the fleet's groups, or a list that leaves them. */
export type GearRegisterShown = "fleet" | "deleted" | "service" | "rentals";

type GearHrefTarget = {
  kind?: GearItemKind;
  page?: number;
  view?: Exclude<GearRegisterShown, "fleet">;
  find?: string;
};

export function gearRegisterHref(shopSlug: string, target: GearHrefTarget): string {
  const query = new URLSearchParams();
  if (target.find) query.set("find", target.find);
  if (target.view) query.set("view", target.view);
  if (target.kind) query.set("kind", target.kind);
  if ((target.page ?? 1) > 1) query.set("page", String(target.page));
  const encoded = query.toString();
  const gear = shopPath(shopSlug, "gear");
  return encoded ? `${gear}?${encoded}` : gear;
}

export function gearRegisterChips({
  t,
  shopSlug,
  register: { countsByKind, serviceDue, rentalHolders, deletedPage },
  fleetTotal,
  shown,
  kind,
  find,
}: {
  t: StaffTranslator;
  shopSlug: string;
  register: GearRegister;
  fleetTotal: number;
  shown: GearRegisterShown;
  kind: GearItemKind | undefined;
  find: string | undefined;
}): FilterChip[] {
  const chips: FilterChip[] = [];
  if (fleetTotal > 0) {
    chips.push({
      key: "all",
      href: gearRegisterHref(shopSlug, { find }),
      active: shown === "fleet" && kind === undefined,
      label: t("gear.fleet.filterAll", { count: fleetTotal }),
    });
    for (const option of GEAR_KIND_ORDER) {
      const count = countsByKind.get(option) ?? 0;
      if (count === 0) continue;
      chips.push({
        key: option,
        href: gearRegisterHref(shopSlug, { kind: option, find }),
        active: shown === "fleet" && kind === option,
        label: t("gear.fleet.filterKind", { label: gearItemKindLabel(t, option), count }),
      });
    }
  }
  // The one reading no group owns: what the bench owes across the whole fleet, not just the wall
  // page in front of you.
  if (serviceDue.length > 0) {
    chips.push({
      key: "service-due",
      href: gearRegisterHref(shopSlug, { view: "service" }),
      active: shown === "service",
      label: t("gear.fleet.serviceDue.filter", { count: serviceDue.length }),
    });
  }
  // Who has the shop's gear, until when, and whether it is paid — only while somebody does.
  if (rentalHolders > 0) {
    chips.push({
      key: "rentals",
      href: gearRegisterHref(shopSlug, { view: "rentals" }),
      active: shown === "rentals",
      label: t("gearRentals.filter", { count: rentalHolders }),
    });
  }
  // The way back to a deleted unit, and the only one: it is off the fleet, off
  // every picker, and its own URL is a 404.
  if (deletedPage.total > 0) {
    chips.push({
      key: "deleted",
      href: gearRegisterHref(shopSlug, { view: "deleted" }),
      active: shown === "deleted",
      label: t("gear.deleted.filter", { count: deletedPage.total }),
    });
  }
  return chips;
}
