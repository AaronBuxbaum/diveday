import { useSearchParams } from "next/navigation";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  acknowledgeDiscardedOfflineRecords,
  type DiscardedOfflineRecord,
  listOfflineManifests,
  loadOfflineManifest,
  readDiscardedOfflineRecords,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { OfflineChecklistEvent, OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import {
  type OfflineManifestEnvelope,
  pendingOfflineEventCount,
  rejectedOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { offlineReviewControls, useCopyCaveat, useFreshnessTick } from "./review-controls";
import { type SavedCopyAction, savedCopyReducer } from "./saved-copy";
import { useSelectedTripEnvelopeHandler } from "./selected-trip-envelope";
import { initialTripStatusMessage } from "./trip-status";
import { useCrossShopPurge } from "./use-cross-shop-purge";
import { useOfflineTenant } from "./use-offline-tenant";
import {
  foreignPendingTrip,
  hasForeignPendingManifestChanges,
  useSavedManifestList,
  useTripPendingManifestInventory,
} from "./use-saved-manifest-list";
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

function describeDiscardedNoteEvent(
  event: OfflineRollCallEvent | OfflineChecklistEvent,
  t: OfflineManifestTranslator,
  includeTripReference = false,
) {
  const isChecklist = "checklistItemId" in event;
  const subjectId = isChecklist
    ? event.checklistItemId
    : (event.bookingId ?? event.crewPersonId ?? "unknown");
  const subject = isChecklist
    ? t("shared.offlineManifest.reconcile.noteChecklistReference", {
        reference: subjectId.slice(-8),
      })
    : event.bookingId
      ? t("shared.offlineManifest.reconcile.noteDiverReference", {
          reference: subjectId.slice(-8),
        })
      : t("shared.offlineManifest.reconcile.noteCrewReference", {
          reference: subjectId.slice(-8),
        });
  const checkpoint =
    "checkpoint" in event
      ? event.checkpoint === "departure"
        ? t("shared.rollCallCheckpoint.departure")
        : t("shared.rollCallCheckpoint.afterDive", {
            n: Number(event.checkpoint.slice("after_dive_".length)),
          })
      : t("shared.offlineManifest.reconcile.checklistLocation");
  const result = t(
    event.syncStatus === "rejected"
      ? "shared.offlineManifest.reconcile.noteMarkNeedsReview"
      : "shared.offlineManifest.reconcile.noteMarkKept",
  );
  const entry = t("shared.offlineManifest.reconcile.noteEntry", { subject, checkpoint, result });
  return includeTripReference
    ? t("shared.offlineManifest.reconcile.noteEntryWithTrip", {
        trip: t("shared.offlineManifest.reconcile.noteTripReference", {
          reference: event.tripId.slice(-8),
        }),
        entry,
      })
    : entry;
}

function discardedNoteMessage(
  events: readonly (OfflineRollCallEvent | OfflineChecklistEvent)[],
  t: OfflineManifestTranslator,
  includeTripReference = false,
) {
  const removed = events.filter((event) => event.noteDisposition !== undefined);
  if (!removed.length) return "";
  return [
    t(
      includeTripReference
        ? "shared.offlineManifest.reconcile.noteRemovedList"
        : "shared.offlineManifest.reconcile.noteRemoved",
    ),
    ...removed.map((event) => describeDiscardedNoteEvent(event, t, includeTripReference)),
  ].join("\n");
}

function selectedTripNoteLossMessage(
  envelope: OfflineManifestEnvelope | null,
  currentShopSlug: string | null,
  t: OfflineManifestTranslator,
) {
  return envelope && (!currentShopSlug || envelope.snapshot.shop.slug === currentShopSlug)
    ? discardedNoteMessage([...envelope.events, ...envelope.checklistEvents], t)
    : "";
}

function listNoteLossMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string | null,
) {
  // Offline the server cannot verify the shop: policy accepts non-name, non-note references until a
  // verified tenant scopes them.
  const scopedEnvelopes = currentShopSlug
    ? envelopes.filter((saved) => saved.snapshot.shop.slug === currentShopSlug)
    : envelopes;
  const events = scopedEnvelopes.flatMap((saved) => [...saved.events, ...saved.checklistEvents]);
  return discardedNoteMessage(events, t, true);
}

function isShopChangedError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "code" in error && error.code === "shop_changed"
  );
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : null;
}

function offlineSyncErrorMessage(error: unknown, t: OfflineManifestTranslator): string {
  return errorCode(error) === "sync_paused"
    ? t("shared.offlineManifest.reconcile.syncPaused")
    : t("shared.offlineManifest.reconcile.reachError");
}

function initialListMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string | null = null,
) {
  const visibleEnvelopes = currentShopSlug
    ? envelopes.filter((saved) => saved.snapshot.shop.slug === currentShopSlug)
    : envelopes;
  return [
    ...(visibleEnvelopes.length > 0
      ? [t("shared.offlineManifest.reconcile.savedCount", { count: visibleEnvelopes.length })]
      : []),
    listNoteLossMessage(visibleEnvelopes, t, currentShopSlug),
  ]
    .filter(Boolean)
    .join("\n");
}

function reconciledListMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string,
) {
  const authorized = envelopes.filter(
    (envelope) => envelope.snapshot.shop.slug === currentShopSlug,
  );
  const rejected = authorized.reduce(
    (sum, envelope) => sum + rejectedOfflineEventCount(envelope),
    0,
  );
  const pending = authorized.reduce((sum, envelope) => sum + pendingOfflineEventCount(envelope), 0);
  const foreignPending = hasForeignPendingManifestChanges(envelopes, currentShopSlug);
  const noteLoss = listNoteLossMessage(authorized, t, currentShopSlug);
  const syncMessage =
    rejected > 0
      ? t("shared.offlineManifest.reconcile.listPendingRejected", { count: rejected })
      : pending > 0
        ? t("shared.offlineManifest.reconcile.pendingWaiting", { count: pending })
        : noteLoss || foreignPending
          ? ""
          : t("shared.offlineManifest.reconcile.listAllCaughtUp");
  return [syncMessage, noteLoss].filter(Boolean).join("\n");
}

function reconciledTripMessage(
  envelope: OfflineManifestEnvelope,
  t: OfflineManifestTranslator,
  foreignPending: boolean,
  additionalPending = 0,
) {
  const rejected = rejectedOfflineEventCount(envelope);
  const pending = Math.max(pendingOfflineEventCount(envelope), additionalPending);
  const noteMessage = discardedNoteMessage([...envelope.events, ...envelope.checklistEvents], t);
  return [
    ...(rejected > 0
      ? [t("shared.offlineManifest.reconcile.pendingRejectedSingle", { count: rejected })]
      : pending > 0
        ? [t("shared.offlineManifest.reconcile.pendingWaiting", { count: pending })]
        : foreignPending || noteMessage
          ? []
          : [t("shared.offlineManifest.reconcile.allCaughtUp")]),
  ]
    .filter(Boolean)
    .join(" ");
}

type TripSyncResult = {
  tripId: string;
  shopSlug: string;
  envelope: OfflineManifestEnvelope;
};

function isSelectedTripSynced(
  result: TripSyncResult | null,
  tripId: string,
  shopSlug: string | null,
) {
  return result?.tripId === tripId && result.shopSlug === shopSlug;
}

function selectedTripInitialStatus(
  tripId: string,
  envelope: OfflineManifestEnvelope | null,
  verifiedRevision: number,
  tripPurged: boolean,
  lastSync: TripSyncResult | null,
  verifiedSlug: string | null,
  tripNoticeForEnvelope: (saved: OfflineManifestEnvelope) => string | null,
  t: OfflineManifestTranslator,
): string | null {
  if (!tripId || !envelope || verifiedRevision === 0 || tripPurged) return null;
  if (isSelectedTripSynced(lastSync, tripId, verifiedSlug)) return null;
  return initialTripStatusMessage(tripNoticeForEnvelope(envelope), true, t);
}

function useDiscardedRefresh(setDiscarded: Dispatch<SetStateAction<DiscardedOfflineRecord[]>>) {
  return useCallback(() => {
    void readDiscardedOfflineRecords()
      .then(setDiscarded)
      // Best-effort: both branches below already report unreadable storage.
      .catch(() => {});
  }, [setDiscarded]);
}

function useManifestStatusMessages(
  t: OfflineManifestTranslator,
  verifiedTenantSlugRef: RefObject<string | null>,
) {
  const initialMessageForList = useCallback(
    (saved: OfflineManifestEnvelope[]) =>
      initialListMessage(saved, t, verifiedTenantSlugRef.current),
    [t, verifiedTenantSlugRef],
  );
  const initialMessageForShop = useCallback(
    (saved: OfflineManifestEnvelope[], slug: string) => initialListMessage(saved, t, slug),
    [t],
  );
  const reconciledMessageForShop = useCallback(
    (saved: OfflineManifestEnvelope[], slug: string) => reconciledListMessage(saved, t, slug),
    [t],
  );
  return { initialMessageForList, initialMessageForShop, reconciledMessageForShop };
}

function pendingEventsNotSettledIn(
  synced: OfflineManifestEnvelope,
  inventory: readonly OfflineManifestEnvelope[],
  shopSlug: string,
): number {
  const current = inventory.find(
    (envelope) =>
      envelope.snapshot.shop.slug === shopSlug &&
      envelope.snapshot.manifests[0]?.trip.id === synced.snapshot.manifests[0]?.trip.id,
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

function useSelectedTripInventoryStatus({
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

function selectedTripInventoryIsReady(inventoryReadyRef: { current: boolean }) {
  return inventoryReadyRef.current;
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

function useOnTenantVerified({
  envelopeRef,
  t,
  tripId,
  tripNoticeForEnvelope,
  setTenantChangePending,
  verifiedTenantSlugRef,
  setMessage,
  initialMessageForList,
  listRef,
  setVerifiedTenantRevision,
}: {
  envelopeRef: RefObject<OfflineManifestEnvelope | null>;
  t: OfflineManifestTranslator;
  tripId: string;
  tripNoticeForEnvelope: (saved: OfflineManifestEnvelope | null) => string | null;
  setTenantChangePending: Dispatch<SetStateAction<boolean>>;
  verifiedTenantSlugRef: RefObject<string | null>;
  setMessage: Dispatch<SetStateAction<string>>;
  initialMessageForList: (saved: OfflineManifestEnvelope[]) => string;
  listRef: RefObject<OfflineManifestEnvelope[] | null>;
  setVerifiedTenantRevision: Dispatch<SetStateAction<number>>;
}) {
  return useCallback(
    (currentShopSlug: string) => {
      setTenantChangePending(false);
      verifiedTenantSlugRef.current = currentShopSlug;
      if (tripId) {
        const envelope = envelopeRef.current;
        const visibleEnvelope = envelope?.snapshot.shop.slug === currentShopSlug ? envelope : null;
        const noteMessage = tripNoticeForEnvelope(visibleEnvelope);
        setMessage(
          noteMessage === null || noteMessage.length > 0
            ? ""
            : visibleEnvelope
              ? t("shared.offlineManifest.reconcile.ready")
              : "",
        );
      } else {
        setMessage(initialMessageForList(listRef.current ?? []));
      }
      setVerifiedTenantRevision((revision) => revision + 1);
    },
    [
      envelopeRef,
      t,
      tripId,
      tripNoticeForEnvelope,
      setTenantChangePending,
      verifiedTenantSlugRef,
      setMessage,
      initialMessageForList,
      listRef,
      setVerifiedTenantRevision,
    ],
  );
}

function useReconcileOnce({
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
      if (discardedNoteMessage([...held.events, ...held.checklistEvents], t)) setMessage("");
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
      setMessage(
        reconciledTripMessage(
          next,
          t,
          foreignPending || !selectedTripInventoryIsReady(tripInventoryReadyRef),
        ),
      );
    } catch (error) {
      if (isShopChangedError(error)) {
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

function namesCheckpoint(value: string): value is RollCallCheckpoint {
  return /^(departure|after_dive_\d+)$/.test(value);
}

// length-ok: over the limit when the rule was set
// state-ok: there when the rule was set
export function useSavedManifest(t: OfflineManifestTranslator) {
  const searchParams = useSearchParams();
  const tripId = useMemo(() => searchParams.get("trip") ?? "", [searchParams]);
  const [{ envelope, removedForOtherShop }, dispatchSaved] = useReducer(
    savedCopyReducer,
    EMPTY_SAVED_COPY,
  );
  const envelopeRef = useRef(envelope);
  envelopeRef.current = envelope;
  const [list, setList] = useState<OfflineManifestEnvelope[] | null>(null);
  const listRef = useRef<OfflineManifestEnvelope[] | null>(null);
  listRef.current = list;
  // A snapshot's shop slug is for display, never proof of the signed-in tenant.
  const verifiedTenantSlugRef = useRef<string | null>(null);
  const [verifiedTenantRevision, setVerifiedTenantRevision] = useState(0);
  const lastTripSyncRef = useRef<TripSyncResult | null>(null);
  const selectedTripStorageRef = useRef<SelectedTripStorageState>(createSelectedTripStorageState());
  const [tenantChangePending, setTenantChangePending] = useState(false);
  const [tenantChangeRevision, setTenantChangeRevision] = useState(0);
  // A failed reload carries its checkpoint through the redirect (manifest-sw.js). Only the shape is
  // checked here; a checkpoint the trip lacks is caught once the envelope loads, or roll call would record
  // against a checkpoint not on screen.
  const [checkpoint, setCheckpoint] = useState<RollCallCheckpoint>(() => {
    const requested = searchParams.get("checkpoint");
    return requested && namesCheckpoint(requested) ? requested : "departure";
  });
  const [message, setMessage] = useState(t("shared.offlineManifest.loadingMessage"));
  // False until storage has been read: no branch may claim "nothing saved" before looking, and the server
  // render (which can never set this) is the one neutral view the worker's cached shell replays for every
  // URL, so hydration always matches.
  const [storeRead, setStoreRead] = useState(false);
  // A copy may exist and failed to open: never "nothing saved".
  const [storeReadFailed, setStoreReadFailed] = useState(false);
  /**
   * Unsynced roll call discarded at the retention ceiling, read from storage: the delete usually happens
   * where there is no screen.
   */
  const [discarded, setDiscarded] = useState<DiscardedOfflineRecord[]>([]);
  // A load finishing after a purge confirmed the copy gone is fenced, its note-loss message too.
  const { tripPurgedRef, onTripPurged } = useSelectedTripPurgeState(
    setMessage,
    setStoreRead,
    setStoreReadFailed,
  );
  const { fallback, servedWithoutAnswer, copyCaveat } = useCopyCaveat(searchParams);
  useFreshnessTick();

  const {
    tenantSlugRef,
    getTenantRound,
    resolveTenant,
    invalidateTenantLookup,
    signedOut,
    signedOutRef,
    noteSignedOut,
  } = useOfflineTenant();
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

  const handleTenantChanged = useCallback(() => {
    // A 409 says the tenant verified at sync start is no longer current: hide its roster and controls, keep
    // its encrypted events, and force a fresh identity lookup.
    invalidateTenantLookup();
    selectedTripStorageRef.current.changeRevision += 1;
    selectedTripStorageRef.current.readRequest += 1;
    tripInventoryReadyRef.current = false;
    verifiedTenantSlugRef.current = null;
    lastTripSyncRef.current = null;
    setTenantChangePending(true);
    setMessage(t("shared.offlineManifest.reconcile.tenantChanged"));
    dispatchSaved({ type: "tenant-changed" });
    setList(null);
    setTenantChangeRevision((revision) => revision + 1);
  }, [t, invalidateTenantLookup, tripInventoryReadyRef]);

  const verifyAgain = useCallback(() => setTenantChangeRevision((revision) => revision + 1), []);
  const { onRoundSuperseded, onRoundLanded } = useSupersededRound({
    tenantSlugRef,
    getTenantRound,
    invalidateTenantLookup,
    verifyAgain,
  });

  const tripNoticeForEnvelope = useCallback(
    (saved: OfflineManifestEnvelope | null) => {
      if (!saved) return "";
      const verifiedSlug = verifiedTenantSlugRef.current;
      if (verifiedSlug && saved.snapshot.shop.slug !== verifiedSlug) return null;
      return discardedNoteMessage([...saved.events, ...saved.checklistEvents], t);
    },
    [t],
  );

  const { initialMessageForList, initialMessageForShop, reconciledMessageForShop } =
    useManifestStatusMessages(t, verifiedTenantSlugRef);

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const status = selectedTripInitialStatus(
      tripId,
      envelopeRef.current,
      verifiedTenantRevision,
      tripPurgedRef.current,
      lastTripSyncRef.current,
      verifiedTenantSlugRef.current,
      tripNoticeForEnvelope,
      t,
    );
    if (status === null) return;
    setMessage(status);
  }, [tripId, verifiedTenantRevision, tripNoticeForEnvelope, t, tripPurgedRef]);

  const refreshDiscarded = useDiscardedRefresh(setDiscarded);

  const reconcileOnce = useReconcileOnce({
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
  });

  // One sync at a time, at most one waiting, so repeated taps never POST the same events twice.
  const reconcile = useSerializedReconcile(reconcileOnce);

  const reconcileList = useSavedManifestList({
    tenantSlugRef,
    getTenantRound,
    initialListMessage: initialMessageForShop,
    reconciledListMessage: reconciledMessageForShop,
    syncPausedMessage: t("shared.offlineManifest.reconcile.syncPaused"),
    setList,
    setMessage,
    handleTenantChanged,
    onRoundSuperseded,
    onRoundLanded,
  });

  const onListPurged = useCallback(
    (saved: OfflineManifestEnvelope[], currentShopSlug: string) => {
      // Recompute after the purge re-read rather than keep a pre-purge notice.
      if (tenantSlugRef.current === currentShopSlug) {
        setMessage(initialListMessage(saved, t, currentShopSlug));
      }
    },
    [t, tenantSlugRef],
  );

  const onTripEnvelopeLoaded = useSelectedTripEnvelopeHandler({
    tripId,
    verifiedTenantSlugRef,
    dispatchSaved,
    setCheckpoint,
    tripNoticeForEnvelope,
    tripPurgedRef,
    setMessage,
    t,
  });
  const onTripStorageReadStarted = useCallback(() => dispatchSaved({ type: "suppress-notes" }), []);
  const onTenantVerified = useOnTenantVerified({
    envelopeRef,
    t,
    tripId,
    tripNoticeForEnvelope,
    setTenantChangePending,
    verifiedTenantSlugRef,
    setMessage,
    initialMessageForList,
    listRef,
    setVerifiedTenantRevision,
  });

  useCrossShopPurge({
    tripId,
    tenantSlugRef,
    getTenantRound,
    resolveTenant,
    dispatchSaved,
    setList,
    onListPurged,
    onTenantVerified,
    onTripPurged,
    refreshDiscarded,
    tenantChangeRevision,
  });

  useSelectedTripStorage({
    tripId,
    verifiedTenantRevision,
    tripPurgedRef,
    storageStateRef: selectedTripStorageRef,
    onEnvelope: onTripEnvelopeLoaded,
    onReadStarted: onTripStorageReadStarted,
    onOnline: reconcile,
    setMessage,
    t,
    setStoreRead,
    setStoreReadFailed,
    refreshDiscarded,
  });

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (tripId) return;
    if (verifiedTenantRevision > 0) setStoreReadFailed(false);
    tripPurgedRef.current = false;
    // No trip requested: the shell landing page lists what this device has
    // (ADR 20260726-shopwide-offline-manifest-priming).
    const showList = (saved: OfflineManifestEnvelope[]) => {
      setList(saved);
      // The empty page's heading already says it.
      setMessage(initialMessageForList(saved));
    };

    const refreshList = () =>
      listOfflineManifests()
        .then(async (saved) => {
          // Paint from storage alone, before anything touches the network.
          showList(saved);
          setStoreReadFailed(false);
          setStoreRead(true);
          void reconcileList(saved, await resolveTenant());
        })
        .catch(() => {
          setStoreReadFailed(true);
          setMessage(t("shared.offlineManifest.reconcile.listLoadError"));
        })
        // Settled either way: storage that cannot open has still been looked at.
        .finally(() => {
          setStoreRead(true);
          // The read decrypts every record, so the retention ceiling can fire here too.
          refreshDiscarded();
        });
    void refreshList();
    window.addEventListener("online", refreshList);
    return () => window.removeEventListener("online", refreshList);
  }, [
    reconcileList,
    refreshDiscarded,
    resolveTenant,
    tripId,
    t,
    verifiedTenantRevision,
    initialMessageForList,
    tripPurgedRef,
  ]);

  const acknowledgeDiscarded = (visibleNotices: DiscardedOfflineRecord[]) =>
    acknowledgeDiscardedNotices(visibleNotices, setDiscarded);

  const verifiedTenantSlug = verifiedTenantRevision > 0 ? verifiedTenantSlugRef.current : null;
  const tripNoteLossMessage = selectedTripNoteLossMessage(envelope, verifiedTenantSlug, t);

  return {
    tripId,
    envelope,
    verifiedTenantSlug,
    foreignPendingChanges: foreignPendingTrip(list ?? [], envelope, verifiedTenantSlug),
    tripNoteLossMessage,
    tenantChangePending,
    removedForOtherShop,
    dispatchSaved,
    list,
    checkpoint,
    setCheckpoint,
    message,
    setMessage,
    storeRead,
    storeReadFailed,
    discarded,
    acknowledgeDiscarded,
    reconcile,
    fallback,
    servedWithoutAnswer,
    copyCaveat,
    signedOut,
    ...offlineReviewControls({
      resolveTenant,
      getTenantRound,
      verifiedTenantSlugRef,
      selectedTripStorageRef,
      tripId,
      dispatchSaved,
    }),
  };
}
