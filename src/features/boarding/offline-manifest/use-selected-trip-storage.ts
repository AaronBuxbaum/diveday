import type { Dispatch, SetStateAction } from "react";
import { useCallback, useRef } from "react";
import { useAnnouncements } from "@/components/use-announcements";
import { useLatestRead } from "@/components/use-latest-read";
import { usePickedUpAgain } from "@/components/use-picked-up-again";
import {
  loadOfflineManifest,
  type OfflineManifestChangeSource,
  subscribeOfflineManifestChanges,
} from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import {
  type OfflineManifestEnvelope,
  pendingOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import type { StoreReadingEvent } from "./store-reading";

function pendingEventIds(envelope: OfflineManifestEnvelope | null): Set<string> {
  if (!envelope) return new Set();
  return new Set([
    ...envelope.events
      .filter((event) => event.syncStatus === "pending")
      .map((event) => `roll-call:${event.clientEventId}`),
    ...envelope.checklistEvents
      .filter((event) => event.syncStatus === "pending")
      .map((event) => `checklist:${event.clientEventId}`),
    ...envelope.arrivalEvents
      .filter((event) => event.syncStatus === "pending")
      .map((event) => `arrival:${event.clientEventId}`),
  ]);
}

export type SelectedTripStorageState = {
  changeRevision: number;
  readRequest: number;
  reload: () => void;
};

export function createSelectedTripStorageState(): SelectedTripStorageState {
  return { changeRevision: 0, readRequest: 0, reload: () => {} };
}

export function useSelectedTripPurgeState(
  setMessage: Dispatch<SetStateAction<string>>,
  dispatchReading: Dispatch<StoreReadingEvent>,
) {
  const tripPurgedRef = useRef(false);
  const onTripPurged = useCallback(() => {
    tripPurgedRef.current = true;
    dispatchReading("opened");
    setMessage("");
  }, [setMessage, dispatchReading]);
  return { tripPurgedRef, onTripPurged };
}

type SelectedTripReading = {
  tripId: string;
  verifiedTenantRevision: number;
  tripPurgedRef: { current: boolean };
  storageStateRef: { current: SelectedTripStorageState };
  onEnvelope: (saved: OfflineManifestEnvelope | null) => void;
  onReadStarted: () => void;
  onOnline: () => void;
  setMessage: Dispatch<SetStateAction<string>>;
  t: OfflineManifestTranslator;
  dispatchReading: Dispatch<StoreReadingEvent>;
  refreshDiscarded: () => void;
};

type PendingTransition = { added: number; removed: number };

function useObservedPendingEvents(tripId: string) {
  const observedPendingEventsRef = useRef<{ tripId: string | null; ids: Set<string> }>({
    tripId: null,
    ids: new Set(),
  });
  return useCallback(
    (saved: OfflineManifestEnvelope | null): PendingTransition => {
      const nextIds = pendingEventIds(saved);
      const observed = observedPendingEventsRef.current;
      const previousIds = observed.tripId === tripId ? observed.ids : new Set<string>();
      const added = [...nextIds].filter((id) => !previousIds.has(id)).length;
      const removed = [...previousIds].filter((id) => !nextIds.has(id)).length;
      observedPendingEventsRef.current = { tripId, ids: nextIds };
      return { added, removed };
    },
    [tripId],
  );
}

function shouldRetryPending(
  saved: OfflineManifestEnvelope | null,
  source: OfflineManifestChangeSource | undefined,
  { added, removed }: PendingTransition,
): boolean {
  if (source?.origin !== "other-context-broadcast") return false;
  if (saved === null || pendingOfflineEventCount(saved) === 0) return false;
  return (
    source.reason === "snapshot" ||
    source.reason === "record" ||
    (source.reason === "sync" && (added > 0 || removed > 0)) ||
    (source.reason === "unknown" && added > 0)
  );
}

function useTripReload({
  tripId,
  tripPurgedRef,
  storageStateRef,
  onEnvelope,
  onReadStarted,
  observePendingEvents,
  onOnline,
  setMessage,
  t,
  dispatchReading,
}: SelectedTripReading & {
  observePendingEvents: (saved: OfflineManifestEnvelope | null) => PendingTransition;
}) {
  return useCallback(
    (source?: OfflineManifestChangeSource) => {
      const state = storageStateRef.current;
      const request = ++state.readRequest;
      const changeRevision = state.changeRevision;
      const overtaken = () => {
        const current = storageStateRef.current;
        return request !== current.readRequest || changeRevision !== current.changeRevision;
      };
      onReadStarted();
      void loadOfflineManifest(tripId)
        .then((saved) => {
          if (overtaken()) return;
          // The purge has painted the removed-copy state: settle the opening without repainting the envelope.
          if (tripPurgedRef.current) return dispatchReading("opened");
          const pendingTransition = observePendingEvents(saved);
          onEnvelope(saved);
          dispatchReading("opened");
          if (shouldRetryPending(saved, source, pendingTransition) && navigator.onLine) {
            queueMicrotask(onOnline);
          }
        })
        .catch(() => {
          if (overtaken()) return;
          if (tripPurgedRef.current) return dispatchReading("opened");
          // Possibly the first read to settle: show the unreadable-copy state, not an endless "Opening".
          dispatchReading("failed");
          setMessage(t("shared.offlineManifest.reconcile.singleLoadError"));
        });
    },
    [
      tripId,
      tripPurgedRef,
      storageStateRef,
      onEnvelope,
      onReadStarted,
      observePendingEvents,
      onOnline,
      setMessage,
      t,
      dispatchReading,
    ],
  );
}

function useTripFirstRead({
  tripId,
  verifiedTenantRevision,
  tripPurgedRef,
  storageStateRef,
  onEnvelope,
  onReadStarted,
  observePendingEvents,
  onOnline,
  refreshDiscarded,
  setMessage,
  t,
  dispatchReading,
  reload,
}: SelectedTripReading & {
  observePendingEvents: (saved: OfflineManifestEnvelope | null) => PendingTransition;
  reload: () => void;
}) {
  const read = useCallback(
    (left: AbortSignal) => {
      const state = storageStateRef.current;
      left.addEventListener("abort", () => {
        state.readRequest += 1;
        if (state.reload === reload) state.reload = () => {};
      });
      state.reload = reload;
      if (verifiedTenantRevision > 0) dispatchReading("retrying");
      tripPurgedRef.current = false;
      onReadStarted();
      const request = ++state.readRequest;
      const changeRevision = state.changeRevision;
      void loadOfflineManifest(tripId)
        .then((saved) => {
          if (left.aborted) return;
          if (request !== state.readRequest) {
            // The gone latch keeps it off screen; only its shop slug classifies the removal.
            if (tripPurgedRef.current) onEnvelope(saved);
            return;
          }
          if (changeRevision !== state.changeRevision) {
            state.reload();
            return;
          }
          observePendingEvents(saved);
          onEnvelope(saved);
          dispatchReading("retrying");
          if (saved && navigator.onLine && !tripPurgedRef.current) queueMicrotask(onOnline);
        })
        .catch(() => {
          if (request !== state.readRequest) return;
          if (tripPurgedRef.current) return dispatchReading("retrying");
          dispatchReading("failed");
          setMessage(t("shared.offlineManifest.reconcile.singleLoadError"));
        })
        .finally(() => {
          if (request !== state.readRequest) return;
          dispatchReading("settled");
          refreshDiscarded();
        });
    },
    [
      tripId,
      verifiedTenantRevision,
      tripPurgedRef,
      storageStateRef,
      onEnvelope,
      onReadStarted,
      observePendingEvents,
      onOnline,
      refreshDiscarded,
      setMessage,
      t,
      dispatchReading,
      reload,
    ],
  );
  useLatestRead(tripId ? read : null);
}

export function useSelectedTripStorage(reading: SelectedTripReading) {
  const { tripId, storageStateRef, onOnline } = reading;
  const observePendingEvents = useObservedPendingEvents(tripId);
  const reload = useTripReload({ ...reading, observePendingEvents });
  useAnnouncements(
    tripId ? subscribeOfflineManifestChanges : null,
    (changedTripId: string, source: OfflineManifestChangeSource) => {
      if (changedTripId !== tripId) return;
      storageStateRef.current.changeRevision += 1;
      reload(source);
    },
  );
  usePickedUpAgain(tripId !== "", {
    onReturn: () => {
      reload();
      if (navigator.onLine) queueMicrotask(onOnline);
    },
    onSignal: () => queueMicrotask(onOnline),
  });
  useTripFirstRead({ ...reading, observePendingEvents, reload });
}
