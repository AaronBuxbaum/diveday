import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { DiveIntentCount } from "@/lib/trips/dive-intent";

/** The same three as a line beside a name on a roster row. Never a warning tone. */
export const STAFF_RE_ENTRY_KEYS: Record<ReEntryAsk, StaffMessageKey> = {
  deck_word: "shared.reEntry.deckWord",
  easy_first_dive: "shared.reEntry.easyFirstDive",
  refresher_course: "shared.reEntry.refresherCourse",
};

/**
 * **The sentence the divemaster reads before a boat leaves** (D23/#1183, folded
 * into D12's count).
 *
 * Counts and nothing else. It names nobody, it suggests no pairing, and a shop
 * that reads it and does nothing has lost nothing — which is the whole of the
 * boundary both issues carry.
 *
 * Returns `null` for an empty tally, so every caller renders nothing at all
 * rather than a heading over an empty line. That is most departures for a long
 * while, and it will stay the ordinary case: the question is optional and
 * nothing nags anybody to answer it.
 */
export function staffDiveIntentLine(
  t: StaffTranslator,
  tally: readonly DiveIntentCount[],
  locale: string,
): string | null {
  if (tally.length === 0) return null;
  const phrases = tally.map(({ intent, count }) => t(`shared.diveIntent.${intent}`, { count }));
  // "On the list", never "Aboard": aboard is a stage the crew taps, and this
  // line is read before anybody has boarded.
  return t("shared.diveIntent.onTheList", {
    list: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(phrases),
  });
}
