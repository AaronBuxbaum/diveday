"use client";

import { type ComponentProps, useState } from "react";
import { BOAT_SEGMENT_TRACK_CLASS, boatSegmentClass } from "@/components/boat-segments";
import { checkpointGapLine } from "@/components/checkpoint-gap-words";
import { buttonClass } from "@/components/ui/button";
import { TONE_PANEL_CLASS } from "@/components/ui/card";
import type { OfflineTripControls, OfflineTripView } from "@/features/boarding/manifest-deck";
import { rollCallCheckpointShortText, rollCallCheckpointText } from "@/i18n/manifest-labels";
import type { CheckpointGap } from "@/lib/boarding/checkpoint-gaps";
import {
  type RollCallCheckpoint,
  rollCallCheckpointOrdinal,
  rollCallCheckpoints,
} from "@/lib/boarding/manifests";

/**
 * The checkpoint switch with the live page's ask-before-going-on step (`CheckpointGapGuard`): a warning,
 * never a refusal, read off this device's own taps.
 */
export function OfflineCheckpointNav(props: ComponentProps<typeof CheckpointQuestion>) {
  return <CheckpointQuestion key={props.view.checkpoint} {...props} />;
}

function focusOnDraw(line: HTMLParagraphElement | null) {
  line?.focus({ preventScroll: true });
}

function backLabel(t: OfflineTripControls["t"], gapCheckpoint: RollCallCheckpoint) {
  return t("manifest.checkpointGap.back", { dive: rollCallCheckpointOrdinal(gapCheckpoint) });
}

function GapQuestion({
  asked: [opening, gap],
  view: { checkpoint },
  controls: { t, setCheckpoint },
  onStay,
}: {
  asked: [RollCallCheckpoint, CheckpointGap];
  view: OfflineTripView;
  controls: OfflineTripControls;
  onStay: () => void;
}) {
  return (
    <div className={`mt-3 ${TONE_PANEL_CLASS} border-danger/60 bg-surface`}>
      <p
        key={opening}
        ref={focusOnDraw}
        tabIndex={-1}
        role="alert"
        className="text-base font-bold text-danger"
      >
        {checkpointGapLine(t, gap)}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => (gap.checkpoint === checkpoint ? onStay() : setCheckpoint(gap.checkpoint))}
          className={buttonClass({ variant: "primary", size: "boat" })}
        >
          {backLabel(t, gap.checkpoint)}
        </button>
        <button
          type="button"
          onClick={() => setCheckpoint(opening)}
          className={buttonClass({ variant: "secondary", size: "boat" })}
        >
          {t("manifest.checkpointGap.openAnyway")}
        </button>
      </div>
    </div>
  );
}

function CheckpointQuestion({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { t, setCheckpoint } = controls;
  const { manifest, checkpoint, previousGaps } = view;
  const [asking, setAsking] = useState<RollCallCheckpoint | null>(null);

  const asked = [...previousGaps].find(([opening]) => opening === asking);
  const openedGap = previousGaps.get(checkpoint);
  return (
    <>
      {/* The live manifest's control (`boat-segments.ts`). */}
      <nav
        className={`mt-6 ${BOAT_SEGMENT_TRACK_CLASS}`}
        aria-label={t("shared.offlineManifest.single.checkpointNavAria")}
      >
        {rollCallCheckpoints(manifest.trip.plannedDives).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === checkpoint}
            onClick={() => {
              if (value !== checkpoint && previousGaps.has(value)) setAsking(value);
              else setCheckpoint(value);
            }}
            className={boatSegmentClass(value === checkpoint)}
          >
            <span aria-hidden="true" className="sm:hidden">
              {rollCallCheckpointShortText(t, value)}
            </span>
            <span className="max-sm:sr-only">{rollCallCheckpointText(t, value)}</span>
          </button>
        ))}
      </nav>
      {asked ? (
        <GapQuestion asked={asked} view={view} controls={controls} onStay={() => setAsking(null)} />
      ) : null}
      {/* Said on the checkpoint it leads to, so the warning holds after "Open anyway". */}
      {openedGap ? (
        <p className="mt-3 text-base font-bold text-danger">
          {checkpointGapLine(t, openedGap)}{" "}
          <button
            type="button"
            onClick={() => setCheckpoint(openedGap.checkpoint)}
            className="underline underline-offset-2"
          >
            {backLabel(t, openedGap.checkpoint)}
          </button>
        </p>
      ) : null}
    </>
  );
}
