import { type Dispatch, type RefObject, type SetStateAction, useCallback } from "react";
import { loadOfflineManifest, syncOfflineManifest } from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { fieldOf } from "@/lib/platform/unknown-value";
import type { SavedCopyAction } from "./saved-copy";
import { reconciledTripMessage, tripNoteLossMessage } from "./saved-manifest-messages";
import type { useOfflineTenant } from "./use-offline-tenant";
import { hasForeignPendingManifestChanges } from "./use-saved-manifest-list";
import type { SelectedTripStorageState } from "./use-selected-trip-storage";
import type { useSupersededRound } from "./use-superseded-round";

export type TripSyncResult = {
  tripId: string;
  shopSlug: string;
  envelope: OfflineManifestEnvelope;
};

const errorCode = (error: unknown) => fieldOf(error, "code");

function offlineSyncErrorMessage(error: unknown, t: OfflineManifestTranslator): string {
  return errorCode(error) === "sync_paused"
    ? t("shared.offlineManifest.reconcile.syncPaused")
    : t("shared.offlineManifest.reconcile.reachError");
}

function beginTripSyncAttempt(
  ref: RefObject<TripSyncResult | null>,
  resolveTenant: () => Promise<string | null>,
  signedOutRef: { current: boolean },
  setMessage: Dispatch<SetStateAction<string>>,
  t: OfflineManifestTranslator,
) {
  ref.current = null;
  const caughtUp = t("shared.offlineManifest.reconcile.allCaughtUp");
  setMessage((message) => (message === caughtUp ? "" : message));
  return resolveTenant().then((slug) => {
    // Signed out, "couldn't reach" would promise a retry that never comes.
    if (!slug)
      setMessage(signedOutRef.current ? "" : t("shared.offlineManifest.reconcile.reachError"));
    return slug;
  });
}

export function useReconcileOnce({
  tripId,
  t,
  resolveTenant,
  signedOutRef,
  noteSignedOut,
  tenantSlugRef,
  verifiedTenantSlugRef,
  lastTripSyncRef,
  selectedTripStorageRef,
  listRef,
  handleTenantChanged,
  tripInventoryReadyRef,
  getTenantRound,
  verifyAgain,
  onRoundSuperseded,
  onRoundLanded,
  dispatchSaved,
  setMessage,
}: {
  tripId: string;
  t: OfflineManifestTranslator;
  lastTripSyncRef: RefObject<TripSyncResult | null>;
  selectedTripStorageRef: RefObject<SelectedTripStorageState>;
  verifiedTenantSlugRef: RefObject<string | null>;
  listRef: RefObject<OfflineManifestEnvelope[] | null>;
  tripInventoryReadyRef: { current: boolean };
  handleTenantChanged: () => void;
  verifyAgain: () => void;
  dispatchSaved: Dispatch<SavedCopyAction>;
  setMessage: Dispatch<SetStateAction<string>>;
} & Pick<
  ReturnType<typeof useOfflineTenant>,
  "resolveTenant" | "signedOutRef" | "noteSignedOut" | "tenantSlugRef" | "getTenantRound"
> &
  ReturnType<typeof useSupersededRound>) {
  return useCallback(async () => {
    if (!tripId || !navigator.onLine) return;
    // Never submit a foreign pending copy under this shop's session.
    const slug = await beginTripSyncAttempt(
      lastTripSyncRef,
      resolveTenant,
      signedOutRef,
      setMessage,
      t,
    );
    if (!slug) return;
    const held = await loadOfflineManifest(tripId).catch(() => null);
    if (!held) return;
    if (held.snapshot.shop.slug !== slug) {
      // A retained foreign record stays in IndexedDB, but its loss references are no longer authorized.
      if (tripNoteLossMessage(held, t)) setMessage("");
      if (verifiedTenantSlugRef.current === held.snapshot.shop.slug) verifyAgain();
      return;
    }
    const syncRound = getTenantRound();
    try {
      const changeRevisionAtSync = selectedTripStorageRef.current.changeRevision,
        next = await syncOfflineManifest(tripId, slug, syncRound, {
          refreshWhenQuiet: true,
        });
      if (!next) return;
      onRoundLanded();
      // Answered under the previous session: never paint it on the now-authorized surface.
      if (tenantSlugRef.current !== slug) return;
      lastTripSyncRef.current = { tripId, shopSlug: slug, envelope: next };
      if (changeRevisionAtSync !== selectedTripStorageRef.current.changeRevision) {
        // A write committed meanwhile: its stored record is authoritative.
        selectedTripStorageRef.current.reload();
        return;
      }
      dispatchSaved({ type: "loaded", envelope: next });
      // All three queues: a pending checklist tap or arrival is evidence too.
      const foreignPending = hasForeignPendingManifestChanges(
        listRef.current ?? [],
        verifiedTenantSlugRef.current,
      );
      setMessage(reconciledTripMessage(next, t, foreignPending || !tripInventoryReadyRef.current));
    } catch (error) {
      if (errorCode(error) === "shop_changed") {
        handleTenantChanged();
        return;
      }
      if (errorCode(error) === "round_superseded") {
        if (onRoundSuperseded(slug, syncRound) === "waiting") {
          setMessage(reconciledTripMessage(held, t, true));
        } else {
          await beginTripSyncAttempt(lastTripSyncRef, resolveTenant, signedOutRef, setMessage, t);
        }
        return;
      }
      if (tenantSlugRef.current !== slug) return;
      if (errorCode(error) === "sign_in_required") {
        noteSignedOut(true);
        setMessage("");
        return;
      }
      setMessage(offlineSyncErrorMessage(error, t));
    }
  }, [
    tripId,
    t,
    resolveTenant,
    signedOutRef,
    noteSignedOut,
    tenantSlugRef,
    handleTenantChanged,
    tripInventoryReadyRef,
    getTenantRound,
    verifyAgain,
    onRoundSuperseded,
    onRoundLanded,
    verifiedTenantSlugRef,
    lastTripSyncRef,
    selectedTripStorageRef,
    listRef,
    dispatchSaved,
    setMessage,
  ]);
}
