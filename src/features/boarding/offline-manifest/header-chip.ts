import type { OfflineManifestFreshness } from "@/lib/boarding/offline-manifests";

/**
 * The saved copy's one chip. A copy the worker opened because DiveDay was silent never says "Fresh";
 * with no signal the chip says it is a device copy (H-20260724-product-now-uses-explicit); aging or stale
 * online shows freshness alone. The banner beneath always says when it was saved.
 */
export type OfflineHeaderChip =
  | { kind: "connectivity" }
  | { kind: "freshness"; freshness: OfflineManifestFreshness; online: boolean };

export function offlineHeaderChip(input: {
  online: boolean;
  servedWithoutAnswer?: boolean;
  freshness: OfflineManifestFreshness;
}): OfflineHeaderChip {
  if (input.servedWithoutAnswer || !input.online) return { kind: "connectivity" };
  return {
    kind: "freshness",
    freshness: input.freshness,
    online: input.freshness === "current",
  };
}
