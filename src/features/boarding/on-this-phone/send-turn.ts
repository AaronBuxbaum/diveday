import { useCallback, useRef } from "react";
import {
  beginOfflineTenantVerificationRound,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { pluralForm } from "@/i18n/fill";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import { fetchOfflineManifestIdentity } from "@/lib/boarding/offline-manifests";
import { failureMessage, queueCounts, type SyncCard } from "./sync-card";

function sentMessage(t: SyncCard["t"], { pending, rejected }: ReturnType<typeof queueCounts>) {
  if (pending > 0)
    return t(
      pluralForm(pending, {
        one: "trips.offlineManifestManager.reconcilePendingOne",
        other: "trips.offlineManifestManager.reconcilePendingOther",
      }),
      { count: pending },
    );
  // Rejections get the pinned danger notice instead.
  return rejected > 0 ? "" : t("trips.offlineManifestManager.reconcileCaughtUp");
}

async function sendOnce(card: SyncCard): Promise<void> {
  const { tripId, t, router, setSaved, counters, setMessage } = card;
  const savedAtStart = card.savedRevision.current;
  // Hand the flush to Background Sync so roll call recorded at sea syncs even if this page is gone
  // (ADR 20260804-manifest-web-push). Never awaited: `serviceWorker.ready` never settles without a worker.
  if (!navigator.onLine) {
    void requestBackgroundFlush();
    return;
  }
  const before = counters.current;
  try {
    const tenantRound = await beginOfflineTenantVerificationRound();
    const expectedShopSlug = card.payload.current.shop.slug;
    const identity = await fetchOfflineManifestIdentity();
    if (identity && "signedOut" in identity) {
      setMessage(t("trips.offlineManifestManager.reconcileSignIn"));
      return;
    }
    if (identity?.shopSlug !== expectedShopSlug) {
      setMessage(t("trips.offlineManifestManager.reconcileErrorFallback"));
      return;
    }
    const envelope = await syncOfflineManifest(tripId, expectedShopSlug, tenantRound);
    if (!envelope || !setSaved(envelope, savedAtStart)) return;
    counters.current = queueCounts(envelope);
    const { rejected, cutoff, unverified } = counters.current;
    const noteWasDiscarded = cutoff > before.cutoff || unverified > before.unverified;
    // Only on a genuine transition this round.
    if (before.pending > 0 || rejected > before.rejected || noteWasDiscarded) {
      setMessage(sentMessage(t, counters.current));
      router.refresh();
    }
  } catch (error) {
    setMessage(failureMessage(error, t("trips.offlineManifestManager.reconcileErrorFallback"), t));
    // Not awaited, as above.
    void requestBackgroundFlush();
  }
}

/**
 * Sends what waits on this phone. A reconnecting device publishes one push per applied event; turns are
 * serialized so a burst becomes at most one more pass, not N requests resubmitting the same pending batch.
 */
export function useSendTurns(card: SyncCard): () => Promise<void> {
  const inFlight = useRef<Promise<void> | null>(null);
  const queued = useRef(false);
  return useCallback(async () => {
    if (!navigator.onLine) return;
    if (inFlight.current) {
      queued.current = true;
      return inFlight.current;
    }
    const run = (async () => {
      let again = true;
      while (again) {
        await sendOnce(card);
        again = queued.current;
        queued.current = false;
      }
    })();
    inFlight.current = run;
    try {
      await run;
    } finally {
      inFlight.current = null;
    }
  }, [card]);
}
