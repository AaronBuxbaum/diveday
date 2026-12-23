import { type RefObject, useCallback, useEffect } from "react";
import {
  listOfflineManifests,
  subscribeOfflineManifestChanges,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { pendingOfflineEventCount } from "@/lib/boarding/offline-manifests";

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : null;
}

export function hasForeignPendingManifestChanges(
  envelopes: readonly OfflineManifestEnvelope[],
  currentShopSlug: string | null,
): boolean {
  return (
    currentShopSlug !== null &&
    envelopes.some(
      (envelope) =>
        envelope.snapshot.shop.slug !== currentShopSlug && pendingOfflineEventCount(envelope) > 0,
    )
  );
}

export function foreignPendingTrip(
  inventory: readonly OfflineManifestEnvelope[],
  selected: OfflineManifestEnvelope | null,
  currentShopSlug: string | null,
): boolean {
  if (!selected) return hasForeignPendingManifestChanges(inventory, currentShopSlug);
  const tripId = selected.snapshot.manifests[0]?.trip.id;
  const latest = tripId
    ? inventory.filter((envelope) => envelope.snapshot.manifests[0]?.trip.id !== tripId)
    : inventory;
  return hasForeignPendingManifestChanges([...latest, selected], currentShopSlug);
}

export function useTripPendingManifestInventory({
  tripId,
  tenantSlugRef,
  verifiedTenantRevision,
  inventoryReadyRef,
  setList,
  setMessage,
  onInventoryReady,
  allCaughtUpMessage,
}: {
  tripId: string;
  tenantSlugRef: { current: string | null };
  verifiedTenantRevision: number;
  inventoryReadyRef: RefObject<boolean>;
  setList: (saved: OfflineManifestEnvelope[]) => void;
  setMessage: (update: (message: string) => string) => void;
  onInventoryReady: (saved: OfflineManifestEnvelope[]) => void;
  allCaughtUpMessage: string;
}) {
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!tripId) return;
    // mutation-ok: only a change of request number is read, never its value
    let latestRequest = 0;
    const refresh = () => {
      const request = ++latestRequest;
      // Until this tenant's latest read settles, the pending queue may hold another shop's work.
      inventoryReadyRef.current = false;
      void listOfflineManifests()
        .then((saved) => {
          if (request !== latestRequest) return;
          setList(saved);
          inventoryReadyRef.current = true;
          onInventoryReady(saved);
          if (
            verifiedTenantRevision > 0 &&
            hasForeignPendingManifestChanges(saved, tenantSlugRef.current) &&
            allCaughtUpMessage
          ) {
            setMessage((message) => (message === allCaughtUpMessage ? "" : message));
          }
        })
        .catch(() => {
          // A failed inventory is no evidence of zero foreign pending events.
        });
    };
    refresh();
    const unsubscribe = subscribeOfflineManifestChanges(() => refresh());
    window.addEventListener("online", refresh);
    return () => {
      // mutation-ok: only a change of request number is read, never its value
      latestRequest += 1;
      inventoryReadyRef.current = false;
      unsubscribe();
      window.removeEventListener("online", refresh);
    };
  }, [
    tripId,
    tenantSlugRef,
    verifiedTenantRevision,
    inventoryReadyRef,
    setList,
    setMessage,
    onInventoryReady,
    allCaughtUpMessage,
  ]);
}

export function useSavedManifestList({
  tenantSlugRef,
  getTenantRound,
  initialListMessage,
  reconciledListMessage,
  syncPausedMessage,
  setList,
  setMessage,
  handleTenantChanged,
  onRoundSuperseded,
  onRoundLanded,
}: {
  tenantSlugRef: { current: string | null };
  getTenantRound: () => number | null;
  initialListMessage: (saved: OfflineManifestEnvelope[], shopSlug: string) => string;
  reconciledListMessage: (saved: OfflineManifestEnvelope[], shopSlug: string) => string;
  syncPausedMessage: string;
  setList: (saved: OfflineManifestEnvelope[]) => void;
  setMessage: (message: string) => void;
  handleTenantChanged: () => void;
  onRoundSuperseded: (shopSlug: string, syncRound: number | null) => "verifying" | "waiting";
  onRoundLanded: () => void;
}) {
  return useCallback(
    async (saved: OfflineManifestEnvelope[], currentShopSlug: string | null) => {
      if (!currentShopSlug) return;
      const authorized = saved.filter(
        (envelope) => envelope.snapshot.shop.slug === currentShopSlug,
      );
      if (tenantSlugRef.current === currentShopSlug) {
        setMessage(initialListMessage(authorized, currentShopSlug));
      }
      if (!navigator.onLine) return;
      const reconcilable = saved.filter(
        (envelope) =>
          envelope.snapshot.shop.slug === currentShopSlug && pendingOfflineEventCount(envelope) > 0,
      );
      if (reconcilable.length === 0) return;

      let shopChanged = false;
      let syncPaused = false;
      let superseded = false;
      const syncRound = getTenantRound();
      const results = await Promise.all(
        reconcilable.map((envelope) => {
          const id = envelope.snapshot.manifests[0]?.trip.id;
          return id
            ? syncOfflineManifest(id, currentShopSlug, syncRound ?? undefined).catch((error) => {
                const code = errorCode(error);
                if (code === "sync_paused") syncPaused = true;
                if (code === "round_superseded") superseded = true;
                if (code === "shop_changed" && !shopChanged) {
                  shopChanged = true;
                  // Quarantine on the first mismatch: waiting for every sync would keep the roster actionable.
                  handleTenantChanged();
                }
                return null;
              })
            : Promise.resolve(null);
        }),
      );
      if (shopChanged) return;
      if (tenantSlugRef.current !== currentShopSlug) return;
      if (superseded) {
        if (onRoundSuperseded(currentShopSlug, syncRound) === "verifying") return;
      } else if (results.some(Boolean)) {
        onRoundLanded();
      }
      const byId = new Map(
        results
          .filter((envelope): envelope is OfflineManifestEnvelope => envelope !== null)
          .map((envelope) => [envelope.snapshot.manifests[0]?.trip.id ?? "", envelope] as const),
      );
      const merged = saved.map((envelope) => {
        const id = envelope.snapshot.manifests[0]?.trip.id;
        return (id && byId.get(id)) || envelope;
      });
      setList(merged);
      setMessage(syncPaused ? syncPausedMessage : reconciledListMessage(merged, currentShopSlug));
    },
    [
      tenantSlugRef,
      getTenantRound,
      initialListMessage,
      reconciledListMessage,
      syncPausedMessage,
      setList,
      setMessage,
      handleTenantChanged,
      onRoundSuperseded,
      onRoundLanded,
    ],
  );
}
