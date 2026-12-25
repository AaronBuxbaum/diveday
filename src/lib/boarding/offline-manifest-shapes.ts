import { fieldOf } from "@/lib/platform/unknown-value";
import type { OfflineManifestSnapshotResponse } from "./offline-manifest-identity";
import type { OfflineManifestPayload } from "./offline-manifests";

export function isOfflineManifestPayload(value: unknown): value is OfflineManifestPayload {
  return (
    typeof fieldOf(fieldOf(value, "shop"), "slug") === "string" &&
    isManifestList(fieldOf(value, "manifests"))
  );
}

function isManifestList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((manifest) => typeof fieldOf(fieldOf(manifest, "trip"), "id") === "string")
  );
}

export function offlineManifestSnapshotIssued(
  body: unknown,
): OfflineManifestSnapshotResponse | null {
  const snapshotId = fieldOf(body, "snapshotId" satisfies keyof OfflineManifestSnapshotResponse);
  const erasureEpochToken = fieldOf(
    body,
    "erasureEpochToken" satisfies keyof OfflineManifestSnapshotResponse,
  );
  return typeof snapshotId === "string" && typeof erasureEpochToken === "string"
    ? { snapshotId, erasureEpochToken }
    : null;
}
