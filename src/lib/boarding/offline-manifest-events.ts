import type { OfflineManifestSnapshot, OfflineRollCallEvent } from "./offline-manifests";

/** A snapshot token's claimed epoch and revision, unverified: a device-side comparison only. */
export function offlineSnapshotTokenClaims(
  token: string | undefined,
): { epoch: number; revision: number } | null {
  if (!token) return null;
  const match = /^(\d{1,16})\.(\d{1,16})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (!match) return null;
  const epoch = Number(match[1]);
  const revision = Number(match[2]);
  if (
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    String(epoch) !== match[1] ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    String(revision) !== match[2]
  ) {
    return null;
  }
  return { epoch, revision };
}

/**
 * Whether the saved copy already holds DiveDay's answer to this tap. No clock decides: the copy must
 * be two or more snapshot revisions past the sync answer, since a refresh and a sync can cross.
 */
export function offlineEventInCopy(
  snapshot: Pick<OfflineManifestSnapshot, "erasureEpochToken" | "readAt">,
  event: { syncStatus: "pending" | "applied" | "rejected"; syncedAtRevision?: number },
): boolean {
  if (event.syncStatus !== "applied" || event.syncedAtRevision === undefined) return false;
  const issuedAs = snapshot.readAt && snapshot.readAt.snapshotRevision + 1;
  const revision = issuedAs || offlineSnapshotTokenClaims(snapshot.erasureEpochToken)?.revision;
  return revision !== undefined && revision >= event.syncedAtRevision + 2;
}

/** A review item and every observation depending on it must stay unresolved. */
export function heldOfflineRollCallIds(events: readonly OfflineRollCallEvent[]): Set<string> {
  const held = new Set(
    events
      .filter((event) => event.reviewRequired)
      .map((event) => event.clientEventId.toLowerCase()),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const event of events) {
      const id = event.clientEventId.toLowerCase();
      if (held.has(id)) continue;
      const dependencies = [
        ...(event.observedEvidenceIds ?? [])
          .filter((item) => item.toLowerCase().startsWith("client:"))
          .map((item) => item.slice(7).toLowerCase()),
        ...(event.retractsClientEventId ? [event.retractsClientEventId.toLowerCase()] : []),
      ];
      if (dependencies.some((dependency) => held.has(dependency))) {
        held.add(id);
        changed = true;
      }
    }
  }
  return held;
}
