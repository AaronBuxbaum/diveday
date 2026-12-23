"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";

export function useOfflineManifestSaved(
  tripId: string,
  onReload: (envelope: OfflineManifestEnvelope | null, externalSync: boolean) => void,
  standsAlone = false,
) {
  const [savedState, setSavedState] = useState<OfflineManifestEnvelope | null>(null);
  // mutation-ok: only a change of revision is read, never its value
  const savedRevision = useRef(0);
  const reloadRef = useRef<() => void>(() => {});
  const currentTrip = useRef(tripId);
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  currentTrip.current = tripId;
  const setSaved = useCallback(
    (envelope: OfflineManifestEnvelope | null, expectedRevision?: number) => {
      if (currentTrip.current !== tripId) return false;
      if (envelope && envelope.snapshot.manifests[0]?.trip.id !== tripId) return false;
      if (expectedRevision !== undefined && expectedRevision !== savedRevision.current) {
        reloadRef.current();
        return false;
      }
      // mutation-ok: only a change of revision is read, never its value
      savedRevision.current += 1;
      setSavedState(envelope);
      return true;
    },
    [tripId],
  );
  const saved = savedState?.snapshot.manifests[0]?.trip.id === tripId ? savedState : null;

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!tripId) return;
    let active = true;
    // mutation-ok: only a change of request number is read, never its value
    let request = 0;
    let externalSync = false;
    const reload = () => {
      const currentRequest = ++request;
      const revision = savedRevision.current;
      void loadOfflineManifest(tripId)
        .then((envelope) => {
          if (!active || currentRequest !== request) return;
          if (revision !== savedRevision.current) {
            reload();
            return;
          }
          if (setSaved(envelope)) {
            const observedSync = externalSync;
            externalSync = false;
            onReloadRef.current(envelope, observedSync);
          }
        })
        .catch(() => {});
    };
    reloadRef.current = reload;
    if (standsAlone) reload();
    const invalidateAndReload = () => {
      // mutation-ok: only a change of revision is read, never its value
      savedRevision.current += 1;
      reload();
    };
    const unsubscribe = subscribeOfflineManifestChanges((changedTripId, source) => {
      if (
        changedTripId === tripId &&
        (standsAlone || source.origin === "other-context-broadcast")
      ) {
        if (source.reason === "sync") externalSync = true;
        invalidateAndReload();
      }
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") invalidateAndReload();
    };
    window.addEventListener("focus", invalidateAndReload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      reloadRef.current = () => {};
      unsubscribe();
      window.removeEventListener("focus", invalidateAndReload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [tripId, setSaved, standsAlone]);

  return { saved, setSaved, savedRevision };
}
