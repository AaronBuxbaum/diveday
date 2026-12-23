// Test routes and RSC pages may be separate bundles in the same E2E worker.
declare global {
  var __divedayE2EManifestReads: Map<string, number> | undefined;
}

// mutation-ok: a Map is never falsy, so ?? and || keep the same one
const counts = globalThis.__divedayE2EManifestReads ?? new Map<string, number>();
globalThis.__divedayE2EManifestReads = counts;

export function recordManifestRead(tripId: string): void {
  const count = counts.get(tripId);
  if (count !== undefined) counts.set(tripId, count + 1);
}

export function resetManifestReadCount(tripId: string): void {
  counts.set(tripId, 0);
}

export function getManifestReadCount(tripId: string): number | undefined {
  return counts.get(tripId);
}

export function clearManifestReadCount(tripId: string): void {
  counts.delete(tripId);
}
