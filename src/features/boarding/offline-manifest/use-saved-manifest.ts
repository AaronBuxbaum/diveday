import { useSearchParams } from "next/navigation";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useReducer,
  useRef,
  useState,
} from "react";
import { useInterval } from "@/components/use-interval";
import { onReconnect, useLatestRead } from "@/components/use-latest-read";
import {
  acknowledgeDiscardedOfflineRecords,
  type DiscardedOfflineRecord,
  listOfflineManifests,
  readDiscardedOfflineRecords,
} from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { MINUTE_MS } from "@/lib/time/clock";
import { offlineReviewControls, useCopyCaveat } from "./review-controls";
import { savedCopyReducer } from "./saved-copy";
import {
  initialListMessage,
  reconciledListMessage,
  selectedTripNoteLossMessage,
  tripNoteLossMessage,
} from "./saved-manifest-messages";
import { useSelectedTripEnvelopeHandler } from "./selected-trip-envelope";
import { storeReadingReducer } from "./store-reading";
import { TENANT_UNVERIFIED, tenantVerificationReducer } from "./tenant-verification";
import { useCrossShopPurge } from "./use-cross-shop-purge";
import { useOfflineTenant } from "./use-offline-tenant";
import { type TripSyncResult, useReconcileOnce } from "./use-reconcile-once";
import { foreignPendingTrip, useSavedManifestList } from "./use-saved-manifest-list";
import { useSelectedTripInventoryStatus, useVerifiedTripStatus } from "./use-selected-trip-status";
import {
  createSelectedTripStorageState,
  type SelectedTripStorageState,
  useSelectedTripPurgeState,
  useSelectedTripStorage,
} from "./use-selected-trip-storage";
import { useSerializedReconcile } from "./use-serialized-reconcile";
import { useSupersededRound } from "./use-superseded-round";

const EMPTY_SAVED_COPY = {
  envelope: null,
  goneUnderTenant: null,
  removedForOtherShop: null,
};

function acknowledgeDiscardedNotices(
  visibleNotices: DiscardedOfflineRecord[],
  setDiscarded: Dispatch<SetStateAction<DiscardedOfflineRecord[]>>,
): void {
  // IDs keep notices that arrived after the UI read; a failed save brings the notice back next open.
  const noticeIds = new Set(visibleNotices.map(({ noticeId }) => noticeId));
  setDiscarded((current) => current.filter((notice) => !noticeIds.has(notice.noticeId)));
  void acknowledgeDiscardedOfflineRecords(visibleNotices).catch(() => {});
}

function namesCheckpoint(value: string): value is RollCallCheckpoint {
  return /^(departure|after_dive_\d+)$/.test(value);
}

/** What this page holds of the phone's store, and the newest of it for a callback to read. */
function useHeldManifests(
  t: OfflineManifestTranslator,
  searchParams: Pick<URLSearchParams, "get">,
) {
  const [{ envelope, removedForOtherShop }, dispatchSaved] = useReducer(
    savedCopyReducer,
    EMPTY_SAVED_COPY,
  );
  const envelopeRef = useRef(envelope);
  envelopeRef.current = envelope;
  const [list, setList] = useState<OfflineManifestEnvelope[] | null>(null);
  const listRef = useRef<OfflineManifestEnvelope[] | null>(null);
  listRef.current = list;
  // A failed reload carries its checkpoint through the redirect (manifest-sw.js). Only the shape is
  // checked here; a checkpoint the trip lacks is caught once the envelope loads, or roll call would record
  // against a checkpoint not on screen.
  const [checkpoint, setCheckpoint] = useState<RollCallCheckpoint>(() => {
    const requested = searchParams.get("checkpoint");
    return requested && namesCheckpoint(requested) ? requested : "departure";
  });
  const [message, setMessage] = useState(t("shared.offlineManifest.loadingMessage"));
  // The server render can never open the store: it is the one neutral view the worker's cached shell
  // replays for every URL, so hydration always matches.
  const [reading, dispatchReading] = useReducer(storeReadingReducer, "unopened");
  /**
   * Unsynced roll call discarded at the retention ceiling, read from storage: the delete usually happens
   * where there is no screen.
   */
  const [discarded, setDiscarded] = useState<DiscardedOfflineRecord[]>([]);
  const refreshDiscarded = useCallback(() => {
    void readDiscardedOfflineRecords()
      .then(setDiscarded)
      // Best-effort: an unreadable store is already reported by the read that found it.
      .catch(() => {});
  }, []);
  return {
    tripId: searchParams.get("trip") ?? "",
    envelope,
    envelopeRef,
    removedForOtherShop,
    dispatchSaved,
    list,
    listRef,
    setList,
    checkpoint,
    setCheckpoint,
    message,
    setMessage,
    reading,
    dispatchReading,
    discarded,
    setDiscarded,
    refreshDiscarded,
  };
}

/** Which shop is signed in, and whether what is on screen has been checked against it. */
function useVerifiedTenant() {
  const tenant = useOfflineTenant();
  // A snapshot's shop slug is for display, never proof of the signed-in tenant.
  const verifiedTenantSlugRef = useRef<string | null>(null);
  const [verification, dispatchVerification] = useReducer(
    tenantVerificationReducer,
    TENANT_UNVERIFIED,
  );
  const verifyAgain = useCallback(() => dispatchVerification("ask-again"), []);
  const superseded = useSupersededRound({
    tenantSlugRef: tenant.tenantSlugRef,
    getTenantRound: tenant.getTenantRound,
    invalidateTenantLookup: tenant.invalidateTenantLookup,
    verifyAgain,
  });
  return {
    ...tenant,
    ...superseded,
    verifyAgain,
    verifiedTenantSlugRef,
    verifiedTenantRevision: verification.verifiedRevision,
    tenantChangeRevision: verification.changeRevision,
    tenantChangePending: verification.changePending,
    dispatchVerification,
  };
}

type Held = ReturnType<typeof useHeldManifests>;
type Tenant = ReturnType<typeof useVerifiedTenant>;

/** The two answers about the signed-in shop: another one has taken over, or this one is confirmed. */
function useTenantAnswers({
  t,
  held: { tripId, envelopeRef, listRef, setList, dispatchSaved, setMessage },
  tenant: { invalidateTenantLookup, verifiedTenantSlugRef, dispatchVerification },
  selectedTripStorageRef,
  lastTripSyncRef,
  tripInventoryReadyRef,
}: {
  t: OfflineManifestTranslator;
  held: Held;
  tenant: Tenant;
  selectedTripStorageRef: { current: SelectedTripStorageState };
  lastTripSyncRef: { current: TripSyncResult | null };
  tripInventoryReadyRef: { current: boolean };
}) {
  const handleTenantChanged = useCallback(() => {
    // A 409 says the tenant verified at sync start is no longer current: hide its roster and controls, keep
    // its encrypted events, and force a fresh identity lookup.
    invalidateTenantLookup();
    selectedTripStorageRef.current.changeRevision += 1;
    selectedTripStorageRef.current.readRequest += 1;
    tripInventoryReadyRef.current = false;
    verifiedTenantSlugRef.current = null;
    lastTripSyncRef.current = null;
    setMessage(t("shared.offlineManifest.reconcile.tenantChanged"));
    dispatchSaved({ type: "tenant-changed" });
    setList(null);
    dispatchVerification("changed");
  }, [
    t,
    invalidateTenantLookup,
    selectedTripStorageRef,
    tripInventoryReadyRef,
    verifiedTenantSlugRef,
    lastTripSyncRef,
    setMessage,
    dispatchSaved,
    setList,
    dispatchVerification,
  ]);
  const onTenantVerified = useCallback(
    (currentShopSlug: string) => {
      verifiedTenantSlugRef.current = currentShopSlug;
      if (tripId) {
        const envelope = envelopeRef.current;
        const visible = envelope?.snapshot.shop.slug === currentShopSlug ? envelope : null;
        setMessage(
          visible && !tripNoteLossMessage(visible, t)
            ? t("shared.offlineManifest.reconcile.ready")
            : "",
        );
      } else {
        setMessage(initialListMessage(listRef.current ?? [], t, currentShopSlug));
      }
      dispatchVerification("verified");
    },
    [t, tripId, envelopeRef, listRef, verifiedTenantSlugRef, setMessage, dispatchVerification],
  );
  return { handleTenantChanged, onTenantVerified };
}

/** With no trip requested the shell lists what this device has (ADR 20260726-shopwide-offline-manifest-priming). */
function useDeviceList({
  t,
  held: { tripId, setList, setMessage, dispatchReading, refreshDiscarded },
  tenant,
  tripPurgedRef,
  handleTenantChanged,
}: {
  t: OfflineManifestTranslator;
  held: Held;
  tenant: Tenant;
  tripPurgedRef: { current: boolean };
  handleTenantChanged: () => void;
}) {
  const { resolveTenant, verifiedTenantRevision, verifiedTenantSlugRef } = tenant;
  const initialMessage = useCallback(
    (saved: OfflineManifestEnvelope[], slug: string) => initialListMessage(saved, t, slug),
    [t],
  );
  const reconciledMessage = useCallback(
    (saved: OfflineManifestEnvelope[], slug: string) => reconciledListMessage(saved, t, slug),
    [t],
  );
  const reconcileList = useSavedManifestList({
    tenantSlugRef: tenant.tenantSlugRef,
    getTenantRound: tenant.getTenantRound,
    initialListMessage: initialMessage,
    reconciledListMessage: reconciledMessage,
    syncPausedMessage: t("shared.offlineManifest.reconcile.syncPaused"),
    setList,
    setMessage,
    handleTenantChanged,
    onRoundSuperseded: tenant.onRoundSuperseded,
    onRoundLanded: tenant.onRoundLanded,
  });
  const readList = useCallback(
    (_overtaken: AbortSignal, first: boolean) => {
      if (first) {
        if (verifiedTenantRevision > 0) dispatchReading("retrying");
        tripPurgedRef.current = false;
      }
      void listOfflineManifests()
        .then(async (saved) => {
          // Paint from storage alone, before anything touches the network.
          setList(saved);
          // The empty page's heading already says it.
          setMessage(initialListMessage(saved, t, verifiedTenantSlugRef.current));
          dispatchReading("opened");
          void reconcileList(saved, await resolveTenant());
        })
        .catch(() => {
          dispatchReading("failed");
          setMessage(t("shared.offlineManifest.reconcile.listLoadError"));
        })
        // The read decrypts every record, so the retention ceiling can fire here too.
        .finally(refreshDiscarded);
    },
    [
      t,
      verifiedTenantRevision,
      verifiedTenantSlugRef,
      tripPurgedRef,
      setList,
      setMessage,
      dispatchReading,
      refreshDiscarded,
      reconcileList,
      resolveTenant,
    ],
  );
  useLatestRead(tripId ? null : readList, onReconnect);
}

/** The one trip `?trip=` names: its first status, and its copy read and followed from this phone's store. */
function useOpenTrip({
  t,
  held: {
    tripId,
    envelope,
    dispatchSaved,
    setCheckpoint,
    setMessage,
    dispatchReading,
    refreshDiscarded,
  },
  tenant: { verifiedTenantSlugRef, verifiedTenantRevision },
  selectedTripStorageRef,
  lastTripSyncRef,
  tripPurgedRef,
  reconcile,
}: {
  t: OfflineManifestTranslator;
  held: Held;
  tenant: Tenant;
  selectedTripStorageRef: { current: SelectedTripStorageState };
  lastTripSyncRef: { current: TripSyncResult | null };
  tripPurgedRef: { current: boolean };
  reconcile: () => Promise<void>;
}) {
  const tripNoticeForEnvelope = useCallback(
    (saved: OfflineManifestEnvelope | null) => {
      if (!saved) return "";
      const verifiedSlug = verifiedTenantSlugRef.current;
      if (verifiedSlug && saved.snapshot.shop.slug !== verifiedSlug) return null;
      return tripNoteLossMessage(saved, t);
    },
    [t, verifiedTenantSlugRef],
  );
  useVerifiedTripStatus({
    tripId,
    envelope,
    verifiedTenantRevision,
    verifiedTenantSlugRef,
    lastTripSyncRef,
    tripPurgedRef,
    tripNoticeForEnvelope,
    setMessage,
    t,
  });

  const onEnvelope = useSelectedTripEnvelopeHandler({
    tripId,
    verifiedTenantSlugRef,
    dispatchSaved,
    setCheckpoint: setCheckpoint,
    tripNoticeForEnvelope,
    tripPurgedRef,
    setMessage,
    t,
  });
  const onReadStarted = useCallback(
    () => dispatchSaved({ type: "suppress-notes" }),
    [dispatchSaved],
  );
  useSelectedTripStorage({
    tripId,
    verifiedTenantRevision,
    tripPurgedRef,
    storageStateRef: selectedTripStorageRef,
    onEnvelope,
    onReadStarted,
    onOnline: reconcile,
    setMessage,
    t,
    dispatchReading,
    refreshDiscarded: refreshDiscarded,
  });
}

export function useSavedManifest(t: OfflineManifestTranslator) {
  const searchParams = useSearchParams();
  const held = useHeldManifests(t, searchParams);
  const { tripId, envelope, dispatchSaved, list, setList, setMessage, dispatchReading } = held;
  const lastTripSyncRef = useRef<TripSyncResult | null>(null);
  const selectedTripStorageRef = useRef<SelectedTripStorageState>(createSelectedTripStorageState());
  // A load finishing after a purge confirmed the copy gone is fenced, its note-loss message too.
  const { tripPurgedRef, onTripPurged } = useSelectedTripPurgeState(setMessage, dispatchReading);
  const copyCaveat = useCopyCaveat(searchParams);
  // A copy ages while the page sits open.
  const [, redrawAges] = useReducer((tick: number) => tick + 1, 0);
  useInterval(redrawAges, MINUTE_MS);

  const tenant = useVerifiedTenant();
  const { tenantSlugRef, verifiedTenantSlugRef, verifiedTenantRevision } = tenant;
  const tripInventoryReadyRef = useSelectedTripInventoryStatus({
    tripId,
    tenantSlugRef,
    verifiedTenantRevision,
    verifiedTenantSlugRef,
    lastTripSyncRef,
    setList,
    setMessage,
    t,
  });
  const { handleTenantChanged, onTenantVerified } = useTenantAnswers({
    t,
    held,
    tenant,
    selectedTripStorageRef,
    lastTripSyncRef,
    tripInventoryReadyRef,
  });

  // One sync at a time, at most one waiting, so repeated taps never POST the same events twice.
  const reconcile = useSerializedReconcile(
    useReconcileOnce({
      ...tenant,
      tripId,
      t,
      lastTripSyncRef,
      selectedTripStorageRef,
      listRef: held.listRef,
      handleTenantChanged,
      tripInventoryReadyRef,
      dispatchSaved,
      setMessage,
    }),
  );

  const onListPurged = useCallback(
    (saved: OfflineManifestEnvelope[], currentShopSlug: string) => {
      // Recompute after the purge re-read rather than keep a pre-purge notice.
      if (tenantSlugRef.current === currentShopSlug) {
        setMessage(initialListMessage(saved, t, currentShopSlug));
      }
    },
    [t, tenantSlugRef, setMessage],
  );
  useCrossShopPurge({
    tripId,
    tenantSlugRef,
    getTenantRound: tenant.getTenantRound,
    resolveTenant: tenant.resolveTenant,
    dispatchSaved,
    setList,
    onListPurged,
    onTenantVerified,
    onTripPurged,
    refreshDiscarded: held.refreshDiscarded,
    tenantChangeRevision: tenant.tenantChangeRevision,
  });

  useOpenTrip({
    t,
    held,
    tenant,
    selectedTripStorageRef,
    lastTripSyncRef,
    tripPurgedRef,
    reconcile,
  });
  useDeviceList({ t, held, tenant, tripPurgedRef, handleTenantChanged });

  const verifiedTenantSlug = verifiedTenantRevision > 0 ? verifiedTenantSlugRef.current : null;
  return {
    tripId,
    envelope,
    verifiedTenantSlug,
    foreignPendingChanges: foreignPendingTrip(list ?? [], envelope, verifiedTenantSlug),
    tripNoteLossMessage: selectedTripNoteLossMessage(envelope, verifiedTenantSlug, t),
    tenantChangePending: tenant.tenantChangePending,
    removedForOtherShop: held.removedForOtherShop,
    dispatchSaved,
    list,
    checkpoint: held.checkpoint,
    setCheckpoint: held.setCheckpoint,
    message: held.message,
    setMessage,
    storeRead: held.reading !== "unopened",
    storeReadFailed: held.reading === "failed",
    discarded: held.discarded,
    acknowledgeDiscarded: (visibleNotices: DiscardedOfflineRecord[]) =>
      acknowledgeDiscardedNotices(visibleNotices, held.setDiscarded),
    reconcile,
    ...copyCaveat,
    signedOut: tenant.signedOut,
    ...offlineReviewControls({
      resolveTenant: tenant.resolveTenant,
      getTenantRound: tenant.getTenantRound,
      verifiedTenantSlugRef,
      selectedTripStorageRef,
      tripId,
      dispatchSaved,
    }),
  };
}
