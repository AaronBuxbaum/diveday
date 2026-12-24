"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  hasManifestRereadOwner,
  markManifestReadStale,
  requestManifestReread,
  resetManifestRereadBudget,
  startOwedManifestReread,
} from "@/components/manifest-stale-generation";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  primeOfflineManifestShell,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { fill, pluralForm } from "@/i18n/fill";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import {
  claimOfflineManifestSnapshot,
  fetchOfflineManifestIdentity,
  fetchOfflineManifestShopSlug,
  OFFLINE_MANIFEST_STALE_READ,
} from "@/lib/boarding/offline-manifest-identity";
import {
  type OfflineManifestEnvelope,
  type OfflineManifestPayload,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { useOfflineManifestSaved } from "./use-offline-manifest-saved";

// Fallback for the SSE subscription below (ADR 20260726-manifest-push-refresh).
const AUTO_REFRESH_MS = 5 * 60 * 1000;

const savedReads = new Set<string>();

function savedReadKey(tripId: string, payload: OfflineManifestPayload): string | null {
  return payload.readAt
    ? JSON.stringify([
        tripId,
        payload.readAt.erasureEpoch,
        payload.readAt.snapshotRevision,
        payload.manifests[0]?.trip.startsAt,
        payload.manifests[0]?.trip.endsAt,
        payload.rollCallMeetingDays ?? [],
        payload.readAt.coherentSchedule,
      ])
    : null;
}

/** A changed shop or a newer verification round took the write: nothing to report. */
function failureMessage(error: unknown, otherwise: string, copy: OfflineManifestSyncCopy): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "shop_changed" || code === "round_superseded") return "";
  if (code === "sync_paused") return copy.reconcilePaused;
  if (code === "sign_in_required") return copy.reconcileSignIn;
  return otherwise;
}

/** Tests only (the architecture guard refuses it elsewhere). */
export function __resetForTests() {
  savedReads.clear();
}

function noteDispositionCount(
  envelope: OfflineManifestEnvelope | null | undefined,
  disposition: "discarded_erasure_cutoff" | "discarded_unverified_snapshot",
) {
  return envelope
    ? [...envelope.events, ...envelope.checklistEvents].filter(
        (event) => event.noteDisposition === disposition,
      ).length
    : 0;
}

export interface OfflineManifestSyncCopy {
  // copy-type-ok: there when the rule was set
  checkingDevice: string;
  // copy-type-ok: there when the rule was set
  reconcilePendingOne: string;
  // copy-type-ok: there when the rule was set
  reconcilePendingOther: string;
  // copy-type-ok: there when the rule was set
  reconcileCaughtUp: string;
  // copy-type-ok: there when the rule was set
  reconcileErrorFallback: string;
  /** The staff session ended: roll call waits on a sign-in, not on signal. */
  // copy-type-ok: there when the rule was set
  reconcileSignIn: string;
  // copy-type-ok: there when the rule was set
  reconcilePaused: string;
  // copy-type-ok: there when the rule was set
  savingMessage: string;
  // copy-type-ok: there when the rule was set
  saveErrorFallback: string;
  // copy-type-ok: there when the rule was set
  offlineWithSavedCopy: string;
  // copy-type-ok: there when the rule was set
  offlineNoSavedCopy: string;
  // copy-type-ok: there when the rule was set
  refreshNoSignal: string;
}

function recordReload(
  envelope: OfflineManifestEnvelope | null,
  counters: {
    pending: { current: number };
    rejected: { current: number };
    cutoff: { current: number };
    unverified: { current: number };
  },
  copy: OfflineManifestSyncCopy,
  setMessage: React.Dispatch<React.SetStateAction<string>>,
  refresh: () => void,
  externalSync: boolean,
) {
  const pending = envelope ? sendableOfflineEventCount(envelope) : 0;
  const before = counters.pending.current;
  counters.pending.current = pending;
  counters.rejected.current = envelope ? rejectedOfflineEventCount(envelope) : 0;
  counters.cutoff.current = noteDispositionCount(envelope, "discarded_erasure_cutoff");
  counters.unverified.current = noteDispositionCount(envelope, "discarded_unverified_snapshot");
  if (!navigator.onLine) setMessage(envelope ? copy.offlineWithSavedCopy : copy.offlineNoSavedCopy);
  if (pending > 0) setMessage((current) => (current === copy.reconcileCaughtUp ? "" : current));
  if (envelope && navigator.onLine && (externalSync || (before > 0 && pending === 0))) refresh();
}

function useSavedAndCounters(
  tripId: string,
  copy: OfflineManifestSyncCopy,
  setMessage: React.Dispatch<React.SetStateAction<string>>,
  refresh: () => void,
) {
  const counters = useRef({
    pending: { current: 0 },
    rejected: { current: 0 },
    cutoff: { current: 0 },
    unverified: { current: 0 },
  }).current;
  const state = useOfflineManifestSaved(tripId, (envelope, externalSync) =>
    recordReload(envelope, counters, copy, setMessage, refresh, externalSync),
  );
  return { ...state, counters };
}

/** The save, the pending-event reconcile, and the four refresh triggers. The component keeps the render. */
// length-ok: over the limit when the rule was set
export function useOfflineManifestSync(
  payload: OfflineManifestPayload,
  copy: OfflineManifestSyncCopy,
) {
  const router = useRouter();
  const tripId = payload.manifests[0]?.trip.id ?? "";
  const [message, setMessage] = useState(copy.checkingDevice);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(false);
  // Keeps this tab's saves from racing into IndexedDB; cross-tab races are `withManifestLock`'s.
  const inFlight = useRef<Promise<void> | null>(null);
  // Read via ref so `save`'s identity, and the interval depending on it, survives a server re-render.
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  // Pending and rejected counts as of the last reconcile. Events are never removed from the envelope, so
  // only a change in these counts may narrate or refresh; otherwise refresh and reconcile loop forever.
  const { saved, setSaved, savedRevision, counters } = useSavedAndCounters(
    tripId,
    copy,
    setMessage,
    () => {
      resetManifestRereadBudget(tripId);
      if (hasManifestRereadOwner(tripId)) requestManifestReread(tripId);
      else router.refresh();
    },
  );
  // Set before a manual refresh whose resulting save should confirm loudly.
  const manualRefreshPending = useRef(false);

  const runReconcileOnce = useCallback(async () => {
    if (!tripId) return;
    const savedAtStart = savedRevision.current;
    // Hand the flush to Background Sync so roll call recorded at sea syncs even if this page is gone
    // (ADR 20260804-manifest-web-push). Never awaited: `serviceWorker.ready` never settles without a worker.
    if (!navigator.onLine) {
      void requestBackgroundFlush();
      return;
    }
    const pendingBefore = counters.pending.current;
    const rejectedBefore = counters.rejected.current;
    const cutoffNotesBefore = counters.cutoff.current;
    const unverifiedNotesBefore = counters.unverified.current;
    try {
      const tenantRound = await beginOfflineTenantVerificationRound();
      const expectedShopSlug = payloadRef.current.shop.slug;
      const identity = await fetchOfflineManifestIdentity();
      if (!identity || !("shopSlug" in identity) || identity.shopSlug !== expectedShopSlug) {
        setMessage(
          identity && "signedOut" in identity ? copy.reconcileSignIn : copy.reconcileErrorFallback,
        );
        return;
      }
      const envelope = await syncOfflineManifest(tripId, expectedShopSlug, tenantRound);
      if (envelope) {
        if (!setSaved(envelope, savedAtStart)) {
          if (pendingBefore > 0) router.refresh();
          return;
        }
        const rejected = rejectedOfflineEventCount(envelope);
        const pending = sendableOfflineEventCount(envelope);
        const cutoffNotes = noteDispositionCount(envelope, "discarded_erasure_cutoff");
        const unverifiedNotes = noteDispositionCount(envelope, "discarded_unverified_snapshot");
        const noteWasDiscarded =
          cutoffNotes > cutoffNotesBefore || unverifiedNotes > unverifiedNotesBefore;
        counters.pending.current = pending;
        counters.rejected.current = rejected;
        counters.cutoff.current = cutoffNotes;
        counters.unverified.current = unverifiedNotes;
        // Only on a genuine transition this round.
        if (pendingBefore > 0 || rejected > rejectedBefore || noteWasDiscarded) {
          // Rejections get the pinned danger notice instead.
          setMessage(
            pending > 0
              ? fill(
                  pluralForm(pending, {
                    one: copy.reconcilePendingOne,
                    other: copy.reconcilePendingOther,
                  }),
                  { count: pending },
                )
              : rejected > 0
                ? ""
                : copy.reconcileCaughtUp,
          );
          router.refresh();
        }
      }
    } catch (error) {
      setMessage(failureMessage(error, copy.reconcileErrorFallback, copy));
      // Not awaited, as above.
      void requestBackgroundFlush();
    }
  }, [router, tripId, copy, setSaved, savedRevision, counters]);

  // A reconnecting device publishes one push per applied event; serialize reconciles so a burst becomes at
  // most one more pass, not N requests resubmitting the same pending batch.
  const reconcileInFlight = useRef<Promise<void> | null>(null);
  const reconcileQueued = useRef(false);

  const reconcile = useCallback(async () => {
    if (!tripId || !navigator.onLine) return;
    if (reconcileInFlight.current) {
      reconcileQueued.current = true;
      return reconcileInFlight.current;
    }
    const run = (async () => {
      let again = true;
      while (again) {
        await runReconcileOnce();
        again = reconcileQueued.current;
        reconcileQueued.current = false;
      }
    })();
    reconcileInFlight.current = run;
    try {
      await run;
    } finally {
      reconcileInFlight.current = null;
    }
  }, [tripId, runReconcileOnce]);

  // Coalesce a request arriving mid-save rather than join it: joining would persist stale data as fresh
  // or skip a manual request's busy and message handling.
  const queuedSave = useRef<{ silent: boolean } | null>(null);

  const runSaveOnce = useCallback(
    async (opts: { silent: boolean }) => {
      const savedAtStart = savedRevision.current;
      if (!opts.silent) {
        setBusy(true);
        setMessage(copy.savingMessage);
      }
      try {
        await primeOfflineManifestShell();
        const currentPayload = payloadRef.current;
        let tenantRound: number | undefined;
        if (navigator.onLine) {
          tenantRound = await beginOfflineTenantVerificationRound();
          const verifiedShop = await fetchOfflineManifestShopSlug();
          if (verifiedShop !== currentPayload.shop.slug) {
            throw new Error(copy.saveErrorFallback);
          }
        } else {
          const existing = await loadOfflineManifest(tripId);
          if (!existing || existing.snapshot.shop.slug !== currentPayload.shop.slug) {
            throw new Error(copy.saveErrorFallback);
          }
          setSaved(existing, savedAtStart);
          return;
        }
        // Trade the epoch and revision the page's rows were read at for a claim now; rows older than the server
        // holds (an erasure, a newer copy) are not saved and the re-read page is. A read already saved here is not
        // claimed twice.
        const readKey = savedReadKey(tripId, currentPayload);
        if (readKey && savedReads.has(readKey)) {
          const existing = await loadOfflineManifest(tripId).catch(() => null);
          if (existing) {
            if (setSaved(existing, savedAtStart)) setMessage("");
            return;
          }
          savedReads.delete(readKey);
        }
        const claimed = await claimOfflineManifestSnapshot(currentPayload, {
          onStale: () => {
            markManifestReadStale(tripId);
          },
        });
        if (claimed === OFFLINE_MANIFEST_STALE_READ) {
          // The copy already on this device stands.
          if (!opts.silent) {
            const existing = await loadOfflineManifest(tripId).catch(() => null);
            setMessage(existing ? "" : copy.saveErrorFallback);
          }
          return;
        }
        if (!claimed) throw new Error(copy.saveErrorFallback);
        if (currentPayload.readAt) startOwedManifestReread(tripId);
        const envelope = await saveOfflineManifest(claimed, { tenantRound });
        if (readKey) savedReads.add(readKey);
        if (!setSaved(envelope, savedAtStart)) return;
        counters.pending.current = sendableOfflineEventCount(envelope);
        counters.rejected.current = rejectedOfflineEventCount(envelope);
        counters.cutoff.current = noteDispositionCount(envelope, "discarded_erasure_cutoff");
        counters.unverified.current = noteDispositionCount(
          envelope,
          "discarded_unverified_snapshot",
        );
        // Settled: the pills and the saved line already say it.
        setMessage("");
      } catch (error) {
        setMessage(failureMessage(error, copy.saveErrorFallback, copy));
      } finally {
        if (!opts.silent) setBusy(false);
      }
    },
    [copy, tripId, setSaved, savedRevision, counters],
  );

  const save = useCallback(
    async (opts: { silent: boolean }) => {
      if (!tripId) return;
      if (inFlight.current) {
        // A queued manual request outranks a queued silent one.
        queuedSave.current =
          queuedSave.current && !queuedSave.current.silent ? queuedSave.current : opts;
        return inFlight.current;
      }
      const run = (async () => {
        let current: { silent: boolean } | undefined = opts;
        // Always against the freshest payload.
        while (current) {
          await runSaveOnce(current);
          current = queuedSave.current ?? undefined;
          queuedSave.current = null;
        }
      })();
      inFlight.current = run;
      try {
        await run;
      } finally {
        inFlight.current = null;
      }
    },
    [tripId, runSaveOnce],
  );

  // Saves as soon as there's a new payload to save — on first mount, and
  // again whenever router.refresh() (below) actually lands a fresh server
  // render, which is the only time this component has newer data than what
  // it already wrote. `payload` itself isn't read in this closure (`save`
  // reads it via `payloadRef`) but is listed deliberately — it's the signal
  // a fresh save is worth doing.
  // effect-ok: over the limit when the rule was set
  // biome-ignore lint/correctness/useExhaustiveDependencies: payload is an intentional re-run signal, see above
  useEffect(() => {
    if (!tripId) return;
    let cancelled = false;
    void (async () => {
      const initialRevision = savedRevision.current;
      const envelope = await loadOfflineManifest(tripId).catch(() => null);
      if (cancelled) return;
      const accepted = setSaved(envelope, initialRevision);
      // The pills take over once there is an envelope.
      if (accepted && envelope) setMessage("");
      // Kept current even offline, so the first reconcile does not compare against a stale 0.
      if (accepted) {
        counters.pending.current = envelope ? sendableOfflineEventCount(envelope) : 0;
        counters.rejected.current = envelope ? rejectedOfflineEventCount(envelope) : 0;
        counters.cutoff.current = noteDispositionCount(envelope, "discarded_erasure_cutoff");
        counters.unverified.current = noteDispositionCount(
          envelope,
          "discarded_unverified_snapshot",
        );
      }
      if (navigator.onLine) {
        const manual = manualRefreshPending.current;
        manualRefreshPending.current = false;
        await save({ silent: !manual });
        if (cancelled) return;
        setSettled(true);
        await reconcile();
      } else {
        if (accepted) setMessage(envelope ? copy.offlineWithSavedCopy : copy.offlineNoSavedCopy);
        setSettled(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tripId, payload, save, reconcile, savedRevision, setSaved]);

  // Refresh the server data rather than re-save the captured payload, which would re-stamp stale data as
  // fresh; the save runs when the refreshed payload lands.
  const refresh = useCallback(
    (opts: { manual: boolean }) => {
      if (!navigator.onLine) {
        // `router.refresh()` cannot deliver offline, which would leave a manual click busy forever.
        if (opts.manual) setMessage(copy.refreshNoSignal);
        return;
      }
      resetManifestRereadBudget(tripId);
      if (opts.manual) {
        manualRefreshPending.current = true;
        setBusy(true);
        setMessage(copy.savingMessage);
      }
      router.refresh();
      void reconcile();
    },
    [router, reconcile, copy, tripId],
  );

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!tripId) return;
    const onOnline = () => {
      if (!navigator.onLine) return;
      resetManifestRereadBudget(tripId);
      if (hasManifestRereadOwner(tripId)) void reconcile();
      else refresh({ manual: false });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && navigator.onLine) refresh({ manual: false });
    };
    // effect-ok: over the limit when the rule was set
    const interval = setInterval(() => {
      if (navigator.onLine) refresh({ manual: false });
    }, AUTO_REFRESH_MS);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    };
  }, [tripId, refresh, reconcile]);

  // Primary trigger (ADR 20260726-manifest-push-refresh). `EventSource` reconnects on its own with the
  // route's `retry` hint.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!tripId || typeof EventSource === "undefined") return;
    const source = new EventSource(`/api/trips/${tripId}/manifest-events`);
    const onManifestChanged = () => {
      if (navigator.onLine) refresh({ manual: false });
    };
    source.addEventListener("manifest-changed", onManifestChanged);
    return () => {
      source.removeEventListener("manifest-changed", onManifestChanged);
      source.close();
    };
  }, [tripId, refresh]);

  // Third trigger (ADR 20260804-manifest-web-push): the worker forwards a Web Push here and never writes the snapshot itself.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!tripId || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "MANIFEST_CHANGED") return;
      if (event.data.tripId && event.data.tripId !== tripId) return;
      if (navigator.onLine) refresh({ manual: false });
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [tripId, refresh]);
  return { tripId, saved, message, busy, settled, refresh };
}
