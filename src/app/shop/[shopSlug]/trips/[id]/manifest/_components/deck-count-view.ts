import { compareDeckCount, type DeckCountComparison } from "@/features/boarding/deck-counts";
import { physicalPeople } from "@/lib/boarding/manifest-person-counts";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { type RollCallCheckpoint, rollCallRowState } from "@/lib/boarding/manifests";

/**
 * **The count on deck beside the screen's**: the newest count
 * entered at this checkpoint against everyone the roll call marked aboard
 * there, divers and crew, each physical person once (`physicalPeople`). Null
 * comparison when nobody entered a count, which says nothing.
 */
export function deckCountView(
  manifest: Pick<TripManifest, "divers" | "crew">,
  checkpoint: RollCallCheckpoint,
  deckCounts: ReadonlyMap<RollCallCheckpoint, number>,
): { counted: number | null; aboard: number; comparison: DeckCountComparison | null } {
  const aboard = physicalPeople(
    manifest.divers.filter((diver) => rollCallRowState(checkpoint, diver.rollCall).boarded),
    manifest.crew.filter((member) => rollCallRowState(checkpoint, member.rollCall).boarded),
  );
  const counted = deckCounts.get(checkpoint) ?? null;
  return {
    counted,
    aboard,
    comparison:
      manifest.divers.some((diver) => diver.recountRequired || diver.historicalReviewRequired) ||
      manifest.crew.some((crew) => crew.recountRequired || crew.historicalReviewRequired)
        ? null
        : compareDeckCount(counted, aboard),
  };
}
