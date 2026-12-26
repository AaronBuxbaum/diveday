"use client";

import Link from "next/link";
import { useState } from "react";
import { BOAT_SEGMENT_TRACK_CLASS, boatSegmentClass } from "@/components/boat-segments";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { groupLabelClass } from "@/components/ui/group-label";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isHomewardStage } from "@/lib/boarding/checkpoint-gaps";
import { STAGE_WORD_KEYS, TRIP_STAGES, type TripStage } from "@/lib/trips/trip-stages";
import type { TripStageResult } from "../actions";
import { useCountedAction } from "./use-counted-action";

/**
 * **Where the boat is, in the crew's own word** — ADR
 * 20260904-reef-all-the-way-down, decision 2, Budget rule 4.
 *
 * Five buttons at the top of the manifest. Each tap appends; nothing here
 * edits or clears, so a crew that taps the wrong word taps the right one and
 * the newest wins.
 *
 * The manifest is a safety surface, so this carries no drawing, no coral and
 * no motion — the boat that drifts on the shop home and the storefront is
 * deliberately absent here, and `safetySurfaceHand` refuses a drawing
 * import under any path containing "manifest" so the ban is structural rather
 * than remembered.
 */
export type StageStripAction = (
  prev: TripStageResult,
  formData: FormData,
) => Promise<TripStageResult>;

/** What the strip says beside the five words: names, times and counts from the server's read. */
export type StageStripFacts = {
  /** "Keiko Tanaka · 7:04 AM", or undefined if nobody has said anything. */
  recordedLine?: string;
  /** A tap saved before the departure's day: said so, with the day it starts to show. */
  earlyLine?: string;
  /**
   * The last after-dive roll call still has somebody unmarked (batch 6, item
   * 4; `homewardCheckpointGap`): the line and the one tap to it. Said only
   * once the boat's word is "Heading in" or "Home" — before that, the count
   * is simply not due yet. Until then Home asks first, naming the count.
   *
   * `planHref`: the last dive has no result for anybody and the one before is
   * closed (`not_counted`), so the line asks whether the dive was called off
   * and this is the way to the dive count, beside the roll call.
   */
  rollCallOpen?: { line: string; href: string; planHref?: string };
  /** How many people were not counted when the shown Home was said. */
  homeNotCounted?: number;
};

/** The word each stage takes on a phone, where five full words do not fit one row (B06). */
const STAGE_SHORT_WORD_KEYS = {
  boarding: "manifest.stage.shortBoarding",
  underway: "manifest.stage.shortUnderway",
  surface: "manifest.stage.shortSurface",
  heading_in: "manifest.stage.shortHeadingIn",
  home: "manifest.stage.shortHome",
} as const satisfies Record<TripStage, string>;

export function StageStrip({
  action,
  current,
  recordedLine,
  earlyLine,
  rollCallOpen: openCount,
  homeNotCounted,
}: StageStripFacts & {
  action: StageStripAction;
  current: TripStage | null;
}) {
  const t = useStaffTranslations();
  const { result, formAction, isPending, attempts } = useCountedAction(action, null);
  const [confirmingHome, setConfirmingHome] = useState(false);
  const homeAsksFirst = current !== "home" && openCount !== undefined;
  // The server reports it with the tap and the page says it from its own read;
  // either is enough, so the warning does not wait on the re-render.
  const homeward =
    (current !== null && isHomewardStage(current)) || (result?.ok && result.rollCallOpen);
  const rollCallOpen = homeward ? openCount : undefined;
  return (
    // Paper says the stage in a word, on the Boat tab's sheet (`PrintedStage`).
    <section aria-label={t("manifest.stage.legend")} className="mt-4">
      <h2 className={groupLabelClass()}>{t("manifest.stage.legend")}</h2>
      {/* **One row of five, the checkpoint switch's own control** (`boat-segments.ts`). The words used to wrap
          3 + 2 as outline buttons above a differently drawn Dock / Dive 1 /
          Dive 2 track: two selectors one above the other in two idioms. A
          phone takes the short word, and a row still too wide scrolls inside
          its track; every target keeps its place whichever word is pressed.

          Not one "Next" button: on a two-tank day the word after "Surface" is
          "Underway" again as often as it is "Heading in", so a single next
          word would be wrong half the time on exactly the boats that use it
          most. */}
      {/* The order's arrows sit in the seams from `sm`, centred on the row.
          They used to float as chips above it, out of line with every word
          and under the pressed one's edge; a phone's five short words read
          left to right without them. */}
      <div className={`mt-2 sm:gap-4 ${BOAT_SEGMENT_TRACK_CLASS}`}>
        {TRIP_STAGES.map((stage, index) => (
          <form action={formAction} key={stage} className="relative flex">
            <input type="hidden" name="stage" value={stage} />
            <TapButton
              type={stage === "home" && homeAsksFirst ? "button" : "submit"}
              onClick={
                stage === "home" && homeAsksFirst ? () => setConfirmingHome(true) : undefined
              }
              disabled={isPending}
              aria-busy={isPending}
              aria-pressed={current === stage}
              aria-expanded={stage === "home" && homeAsksFirst ? confirmingHome : undefined}
              className={`w-full tracking-tight ${boatSegmentClass(current === stage)}`}
            >
              <span aria-hidden="true" className="sm:hidden">
                {t(STAGE_SHORT_WORD_KEYS[stage])}
              </span>
              <span className="max-sm:sr-only">{t(STAGE_WORD_KEYS[stage])}</span>
            </TapButton>
            {index < TRIP_STAGES.length - 1 ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 -end-4 w-4 -translate-y-1/2 text-center text-base font-bold text-muted max-sm:hidden"
              >
                {stage === "underway" ? "↔" : "→"}
              </span>
            ) : null}
          </form>
        ))}
      </div>
      {homeAsksFirst && confirmingHome ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="alert" className="text-base font-bold text-danger">
            {`${openCount.line} ${t("manifest.stage.homeConfirmQuestion")}`}
          </p>
          <form action={formAction} onSubmit={() => setConfirmingHome(false)} className="flex">
            <input type="hidden" name="stage" value="home" />
            <button
              type="submit"
              disabled={isPending}
              className={buttonClass({ variant: "danger", size: "boat" })}
            >
              {t("manifest.stage.homeConfirm")}
            </button>
          </form>
          <TapButton
            onClick={() => setConfirmingHome(false)}
            className={buttonClass({ variant: "secondary", size: "boat" })}
          >
            {t("manifest.stage.homeConfirmBack")}
          </TapButton>
        </div>
      ) : null}
      {homeNotCounted && current === "home" ? (
        <p className="mt-2 text-sm font-semibold text-danger">
          {t("manifest.stage.homeNotCounted", { count: homeNotCounted })}
        </p>
      ) : null}
      {recordedLine ? <p className="mt-2 text-sm text-muted tabular-nums">{recordedLine}</p> : null}
      {earlyLine ? (
        <p role="status" className="mt-2 text-sm text-muted">
          {earlyLine}
        </p>
      ) : null}
      {rollCallOpen ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="text-base font-bold text-danger">
            {rollCallOpen.line}
          </p>
          <Link
            href={rollCallOpen.href}
            scroll={false}
            className={buttonClass({ variant: "primary", size: "boat" })}
          >
            {t("manifest.stage.openRollCall")}
          </Link>
          {rollCallOpen.planHref ? (
            <Link
              href={rollCallOpen.planHref}
              className={buttonClass({ variant: "secondary", size: "boat" })}
            >
              {t("manifest.checkpointGap.setPlan")}
            </Link>
          ) : null}
        </div>
      ) : null}
      {result && !result.ok ? (
        <ErrorToast
          key={attempts}
          message={t("manifest.stage.errorRefusal")}
          durationMs={SAFETY_TOAST_MS}
          still
        />
      ) : null}
    </section>
  );
}
