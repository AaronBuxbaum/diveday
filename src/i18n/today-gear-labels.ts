import { cachedListFormat } from "@/lib/time/intl-cache";
import type { StaffTranslator } from "./staff-messages";

/**
 * The gear register's queue rows (ADR 20260815-minimal-gear-register). The
 * diver's name is an overdue/due-back row's subject, so the detail carries
 * the units and the window; a service row's subject is the unit itself.
 *
 * One row per diver, not per unit: three pieces of one kit that never came
 * home are one phone call, and three rows saying the same name read as three
 * people. The units are joined through `Intl.ListFormat`; a diver whose units
 * fell due on different days gets one sentence per day, because averaging the
 * date would invent one.
 */
export function gearOverdueDetailText(
  t: StaffTranslator,
  locale: string,
  input: { unitLabels: readonly string[]; dueOn: string },
): string {
  return t("today.gear.overdueDetail", gearUnitsParams(locale, input));
}

export function gearOverdueGroupText(t: StaffTranslator, items: number, people: number) {
  return {
    subject: t("today.gear.overdueItems", { count: items }),
    detail: t("today.gear.overduePeople", { count: people }),
  };
}

/**
 * **Who is bringing gear back today**, as one row's subject: up to three names, joined through
 * `Intl.ListFormat`, else a
 * count. The units are not named; the Rentals list the row opens has them.
 */
export function gearDueBackSubjectText(
  t: StaffTranslator,
  locale: string,
  names: readonly string[],
): string {
  return names.length <= 3
    ? cachedListFormat(locale, { type: "conjunction" }).format(names)
    : t("today.gear.dueBackPeople", { count: names.length });
}

export function gearDueBackDetailText(t: StaffTranslator): string {
  return t("today.gear.dueBackDetail");
}

function gearUnitsParams<T extends { unitLabels: readonly string[] }>(
  locale: string,
  input: T,
): Omit<T, "unitLabels"> & { units: string; count: number } {
  const { unitLabels, ...rest } = input;
  return {
    ...rest,
    units: cachedListFormat(locale, { type: "conjunction" }).format(unitLabels),
    count: unitLabels.length,
  };
}

/**
 * The evening's rental-fit question.
 *
 * It names the **size that went out**, never a direction. `gear_items.size` is
 * free text a shop writes for itself ("M", "3mm L"), so the app cannot know
 * that L is a size up from M, and the artboard's "went out a size up" is a
 * sentence only a human could have written truthfully.
 */
export function rentalFitConfirmDetailText(
  t: StaffTranslator,
  input: { personName: string; unitLabel: string; size: string },
): string {
  return t("today.gear.fitConfirmDetail", {
    name: input.personName,
    unitLabel: input.unitLabel,
    size: input.size,
  });
}

export function gearNeverPickedUpDetailText(
  t: StaffTranslator,
  locale: string,
  input: { unitLabels: readonly string[]; dueOn: string },
): string {
  return t("today.gear.neverPickedUpDetail", gearUnitsParams(locale, input));
}

export function gearServiceDueDetailText(
  t: StaffTranslator,
  input: { clockLabel: string; overdue: boolean; dueOn: string },
): string {
  return t(input.overdue ? "today.gear.serviceOverdueDetail" : "today.gear.serviceDueDetail", {
    clockLabel: input.clockLabel,
    dueOn: input.dueOn,
  });
}

export function openRentalsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openRentals");
}

export function openGearUnitActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openGearUnit");
}

/** A departure's Boat tab, where the pre-departure check names the kit aboard. */
/**
 * A snag's row: the line and what is wrong, then
 * who wrote it and how many departures have sailed with it since.
 */
export function boatSnagDetailText(
  t: StaffTranslator,
  snag: { itemLabel: string; note: string; notedByName: string; departuresSince: number },
): string {
  return t("today.detail.boatSnag", {
    item: snag.itemLabel,
    // The sentence closes the note itself; a crew's own full stop would double it.
    note: snag.note.replace(/[.\s]+$/u, ""),
    name: snag.notedByName,
    count: snag.departuresSince,
  });
}

export function openBoatCheckActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openBoatCheck");
}

/** The fleet page, where a boat's papers are renewed. */
export function openBoatsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openBoats");
}

/** A bench ticket still being worked after the day the shop promised it. */
export function workOrderLateDetailText(t: StaffTranslator, input: { promisedOn: string }): string {
  return t("benchFollowUp.today.pastPromise", { date: input.promisedOn });
}

/** A bench ticket ready for a week or more that nobody has collected. */
export function workOrderUncollectedDetailText(
  t: StaffTranslator,
  input: { readyOn: string },
): string {
  return t("benchFollowUp.today.uncollected", { date: input.readyOn });
}

export function openWorkOrderActionText(t: StaffTranslator): string {
  return t("benchFollowUp.today.openTicket");
}
