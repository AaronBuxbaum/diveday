import { useCallback, useRef } from "react";
import {
  markManifestReadStale,
  startOwedManifestReread,
} from "@/components/manifest-stale-generation";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  primeOfflineManifestShell,
  saveOfflineManifest,
} from "@/features/boarding/offline";
import {
  claimOfflineManifestSnapshot,
  fetchOfflineManifestShopSlug,
  OFFLINE_MANIFEST_STALE_READ,
} from "@/lib/boarding/offline-manifest-identity";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { failureMessage, queueCounts, type SyncCard } from "./sync-card";

type SaveRequest = { silent: boolean };

const savedReads = new Set<string>();

/** Tests only (the architecture guard refuses it elsewhere). */
export function __resetForTests() {
  savedReads.clear();
}

function savedReadKey(tripId: string, payload: OfflineManifestPayload): string | null {
  return payload.readAt
    ? JSON.stringify([
        tripId,
        payload.readAt.erasureEpoch,
        payload.readAt.snapshotRevision,
        payload.manifests[0].trip.startsAt,
        payload.manifests[0].trip.endsAt,
        payload.rollCallMeetingDays ?? [],
        payload.readAt.coherentSchedule,
      ])
    : null;
}

/** Offline there is nothing to verify: the copy already here is shown, if it is this shop's. */
async function showCopyHeld(card: SyncCard, shopSlug: string, savedAtStart: symbol) {
  const existing = await loadOfflineManifest(card.tripId);
  if (!existing || existing.snapshot.shop.slug !== shopSlug) {
    throw new Error("no saved manifest for this shop");
  }
  card.setSaved(existing, savedAtStart);
}

async function saveRows(card: SyncCard, { silent }: SaveRequest, savedAtStart: symbol) {
  const { tripId, t, setSaved, counters, setMessage } = card;
  await primeOfflineManifestShell();
  const payload = card.payload.current;
  if (!navigator.onLine) return showCopyHeld(card, payload.shop.slug, savedAtStart);
  const tenantRound = await beginOfflineTenantVerificationRound();
  const verifiedShop = await fetchOfflineManifestShopSlug();
  if (verifiedShop !== payload.shop.slug) throw new Error("another shop is signed in");
  // Trade the epoch and revision the page's rows were read at for a claim now; rows older than the server
  // holds (an erasure, a newer copy) are not saved and the re-read page is. A read already saved here is not
  // claimed twice.
  const readKey = savedReadKey(tripId, payload);
  if (readKey && savedReads.has(readKey)) {
    const existing = await loadOfflineManifest(tripId).catch(() => null);
    if (existing) {
      if (setSaved(existing, savedAtStart)) setMessage("");
      return;
    }
    savedReads.delete(readKey);
  }
  const claimed = await claimOfflineManifestSnapshot(payload, {
    onStale: () => {
      markManifestReadStale(tripId);
    },
  });
  if (claimed === OFFLINE_MANIFEST_STALE_READ) {
    // The copy already on this device stands.
    if (!silent) {
      const existing = await loadOfflineManifest(tripId).catch(() => null);
      setMessage(existing ? "" : t("trips.offlineManifestManager.saveErrorFallback"));
    }
    return;
  }
  if (!claimed) throw new Error("the snapshot was not claimed");
  if (payload.readAt) startOwedManifestReread(tripId);
  const envelope = await saveOfflineManifest(claimed, { tenantRound });
  if (readKey) savedReads.add(readKey);
  if (!setSaved(envelope, savedAtStart)) return;
  counters.current = queueCounts(envelope);
  // Settled: the pills and the saved line already say it.
  setMessage("");
}

async function saveOnce(card: SyncCard, request: SaveRequest): Promise<void> {
  const { t, setMessage, setBusy } = card;
  const savedAtStart = card.savedRevision.current;
  if (!request.silent) {
    setBusy(true);
    setMessage(t("trips.offlineManifestManager.savingMessage"));
  }
  try {
    await saveRows(card, request, savedAtStart);
  } catch (error) {
    setMessage(failureMessage(error, t("trips.offlineManifestManager.saveErrorFallback"), t));
  } finally {
    if (!request.silent) setBusy(false);
  }
}

/**
 * Saves the page's newest rows, one turn at a time. A request arriving mid-save is coalesced rather than
 * joined: joining would persist stale data as fresh or skip a manual request's busy and message handling.
 */
export function useSaveTurns(card: SyncCard): (request: SaveRequest) => Promise<void> {
  // Keeps this tab's saves from racing into IndexedDB; cross-tab races are `withManifestLock`'s.
  const inFlight = useRef<Promise<void> | null>(null);
  const queued = useRef<SaveRequest | null>(null);
  return useCallback(
    async (request: SaveRequest) => {
      if (inFlight.current) {
        // A queued manual request outranks a queued silent one.
        queued.current = { silent: request.silent && queued.current?.silent !== false };
        return inFlight.current;
      }
      const run = (async () => {
        let current: SaveRequest | undefined = request;
        while (current) {
          await saveOnce(card, current);
          current = queued.current ?? undefined;
          queued.current = null;
        }
      })();
      inFlight.current = run;
      try {
        await run;
      } finally {
        inFlight.current = null;
      }
    },
    [card],
  );
}
