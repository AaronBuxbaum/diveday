import { checkpointGapLine } from "@/components/checkpoint-gap-words";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { homewardCheckpointGap } from "@/lib/boarding/checkpoint-gaps";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate, formatTime } from "@/lib/time/format";
import { shopDayBounds } from "@/lib/time/zoned";
import { boatStageOf, type MeetingWindow } from "@/lib/trips/trip-phase";
import { STAGE_WORD_KEYS, type TripStageReading } from "@/lib/trips/trip-stages";
import type { StageStripFacts } from "./StageStrip";

type GapManifest = Pick<TripManifest, "trip" | "checkpoint" | "summary" | "crew">;

/**
 * `StageStrip`'s selected word and what it says beside it, read once on the server.
 *
 * **One stage vocabulary**: the strip selects
 * the word Today's card and the departure header print, by the one rule
 * `boatStageOf` keeps. A tap from before the departure's day, one from an
 * earlier day of a multi-day course, or one left standing once both the
 * return day and the hour past the return are over, selects nothing; the
 * diver-facing staleness rule
 * (`liveStageOf`) plays no part, so an overdue boat's strip still speaks.
 */
export function stageStripProps(
  t: StaffTranslator,
  input: (
    | { trip: { startsAt: Date; endsAt: Date } }
    | {
        /**
         * The departure's manifests, dock first: the trip is the dock's, and
         * the last after-dive checkpoint is asked whether it has everyone
         * (`homewardCheckpointGap`, batch 6 item 4).
         */
        manifests: readonly GapManifest[];
        /** For the dive-count link a `not_counted` gap offers. */
        shopSlug: string;
      }
  ) & {
    stage: TripStageReading | null;
    now: Date;
    timeZone: string;
    locale: string;
    /** The run's real meeting windows, when it is a multi-day one (`meetingWindowsByTrip`). */
    meetingWindows?: readonly MeetingWindow[];
  },
): StageStripFacts & { current: TripStageReading["stage"] | null } {
  const trip = "trip" in input ? input.trip : input.manifests[0]?.trip;
  if (!trip) throw new Error("stageStripProps: a departure has at least its dock manifest");
  const homewardGap = "manifests" in input ? homewardCheckpointGap(input.manifests) : null;
  // The dive count lives on the departure's Details tab (`TripDiveFields`): a dive called off is a
  // plan edit, and the floor (`editTrip`) allows it because nobody was counted there.
  const planHref =
    "manifests" in input && input.manifests[0]
      ? `${shopPath(input.shopSlug, "trips", input.manifests[0].trip.id)}?view=edit#dives`
      : undefined;
  const shown = boatStageOf({
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    now: input.now,
    timeZone: input.timeZone,
    stage: input.stage,
    cancelled: false,
    meetingWindows: input.meetingWindows,
  });
  // A tap said before the departure's own day is kept but never shown (`boatStageOf`), so until
  // that day the strip says so and when boat words begin, instead of looking as if nothing
  // happened. The write is never refused: the crew's word is final.
  const departureDay = shopDayBounds(trip.startsAt, input.timeZone);
  const early =
    !shown &&
    input.stage &&
    input.now.getTime() < departureDay.from.getTime() &&
    input.stage.recordedAt.getTime() < departureDay.from.getTime()
      ? input.stage
      : null;
  return {
    current: shown?.stage ?? null,
    recordedLine: shown
      ? t("manifest.stage.recordedLine", {
          name: shown.recordedByName ?? "",
          time: formatTime(shown.recordedAt, input.locale, input.timeZone),
        })
      : undefined,
    earlyLine: early
      ? t("manifest.stage.earlyLine", {
          stage: t(STAGE_WORD_KEYS[early.stage]),
          time: formatTime(early.recordedAt, input.locale, input.timeZone),
          date: formatShortDate(departureDay.from, input.locale, input.timeZone),
        })
      : undefined,
    // What the Home tap recorded, said beside who said it.
    homeNotCounted: shown?.stage === "home" && shown.notCounted ? shown.notCounted : undefined,
    // A same-page address: the roll call is this manifest at that checkpoint.
    rollCallOpen: homewardGap
      ? {
          line: checkpointGapLine(t, homewardGap),
          href: `?checkpoint=${homewardGap.checkpoint}`,
          planHref: homewardGap.kind === "not_counted" ? planHref : undefined,
        }
      : undefined,
  };
}
