"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { type OnManifestReload, savedManifestStore } from "./saved-manifest-store";

const NOTHING_SAVED = () => null;

export function useOfflineManifestSaved(
  tripId: string,
  onReload: OnManifestReload,
  standsAlone = false,
) {
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  const currentTrip = useRef(tripId);
  currentTrip.current = tripId;
  const [kept, keep] = useState(() => savedManifestStore(tripId, standsAlone, onReloadRef));
  const store =
    kept.tripId === tripId && kept.standsAlone === standsAlone
      ? kept
      : savedManifestStore(tripId, standsAlone, onReloadRef);
  if (store !== kept) keep(store);
  const saved = useSyncExternalStore(store.subscribe, store.read, NOTHING_SAVED);
  const setSaved = useCallback(
    (envelope: OfflineManifestEnvelope | null, expectedRevision?: symbol) =>
      currentTrip.current === store.tripId && store.write(envelope, expectedRevision),
    [store],
  );
  return { saved, setSaved, savedRevision: store.revision };
}
