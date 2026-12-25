"use client";

import { useMemo, useReducer, useState } from "react";
import { useDocumentFlag } from "@/components/use-document-flag";
import { useHydrated } from "@/components/use-hydrated";
import { usePageAnswering } from "@/components/use-page-answering";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck";
import {
  DiscardedRecordsNotice,
  liveManifestHref,
  offlineTripView,
  SignInToSendNotice,
} from "@/features/boarding/manifest-deck";
import { selectOfflineRollCallDay } from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import {
  type OfflineManifestEnvelope,
  pendingOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { translatorForThisDevice } from "./device-translator";
import { deviceWritesReducer, NO_DEVICE_WRITES } from "./device-writes";
import { OfflineManifestList } from "./ManifestList";
import { offlineRecorders } from "./recorders";
import {
  OfflineManifestSkeleton,
  OfflineNoSavedTrip,
  OfflineOpeningScreen,
  OfflineTenantVerificationScreen,
} from "./ShellScreens";
import { OfflineTripScreen } from "./TripScreen";
import { useSavedManifest } from "./use-saved-manifest";

/**
 * Words only once the device's language is known: it comes from `navigator.language`, which the server
 * lacks, so the server and hydrating render draw the wordless skeleton to avoid a hydration mismatch.
 */
export function OfflineManifestView() {
  return useHydrated() ? <OfflineManifestScreen /> : <OfflineManifestSkeleton />;
}

type SavedManifest = ReturnType<typeof useSavedManifest>;

function useTripWork() {
  const [selectedDay, setSelectedDay] = useState<{ tripId: string; day: number } | null>(null);
  const [writes, dispatchWrites] = useReducer(deviceWritesReducer, NO_DEVICE_WRITES);
  /**
   * What the crew is typing about an unaccounted person, keyed by subject; it rides the next queued result
   * (ADR 20260828-a-missing-diver-gets-a-sentence). Plain state: a reload loses it, as on the live manifest.
   */
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  return { selectedDay, setSelectedDay, writes, dispatchWrites, noteDrafts, setNoteDrafts };
}

function DeviceNotices({ t, saved }: { t: OfflineManifestTranslator; saved: SavedManifest }) {
  const { envelope, list, discarded, acknowledgeDiscarded, signedOut, verifiedTenantSlug } = saved;
  const visibleDiscarded = verifiedTenantSlug
    ? discarded.filter((discardedRecord) => discardedRecord.shopSlug === verifiedTenantSlug)
    : discarded;
  const waitingOnSignIn = signedOut
    ? (list ?? (envelope ? [envelope] : [])).reduce(
        (sum, copy) => sum + pendingOfflineEventCount(copy),
        0,
      )
    : 0;
  return (
    <>
      <SignInToSendNotice t={t} pending={waitingOnSignIn} />
      <DiscardedRecordsNotice
        t={t}
        records={visibleDiscarded}
        onAcknowledge={() => acknowledgeDiscarded(visibleDiscarded)}
      />
    </>
  );
}

function OfflineManifestScreen() {
  // Memoized so `reconcile` and its effect stay stable; the device's language does not change mid-session.
  const { t, locale } = useMemo(() => translatorForThisDevice(), []);
  const saved = useSavedManifest(t);
  const work = useTripWork();
  const { tripId, envelope, verifiedTenantSlug, message, foreignPendingChanges } = saved;
  // A marker for `scripts/screenshot.mjs`: set once the store has been read.
  useDocumentFlag("offlineSettled", saved.storeRead);
  // Offer the live manifest once it answers; never a swap: the captain chooses when to leave a count.
  const liveHref =
    saved.servedWithoutAnswer && envelope && tripId
      ? liveManifestHref(envelope, tripId, saved.checkpoint)
      : null;
  const liveAnswering = usePageAnswering(liveHref);

  // Before the store has been read, independent of the URL: the cached shell is one document for all.
  if (!saved.storeRead) {
    return <OfflineOpeningScreen t={t} message={message} />;
  }

  if (saved.tenantChangePending) {
    // The quarantine status stays authoritative after the 409 until verification.
    return (
      <OfflineTenantVerificationScreen
        t={t}
        message={t("shared.offlineManifest.reconcile.tenantChanged")}
      />
    );
  }

  const deviceNotices = <DeviceNotices t={t} saved={saved} />;
  if (!tripId) {
    return (
      <OfflineManifestList
        t={t}
        list={
          saved.list && verifiedTenantSlug
            ? saved.list.filter((copy) => copy.snapshot.shop.slug === verifiedTenantSlug)
            : saved.list
        }
        message={message}
        foreignPendingChanges={foreignPendingChanges}
        discardNotice={deviceNotices}
        readFailed={saved.storeReadFailed}
        fallback={saved.fallback}
      />
    );
  }

  // Null both before load and once the copy is gone; `savedCopyReducer` makes deletion final, so no
  // roster reaches the screen after its record is deleted.
  const foreignTrip =
    verifiedTenantSlug !== null &&
    envelope !== null &&
    envelope.snapshot.shop.slug !== verifiedTenantSlug;
  if (!envelope || foreignTrip) {
    return (
      <OfflineNoSavedTrip
        t={t}
        message={message}
        removedForOtherShop={foreignTrip || saved.removedForOtherShop}
        readFailed={saved.storeReadFailed}
        foreignPendingChanges={foreignPendingChanges}
        discardNotice={foreignTrip ? null : deviceNotices}
      />
    );
  }

  const { view, controls } = openTrip({
    t,
    locale,
    saved,
    envelope,
    work,
    answeringHref: liveAnswering ? liveHref : null,
  });
  return (
    <OfflineTripScreen
      view={view}
      controls={controls}
      tripId={tripId}
      foreignPendingChanges={foreignPendingChanges}
      noteLossMessage={saved.tripNoteLossMessage}
      discardNotice={deviceNotices}
      reconcile={saved.reconcile}
    />
  );
}

function openTrip({
  t,
  locale,
  saved,
  envelope,
  work,
  answeringHref,
}: ReturnType<typeof translatorForThisDevice> & {
  saved: SavedManifest;
  envelope: OfflineManifestEnvelope;
  work: ReturnType<typeof useTripWork>;
  answeringHref: string | null;
}) {
  const { tripId, checkpoint, dispatchSaved, setMessage, reconcile } = saved;
  const { selectedDay, setSelectedDay, writes, dispatchWrites, noteDrafts, setNoteDrafts } = work;
  const displayEnvelope = {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      selectedRollCallMeetingDay:
        selectedDay?.tripId === tripId
          ? selectedDay.day
          : (envelope.selectedRollCallMeetingDay ?? envelope.snapshot.rollCallMeetingDay),
    },
  };
  const view = offlineTripView(displayEnvelope, checkpoint);
  // A pending or in-flight write may not be reflected on the live list yet.
  // A note draft exists only in memory and would be lost on navigation.
  const nothingToLose =
    pendingOfflineEventCount(envelope) === 0 &&
    writes.active === 0 &&
    !Object.values(noteDrafts).some((note) => note.length > 0);
  const controls: OfflineTripControls = {
    t,
    locale,
    message: saved.message,
    servedWithoutAnswer: saved.servedWithoutAnswer,
    copyCaveat: saved.copyCaveat,
    liveOffer: nothingToLose ? answeringHref : null,
    setCheckpoint: saved.setCheckpoint,
    selectedMeetingDay: displayEnvelope.snapshot.selectedRollCallMeetingDay ?? 0,
    setMeetingDay: (day) => {
      setSelectedDay({ tripId, day });
      void selectOfflineRollCallDay(tripId, day)
        .then((next) => dispatchSaved({ type: "loaded", envelope: next }))
        .catch(() => setMessage(t("shared.offlineManifest.single.record.genericError")));
    },
    busyBooking: writes.busy.booking,
    busyChecklistItem: writes.busy.checklistItem,
    busyArrival: writes.busy.arrival,
    noteDrafts,
    setNoteDrafts,
    ...offlineRecorders({
      t,
      tripId,
      envelope: displayEnvelope,
      checkpoint,
      expired: view.expired,
      noteDrafts,
      setNoteDrafts,
      dispatchWrites,
      dispatchSaved,
      setMessage,
      reconcile,
    }),
    reviewTenant: saved.reviewTenant,
    onReviewEnvelope: saved.onReviewEnvelope,
  };
  return { view, controls };
}
