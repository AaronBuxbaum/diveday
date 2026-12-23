"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck";
import {
  DiscardedRecordsNotice,
  liveManifestHref,
  offlineTripView,
  SignInToSendNotice,
} from "@/features/boarding/manifest-deck";
import { selectOfflineRollCallDay } from "@/features/boarding/offline";
import { pendingOfflineEventCount } from "@/lib/boarding/offline-manifests";
import { translatorForThisDevice } from "./device-translator";
import { OfflineManifestList } from "./ManifestList";
import { offlineRecorders } from "./recorders";
import {
  OfflineManifestSkeleton,
  OfflineNoSavedTrip,
  OfflineOpeningScreen,
  OfflineTenantVerificationScreen,
} from "./ShellScreens";
import { OfflineTripScreen } from "./TripScreen";
import { useLiveAnswering } from "./use-live-return";
import { useSavedManifest } from "./use-saved-manifest";

const subscribeNever = () => () => {};

/**
 * Words only once the device's language is known: it comes from `navigator.language`, which the server
 * lacks, so the server and hydrating render draw the wordless skeleton to avoid a hydration mismatch.
 */
export function OfflineManifestView() {
  const onThisDevice = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  return onThisDevice ? <OfflineManifestScreen /> : <OfflineManifestSkeleton />;
}

// length-ok: over the limit when the rule was set
// state-ok: there when the rule was set
function OfflineManifestScreen() {
  // Memoized so `reconcile` and its effect stay stable; the device's language does not change mid-session.
  const { t, locale } = useMemo(() => translatorForThisDevice(), []);
  const shellVersionCopy = useMemo(
    () => ({
      staleBanner: t("shared.offlineManifest.shellVersion.staleBanner"),
      updateBanner: t("shared.offlineManifest.shellVersion.updateBanner"),
      refreshButton: t("shared.offlineManifest.shellVersion.refreshButton"),
    }),
    [t],
  );
  const {
    tripId,
    envelope,
    verifiedTenantSlug,
    foreignPendingChanges,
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
    reviewTenant,
    onReviewEnvelope,
  } = useSavedManifest(t);
  // A marker for `scripts/screenshot.mjs`: set once the store has been read.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (!storeRead) return;
    document.documentElement.dataset.offlineSettled = "";
    return () => {
      delete document.documentElement.dataset.offlineSettled;
    };
  }, [storeRead]);
  const [selectedDay, setSelectedDay] = useState<{ tripId: string; day: number } | null>(null);
  const [busyBooking, setBusyBooking] = useState<string | null>(null);
  const [busyChecklistItem, setBusyChecklistItem] = useState<string | null>(null);
  // Its own busy key: a counter tap must never appear to disable a roll-call row.
  const [busyArrival, setBusyArrival] = useState<string | null>(null);
  const [activeWrites, setActiveWrites] = useState(0);
  /**
   * What the crew is typing about an unaccounted person, keyed by subject; it rides the next queued result
   * (ADR 20260828-a-missing-diver-gets-a-sentence). Plain state: a reload loses it, as on the live manifest.
   */
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const visibleDiscarded = verifiedTenantSlug
    ? discarded.filter((discardedRecord) => discardedRecord.shopSlug === verifiedTenantSlug)
    : discarded;
  const waitingOnSignIn = signedOut
    ? (list ?? (envelope ? [envelope] : [])).reduce(
        (sum, saved) => sum + pendingOfflineEventCount(saved),
        0,
      )
    : 0;
  const deviceNotices = (
    <>
      <SignInToSendNotice t={t} pending={waitingOnSignIn} />
      <DiscardedRecordsNotice
        t={t}
        records={visibleDiscarded}
        onAcknowledge={() => acknowledgeDiscarded(visibleDiscarded)}
      />
    </>
  );
  // Offer the live manifest once it answers; never a swap: the captain chooses when to leave a count.
  const liveHref =
    servedWithoutAnswer && envelope && tripId
      ? liveManifestHref(envelope, tripId, checkpoint)
      : null;
  const liveAnswering = useLiveAnswering(liveHref);

  // Before the store has been read, independent of the URL: the cached shell is one document for all.
  if (!storeRead) {
    return <OfflineOpeningScreen t={t} message={message} />;
  }

  if (tenantChangePending) {
    // The quarantine status stays authoritative after the 409 until verification.
    return (
      <OfflineTenantVerificationScreen
        t={t}
        message={t("shared.offlineManifest.reconcile.tenantChanged")}
      />
    );
  }

  if (!tripId) {
    const visibleList =
      list && verifiedTenantSlug
        ? list.filter((saved) => saved.snapshot.shop.slug === verifiedTenantSlug)
        : list;
    return (
      <OfflineManifestList
        t={t}
        shellVersionCopy={shellVersionCopy}
        list={visibleList}
        message={message}
        foreignPendingChanges={foreignPendingChanges}
        discardNotice={deviceNotices}
        readFailed={storeReadFailed}
        fallback={fallback}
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
        removedForOtherShop={foreignTrip || removedForOtherShop}
        readFailed={storeReadFailed}
        foreignPendingChanges={foreignPendingChanges}
        discardNotice={foreignTrip ? null : deviceNotices}
      />
    );
  }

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
  if (!view) return null;
  const { record, recordChecklistCheck, recordArrival } = offlineRecorders({
    t,
    tripId,
    envelope: displayEnvelope,
    checkpoint,
    expired: view.expired,
    noteDrafts,
    setNoteDrafts,
    setBusyBooking,
    setBusyChecklistItem,
    setBusyArrival,
    setActiveWrites,
    dispatchSaved,
    setMessage,
    reconcile,
  });

  const controls: OfflineTripControls = {
    t,
    locale,
    message,
    servedWithoutAnswer,
    copyCaveat,
    // A pending or in-flight write may not be reflected on the live list yet.
    // A note draft exists only in memory and would be lost on navigation.
    liveOffer:
      liveAnswering &&
      liveHref &&
      pendingOfflineEventCount(envelope) === 0 &&
      activeWrites === 0 &&
      !Object.values(noteDrafts).some((note) => note.length > 0)
        ? liveHref
        : null,
    setCheckpoint,
    selectedMeetingDay: displayEnvelope.snapshot.selectedRollCallMeetingDay ?? 0,
    setMeetingDay: (day) => {
      setSelectedDay({ tripId, day });
      void selectOfflineRollCallDay(tripId, day)
        .then((next) => dispatchSaved({ type: "loaded", envelope: next }))
        .catch(() => setMessage(t("shared.offlineManifest.single.record.genericError")));
    },
    busyBooking,
    busyChecklistItem,
    busyArrival,
    noteDrafts,
    setNoteDrafts,
    record,
    recordChecklistCheck,
    recordArrival,
    reviewTenant,
    onReviewEnvelope,
  };
  return (
    <OfflineTripScreen
      view={view}
      controls={controls}
      tripId={tripId}
      foreignPendingChanges={foreignPendingChanges}
      noteLossMessage={tripNoteLossMessage}
      shellVersionCopy={shellVersionCopy}
      discardNotice={deviceNotices}
      reconcile={reconcile}
    />
  );
}
