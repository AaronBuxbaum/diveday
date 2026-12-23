import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import type {
  CloseoutDepartureStatus,
  CloseoutPlanChange,
  OpenCount,
} from "@/lib/day/closeout-kinds";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { StaffTranslator } from "./staff-messages";

/**
 * The day's closing words, keyed by the codes `src/features/day/today/closeout.ts` produces —
 * the same split `src/i18n/today-labels.ts` keeps for the queue: the lib
 * decides *what* is true, this file says where the words live, and the surface
 * does the `t()` call.
 *
 * The day's headline and its sentence used to be here too, one per
 * `CloseoutShape`. They went with the page they headlined (H-20260827-close-out-remain-own): the evening
 * is a state of the shop home, whose h1 is the standing time-aware greeting at
 * every hour and whose summary sentence is the spine's own.
 */

/**
 * The sentence under a departure's status chip. `time` is the formatted
 * shop-local clock time the sentence needs — return time for `still_out`,
 * departure time for `not_departed` — already formatted by the caller for the
 * request locale.
 *
 * **The `all_home` fall-through has no count in it, on purpose**. Its only caller reaches this
 * function when the station is not
 * printing the homecoming numbers, which for an `all_home` station means
 * `sailed === 0` — an empty boat, or one whose whole roster stayed ashore. It
 * used to interpolate `booked` through a plural whose `one`/`other` branches
 * that guard made unreachable, and those branches said "10 divers, head count
 * closed" one line from "9 of 9 back". Unreachable copy carrying the wrong
 * meaning is a trap for whoever moves the guard next, so it is deleted rather
 * than left standing.
 */
export function closeoutDepartureDetailText(
  t: StaffTranslator,
  departure: {
    status: CloseoutDepartureStatus;
    gapReason: RollCallGapReason | null;
    uncounted: number;
    diveNumber: number;
    openCount?: OpenCount;
  },
  time: string,
): string {
  if (departure.gapReason) {
    return t(`closeout.departures.detail.${departure.gapReason}`, {
      count: departure.uncounted,
      dive: departure.diveNumber,
    });
  }
  switch (departure.status) {
    case "still_out": {
      // A count still being taken keeps its dive and each half's open count
      // (src/features/day/today/closeout.ts, `countStillBeingTaken`), so the station says it
      // is open and who is still to mark: people and crew, never folded.
      const open = departure.openCount;
      if (open && departure.diveNumber >= 1 && open.people + open.crew > 0) {
        const half = open.people > 0 && open.crew > 0 ? "both" : open.crew > 0 ? "crew" : "people";
        return t("closeout.departures.detail.stillOutCountOpen", {
          dive: departure.diveNumber,
          half,
          people: open.people,
          crew: open.crew,
          time,
        });
      }
      return t("closeout.departures.detail.stillOut", { time });
    }
    case "not_departed":
      return t("closeout.departures.detail.notDeparted", { time });
    case "all_home":
    case "count_open":
    case "unreconciled":
      return t("closeout.departures.detail.allHome");
  }
}

/**
 * **The plan-change clause** — one per dive that moved,
 * joined the same way the open-seats clauses are.
 *
 * A dive that changed with no reason recorded still gets its clause, without
 * one. The reason is never inferred: a crew that moved the boat and said
 * nothing about why has a record saying the site changed, which is the true
 * half of it.
 */
export function planChangeText(
  t: StaffTranslator,
  locale: string,
  changes: readonly CloseoutPlanChange[],
): string | null {
  if (changes.length === 0) return null;
  const clauses = changes.map((change) =>
    change.reasonCode
      ? t("shopHome.spine.close.planChange.movedWithReason", {
          dive: change.diveNumber,
          site: change.siteName,
          reason: t(`manifest.planChange.reason.${change.reasonCode}`).toLocaleLowerCase(locale),
        })
      : t("shopHome.spine.close.planChange.moved", {
          dive: change.diveNumber,
          site: change.siteName,
        }),
  );
  // **One sentence, and the framing said once.** Each clause used to open with
  // "the plan changed:" in lower case, which put a second sentence-fragment on
  // the end of a station line that had already finished a sentence — and two
  // moved dives said it twice, joined by "and". The framing belongs to the
  // sentence; the clauses are what differ (principle 9).
  return t("shopHome.spine.close.planChange.sentence", {
    changes: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(clauses),
  });
}
