import { type RefObject, useCallback, useRef, useState } from "react";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { reconciledTripMessage } from "./saved-manifest-messages";
import { initialTripStatusMessage } from "./trip-status";
import type { TripSyncResult } from "./use-reconcile-once";
import {
  hasForeignPendingManifestChanges,
  useTripPendingManifestInventory,
} from "./use-saved-manifest-list";

function pendingEventsNotSettledIn(
  synced: OfflineManifestEnvelope,
  inventory: readonly OfflineManifestEnvelope[],
  shopSlug: string,
): number {
  const current = inventory.find(
    (envelope) =>
      envelope.snapshot.shop.slug === shopSlug &&
      envelope.snapshot.manifests[0].trip.id === synced.snapshot.manifests[0].trip.id,
  );
  if (!current) return 0;
  const settledIds = new Set(
    [...synced.events, ...synced.checklistEvents, ...synced.arrivalEvents]
      .filter((event) => event.syncStatus !== "pending")
      .map((event) => event.clientEventId),
  );
  return [...current.events, ...current.checklistEvents, ...current.arrivalEvents].filter(
    (event) => event.syncStatus === "pending" && !settledIds.has(event.clientEventId),
  ).length;
}

export function useSelectedTripInventoryStatus({
  tripId,
  tenantSlugRef,
  verifiedTenantRevision,
  verifiedTenantSlugRef,
  lastTripSyncRef,
  setList,
  setMessage,
  t,
}: {
  tripId: string;
  tenantSlugRef: { current: string | null };
  verifiedTenantRevision: number;
  verifiedTenantSlugRef: { current: string | null };
  lastTripSyncRef: RefObject<TripSyncResult | null>;
  setList: (saved: OfflineManifestEnvelope[]) => void;
  setMessage: (message: string | ((message: string) => string)) => void;
  t: OfflineManifestTranslator;
}) {
  const inventoryReadyRef = useRef(false);
  const onInventoryReady = useCallback(
    (saved: OfflineManifestEnvelope[]) => {
      const lastSync = lastTripSyncRef.current;
      const shopSlug = verifiedTenantSlugRef.current;
      if (!lastSync || lastSync.tripId !== tripId || lastSync.shopSlug !== shopSlug || !shopSlug) {
        return;
      }
      const syncedTrip = lastSync.envelope;
      if (syncedTrip.snapshot.shop.slug !== shopSlug) return;
      const pendingFromInventory = pendingEventsNotSettledIn(syncedTrip, saved, shopSlug);
      setMessage(
        reconciledTripMessage(
          syncedTrip,
          t,
          hasForeignPendingManifestChanges(saved, shopSlug),
          pendingFromInventory,
        ),
      );
    },
    [lastTripSyncRef, tripId, verifiedTenantSlugRef, t, setMessage],
  );
  useTripPendingManifestInventory({
    tripId,
    tenantSlugRef,
    verifiedTenantRevision,
    inventoryReadyRef,
    setList,
    setMessage,
    onInventoryReady,
    allCaughtUpMessage: t("shared.offlineManifest.reconcile.allCaughtUp"),
  });
  return inventoryReadyRef;
}

/**
 * The open trip's first status, once per verified shop. Decided while rendering that verification, so it
 * reads the copy on screen; a trip already synced for the shop, or purged, keeps what it says.
 */
export function useVerifiedTripStatus({
  tripId,
  envelope,
  verifiedTenantRevision,
  verifiedTenantSlugRef,
  lastTripSyncRef,
  tripPurgedRef,
  tripNoticeForEnvelope,
  setMessage,
  t,
}: {
  tripId: string;
  envelope: OfflineManifestEnvelope | null;
  verifiedTenantRevision: number;
  verifiedTenantSlugRef: RefObject<string | null>;
  lastTripSyncRef: RefObject<TripSyncResult | null>;
  tripPurgedRef: RefObject<boolean>;
  tripNoticeForEnvelope: (saved: OfflineManifestEnvelope) => string | null;
  setMessage: (message: string) => void;
  t: OfflineManifestTranslator;
}) {
  const [statedRevision, setStatedRevision] = useState(0);
  if (statedRevision === verifiedTenantRevision) return;
  setStatedRevision(verifiedTenantRevision);
  if (!tripId || !envelope || tripPurgedRef.current) return;
  const synced = lastTripSyncRef.current;
  if (synced?.tripId === tripId && synced.shopSlug === verifiedTenantSlugRef.current) return;
  setMessage(initialTripStatusMessage(tripNoticeForEnvelope(envelope), true, t));
}
