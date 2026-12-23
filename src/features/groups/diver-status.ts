import { DEFAULT_SHOP_RENTAL_ITEMS, type RentableItemKind } from "@/lib/gear/rentals";
import { entriesOf } from "@/lib/platform/typed-record";
import {
  type CalendarDate,
  shiftCalendarDate,
  shiftCalendarDateMonths,
} from "@/lib/time/calendar-date";

/**
 * **One word per diver on a group list** (glossary, "Group list"), decided
 * here and nowhere else, so the leader's page, the nudge and the boat's list
 * can never disagree about who is ready.
 *
 * - `not_started`: nothing saved yet, including a diver the leader typed in
 *   who has not opened their link.
 * - `needs_card`: answers saved, but no card the boat can check (agency,
 *   level and number together).
 * - `halfway`: a card, and something else the boat asks for is still blank.
 * - `ready`: everything the boat asks for.
 *
 * A status informs the leader; it never stops a diver from being on the list
 * the boat receives.
 */
export type GroupDiverStatus = "ready" | "halfway" | "needs_card" | "not_started";

/** What the boat asks for, beyond the card: each a code the page words. */
export type GroupDiverGap = "card" | "nitrox" | "last_dive" | "gear" | "sizes" | "emergency";

/** The answers this rule reads; a `group_list_divers` row satisfies it. */
export type GroupDiverAnswers = {
  answeredAt: Date | null;
  cardAgency: string | null;
  cardLevel: string | null;
  cardNumber: string | null;
  nitrox: boolean | null;
  lastDiveMonth: string | null;
  rents: readonly string[] | null;
  bcdSize: string | null;
  wetsuitSize: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
};

/**
 * What a group diver may say they rent: the kit every boat stocks for
 * everyone, the same set a new shop's catalog starts with.
 */
export const GROUP_RENTABLE_KINDS: readonly RentableItemKind[] = DEFAULT_SHOP_RENTAL_ITEMS;

/**
 * The sizes a boat cannot pack without. Fins, boots and weights are a
 * preference the crew settles on the dock; a BCD or a wetsuit in the wrong
 * size is a dive missed.
 */
const SIZE_NEEDED = {
  bcd: "bcdSize",
  wetsuit: "wetsuitSize",
} as const satisfies Partial<Record<RentableItemKind, keyof GroupDiverAnswers>>;

const filled = (value: string | null | undefined) => Boolean(value?.trim());

function hasCard(answers: GroupDiverAnswers): boolean {
  return filled(answers.cardAgency) && filled(answers.cardLevel) && filled(answers.cardNumber);
}

/** Every gap, in the order the form asks; empty when the diver is ready. */
export function groupDiverGaps(answers: GroupDiverAnswers): GroupDiverGap[] {
  const gaps: GroupDiverGap[] = [];
  if (!hasCard(answers)) gaps.push("card");
  if (answers.nitrox === null) gaps.push("nitrox");
  if (!filled(answers.lastDiveMonth)) gaps.push("last_dive");
  if (answers.rents === null) gaps.push("gear");
  else if (
    entriesOf(SIZE_NEEDED).some(
      ([kind, column]) => answers.rents?.includes(kind) && !filled(answers[column]),
    )
  ) {
    gaps.push("sizes");
  }
  if (!filled(answers.emergencyName) || !filled(answers.emergencyPhone)) gaps.push("emergency");
  return gaps;
}

export function groupDiverStatus(answers: GroupDiverAnswers): GroupDiverStatus {
  if (!answers.answeredAt) return "not_started";
  const gaps = groupDiverGaps(answers);
  if (gaps.length === 0) return "ready";
  return gaps.includes("card") ? "needs_card" : "halfway";
}

/**
 * The figures at the head of the boat's list. "Last dove over a year ago"
 * counts a diver whose last dive month ends more than a year before the trip:
 * the boat's cue to offer a refresher or a gentle first dive.
 */
export function groupListSummary(divers: readonly GroupDiverAnswers[], tripDate: CalendarDate) {
  const yearBefore = shiftCalendarDateMonths(tripDate, -12);
  return {
    total: divers.length,
    ready: divers.filter((diver) => groupDiverStatus(diver) === "ready").length,
    cardsOnFile: divers.filter(hasCard).length,
    nitrox: divers.filter((diver) => diver.nitrox === true).length,
    rentingGear: divers.filter((diver) => (diver.rents?.length ?? 0) > 0).length,
    lastDoveOverAYear: divers.filter(
      (diver) => diver.lastDiveMonth !== null && lastDayOfMonth(diver.lastDiveMonth) < yearBefore,
    ).length,
  };
}

/** `YYYY-MM-01` to the last day of that month. */
function lastDayOfMonth(firstOfMonth: CalendarDate): CalendarDate {
  return shiftCalendarDate(shiftCalendarDateMonths(firstOfMonth, 1), -1);
}
