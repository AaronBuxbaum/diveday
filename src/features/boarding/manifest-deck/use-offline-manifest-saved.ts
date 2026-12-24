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
  const savedRevision = useRef(Symbol());
  const reloadRef = useRef<() => void>(() => {});
  const currentTrip = useRef(tripId);
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  currentTrip.current = tripId;
  const setSaved = useCallback(
    (envelope: OfflineManifestEnvelope | null, expectedRevision?: symbol) => {
      if (currentTrip.current !== tripId) return false;
      if (envelope && envelope.snapshot.manifests[0].trip.id !== tripId) return false;
      if (expectedRevision !== undefined && expectedRevision !== savedRevision.current) {
        reloadRef.current();
        return false;
      }
      savedRevision.current = Symbol();
      setSavedState(envelope);
      return true;
    },
    [tripId],
  );
  const saved = savedState?.snapshot.manifests[0].trip.id === tripId ? savedState : null;

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!tripId) return;
    let active = true;
    let request = Symbol();
    let externalSync = false;
    const reload = () => {
      const currentRequest = Symbol();
      request = currentRequest;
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
      savedRevision.current = Symbol();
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
