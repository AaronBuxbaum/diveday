import { type CheckpointGap, previousCheckpointGaps } from "@/lib/boarding/checkpoint-gaps";
import { isNotBackAboard, type RollCallCheckpoint } from "@/lib/boarding/manifests";
import {
  latestOfflineCrewRollCall,
  latestOfflineRollCall,
} from "@/lib/boarding/offline-manifest-latest-records";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";

/**
 * The saved copy as `checkpointGap` reads it, this device's taps ahead of the saved copy. Absence is
 * "nobody has said", never "accounted for".
 */
export function offlineCheckpointGapInputs(envelope: OfflineManifestEnvelope) {
  const { snapshot, events } = envelope;
  return snapshot.manifests.map((manifest) => {
    const states = manifest.divers.map((diver) =>
      latestOfflineRollCall(snapshot, events, diver.bookingId, manifest.checkpoint),
    );
    return {
      checkpoint: manifest.checkpoint,
      summary: {
        boarded: states.filter((state) => state?.state === "boarded").length,
        awaiting: states.filter((state) => !state).length,
        notBackAboard: states.filter((state) => isNotBackAboard(manifest.checkpoint, state)).length,
      },
      crew: manifest.crew.map((member) => ({
        id: member.id,
        rollCall: latestOfflineCrewRollCall(snapshot, events, member.id, manifest.checkpoint),
      })),
    };
  });
}

export function offlinePreviousGaps(
  envelope: OfflineManifestEnvelope,
): Map<RollCallCheckpoint, CheckpointGap> {
  return previousCheckpointGaps(offlineCheckpointGapInputs(envelope));
}
