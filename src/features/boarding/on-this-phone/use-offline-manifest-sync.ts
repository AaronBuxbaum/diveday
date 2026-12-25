"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  hasManifestRereadOwner,
  requestManifestReread,
  resetManifestRereadBudget,
} from "@/components/manifest-stale-generation";
import { useKeptOnDevice } from "@/components/use-kept-on-device";
import { useRefreshWhileOnline } from "@/components/use-refresh-while-online";
import { useServerEvent } from "@/components/use-server-event";
import { useWorkerMessage } from "@/components/use-worker-message";
import { useOfflineManifestSaved } from "@/features/boarding/manifest-deck";
import { loadOfflineManifest } from "@/features/boarding/offline";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { useSaveTurns } from "./save-turn";
import { useSendTurns } from "./send-turn";
import { offlineCopyMessage, queueCounts, type SyncCard } from "./sync-card";

// Fallback for the SSE subscription below (ADR 20260726-manifest-push-refresh).
const AUTO_REFRESH_MS = 5 * 60 * 1000;

function noteReload(
  card: Pick<SyncCard, "t" | "counters" | "setMessage">,
  envelope: OfflineManifestEnvelope | null,
  externalSync: boolean,
  refresh: () => void,
) {
  const { t, counters, setMessage } = card;
  const { pending: before } = counters.current;
  counters.current = queueCounts(envelope);
  const { pending } = counters.current;
  if (!navigator.onLine) setMessage(offlineCopyMessage(t, envelope));
  if (pending > 0) {
    const caughtUp = t("trips.offlineManifestManager.reconcileCaughtUp");
    setMessage((current) => (current === caughtUp ? "" : current));
  }
  if (envelope && navigator.onLine && (externalSync || (before > 0 && pending === 0))) refresh();
}

function useSyncCard(payload: OfflineManifestPayload, t: StaffTranslator) {
  const router = useRouter();
  const tripId = payload.manifests[0].trip.id;
  const [message, setMessage] = useState(() => t("trips.offlineManifestManager.checkingDevice"));
  const [busy, setBusy] = useState(false);
  // Read via ref so `save`'s identity, and the interval depending on it, survives a server re-render.
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const counters = useRef(queueCounts(null));
  const { saved, setSaved, savedRevision } = useOfflineManifestSaved(
    tripId,
    (envelope, externalSync) =>
      noteReload({ t, counters, setMessage }, envelope, externalSync, () => {
        resetManifestRereadBudget(tripId);
        if (hasManifestRereadOwner(tripId)) requestManifestReread(tripId);
        else router.refresh();
      }),
  );
  const card: SyncCard = useMemo(
    () => ({
      tripId,
      t,
      router,
      payload: payloadRef,
      savedRevision,
      setSaved,
      counters,
      setMessage,
      setBusy,
    }),
    [tripId, t, router, savedRevision, setSaved],
  );
  return { card, saved, message, busy };
}

/** The save, the pending-event reconcile, and the four refresh triggers. The component keeps the render. */
export function useOfflineManifestSync(payload: OfflineManifestPayload, t: StaffTranslator) {
  const { card, saved, message, busy } = useSyncCard(payload, t);
  const { tripId, router } = card;
  const [settled, setSettled] = useState(false);
  // Set before a manual refresh whose resulting save should confirm loudly.
  const manualRefreshPending = useRef(false);
  const send = useSendTurns(card);
  const save = useSaveTurns(card);

  // Saves as soon as there's a new payload to save: on first mount, and again whenever router.refresh()
  // (below) actually lands a fresh server render, which is the only time this component has newer data
  // than what it already wrote.
  const keep = useCallback(
    async (_page: OfflineManifestPayload, replaced: () => boolean) => {
      const { setSaved, counters, setMessage } = card;
      const initialRevision = card.savedRevision.current;
      const envelope = await loadOfflineManifest(tripId).catch(() => null);
      if (replaced()) return;
      const accepted = setSaved(envelope, initialRevision);
      // The pills take over once there is an envelope.
      if (accepted && envelope) setMessage("");
      // Kept current even offline, so the first reconcile does not compare against a stale 0.
      if (accepted) counters.current = queueCounts(envelope);
      if (navigator.onLine) {
        const manual = manualRefreshPending.current;
        manualRefreshPending.current = false;
        await save({ silent: !manual });
        if (replaced()) return;
        setSettled(true);
        await send();
      } else {
        if (accepted) setMessage(offlineCopyMessage(card.t, envelope));
        setSettled(true);
      }
    },
    [card, tripId, save, send],
  );
  useKeptOnDevice(payload, keep);

  // Refresh the server data rather than re-save the captured payload, which would re-stamp stale data as
  // fresh; the save runs when the refreshed payload lands.
  const refresh = useCallback(
    (opts: { manual: boolean }) => {
      const { setMessage, setBusy } = card;
      if (!navigator.onLine) {
        // `router.refresh()` cannot deliver offline, which would leave a manual click busy forever.
        if (opts.manual) setMessage(card.t("trips.offlineManifestManager.refreshNoSignal"));
        return;
      }
      resetManifestRereadBudget(tripId);
      if (opts.manual) {
        manualRefreshPending.current = true;
        setBusy(true);
        setMessage(card.t("trips.offlineManifestManager.savingMessage"));
      }
      router.refresh();
      void send();
    },
    [card, router, send, tripId],
  );
  // Offline, `refresh` does nothing unless it was asked for by hand.
  const refreshQuietly = useCallback(() => refresh({ manual: false }), [refresh]);
  const onReconnect = useCallback(() => {
    resetManifestRereadBudget(tripId);
    if (hasManifestRereadOwner(tripId)) void send();
    else refreshQuietly();
  }, [tripId, send, refreshQuietly]);
  useRefreshWhileOnline({ everyMs: AUTO_REFRESH_MS, refresh: refreshQuietly, onReconnect });

  // Primary trigger (ADR 20260726-manifest-push-refresh).
  useServerEvent(`/api/trips/${tripId}/manifest-events`, "manifest-changed", refreshQuietly);

  // Third trigger (ADR 20260804-manifest-web-push): the worker forwards a Web Push here and never writes the snapshot itself.
  useWorkerMessage(
    "MANIFEST_CHANGED",
    useCallback(
      (sent) => {
        if (!sent.tripId || sent.tripId === tripId) refreshQuietly();
      },
      [tripId, refreshQuietly],
    ),
  );
  return { tripId, saved, message, busy, settled, refresh };
}
