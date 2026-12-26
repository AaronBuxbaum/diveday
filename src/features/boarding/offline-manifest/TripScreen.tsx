import { type ReactNode, useCallback, useState } from "react";
import { BoatSafetyNotices } from "@/components/BoatSafetyNotices";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenNotPrinted } from "@/components/paper/ScreenNotPrinted";
import { RollCallTouchCue } from "@/components/RollCallTouchCue";
import { SkipLink } from "@/components/SkipLink";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import type { OfflineTripControls, OfflineTripView } from "@/features/boarding/manifest-deck";
import {
  DeckRollCall,
  hasRollCallConflict,
  OFFLINE_NOTICE_CLASS,
  OfflineDeckSafety,
  RollCallConflicts,
  StatusMessage,
} from "@/features/boarding/manifest-deck";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { OfflineArrivalRefusals } from "./ArrivalRefusals";
import { OfflineChecklist, OfflineSnags } from "./Checklist";
import { OfflineCheckpointNav } from "./CheckpointNav";
import { OfflineCounter } from "./Counter";
import { OfflineEmergencyReference } from "./EmergencyReference";
import { OfflineManifestSheet } from "./ManifestSheet";
import { MissingRollCallRefusals } from "./MissingRollCallRefusals";
import { OfflineShellVersionBanner } from "./OfflineShellVersionBanner";
import { OfflineTripFoot } from "./TripFoot";
import { OfflineTripHeader } from "./TripHeader";

function OfflineCrewAttention({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { t } = controls;
  const reason = view.completeness.crewReason;
  return (
    <>
      {view.crewMissing ? (
        <p className="font-semibold text-danger">
          {t("shared.offlineManifest.single.crewNotBackAboard", {
            count: view.crewCounts.crewNotBackAboard,
          })}
        </p>
      ) : reason === "crew_none_assigned" || reason === "crew_none_aboard" ? (
        <p className="font-semibold text-danger">
          {t(
            reason === "crew_none_assigned"
              ? "shared.offlineManifest.single.crewNoneAssigned"
              : "shared.offlineManifest.single.crewNoneAboard",
          )}
        </p>
      ) : null}
    </>
  );
}

function TripAttention({
  view,
  controls,
  priorMissing,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  priorMissing: boolean;
}) {
  return (
    <>
      {view.overTotalPersons || priorMissing ? (
        <OfflineDeckSafety view={view} controls={controls} />
      ) : null}
      <OfflineCrewAttention view={view} controls={controls} />
      <RollCallConflicts view={view} controls={controls} />
      <MissingRollCallRefusals view={view} controls={controls} />
    </>
  );
}

function MeetingDayField({
  view,
  controls,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { t } = controls;
  const { rollCallMeetingDays, shop } = view.envelope.snapshot;
  if (!rollCallMeetingDays || rollCallMeetingDays.length <= 1) return null;
  return (
    <Field label={t("manifest.conflicts.meetingDay")} htmlFor="offline-meeting-day">
      <Select
        id="offline-meeting-day"
        className={controlClass}
        value={controls.selectedMeetingDay}
        onChange={(event) => controls.setMeetingDay?.(Number(event.target.value))}
      >
        {rollCallMeetingDays.map((day, index) => (
          <option key={day.startsAt} value={index}>
            {cachedFormatter("date", Intl.DateTimeFormat, controls.locale, {
              dateStyle: "full",
              timeZone: shop.timezone,
            }).format(new Date(day.startsAt))}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function TripDetails({
  view,
  controls,
  tripId,
  noteLossMessage,
  onPaper,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  tripId: string;
  noteLossMessage: string;
  onPaper: () => void;
}) {
  const { envelope } = view;
  const { t } = controls;
  return (
    <>
      <OfflineTripHeader view={view} controls={controls} />
      <MeetingDayField view={view} controls={controls} />
      {noteLossMessage ? (
        <p
          className={`${OFFLINE_NOTICE_CLASS} mt-3 border-warning/40 bg-warning/10 text-pretty`}
          role="status"
          aria-live="polite"
        >
          <StatusMessage message={noteLossMessage} />
        </p>
      ) : null}
      <a
        href="#offline-roll-call-context"
        className={buttonClass({ variant: "link", flush: true, className: "mt-2" })}
      >
        {t("shared.offlineManifest.single.rollCallJump")}
      </a>
      {view.expired ? null : (
        <p className="mt-2">
          <TapButton
            onClick={onPaper}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("shared.offlineManifest.sheet.door")}
          </TapButton>
        </p>
      )}

      {/* Above the roster: the numbers reached for while somebody is bent. Rides in the snapshot. */}
      <section id="offline-emergency-reference" tabIndex={-1} className="scroll-mt-24">
        <OfflineEmergencyReference
          t={t}
          className="mt-6"
          reference={envelope.snapshot.shop.emergencyReference}
        />
      </section>

      {/* Opt-in by presence; above the checkpoint switcher because the check happens once. */}
      {/* Words, not codes: nothing here can word them. */}
      {envelope.snapshot.boatSafety ? (
        <BoatSafetyNotices className="mt-6" {...envelope.snapshot.boatSafety} />
      ) : null}
      <OfflineSnags view={view} />
      <OfflineChecklist view={view} controls={controls} />

      {/*
        The desk with no signal (ADR 20260907-the-counter-survives-offline): a separate list from the roll
        call, because arrived and aboard are different questions.
      */}
      <OfflineCounter view={view} controls={controls} />
      <OfflineArrivalRefusals view={view} controls={controls} />

      <section id="offline-roll-call-context" tabIndex={-1} className="scroll-mt-24">
        <OfflineCheckpointNav view={view} controls={controls} />

        <RollCallConflicts view={view} controls={controls} />
      </section>

      <OfflineTripFoot view={view} controls={controls} tripId={tripId} />
    </>
  );
}

export function OfflineTripScreen({
  view,
  controls,
  tripId,
  foreignPendingChanges,
  noteLossMessage,
  discardNotice,
  reconcile,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  tripId: string;
  foreignPendingChanges: boolean;
  noteLossMessage: string;
  discardNotice: ReactNode;
  reconcile: () => Promise<void>;
}) {
  const { t } = controls;
  const openedGap = view.previousGaps.get(view.checkpoint);
  const priorMissing = openedGap?.kind === "unmarked" && openedGap.missing > 0;
  const needsAttention =
    view.overTotalPersons ||
    priorMissing ||
    hasRollCallConflict(view) ||
    view.crewMissing ||
    view.rejected > 0 ||
    view.completeness.crewReason === "crew_none_assigned" ||
    view.completeness.crewReason === "crew_none_aboard";
  // The paper is a state of this page, never the URL: no network to navigate on. Never for an expired
  // copy; the sheet re-checks the clock at every print.
  const [paper, setPaper] = useState<{ origin: string } | null>(null);
  const leavePaper = useCallback(() => setPaper(null), []);
  if (paper && !view.expired) {
    return (
      <OfflineManifestSheet
        view={view}
        controls={controls}
        origin={paper.origin}
        onBack={leavePaper}
      />
    );
  }

  return (
    // The screen never prints: on paper it is one line pointing at the saved copy's sheet.
    <>
      <ScreenNotPrinted>
        {t(
          view.expired
            ? "shared.offlineManifest.sheet.screenOnPaperExpired"
            : "shared.offlineManifest.sheet.screenOnPaper",
        )}
      </ScreenNotPrinted>
      <main data-roll-call-surface className="boat-mode w-full flex-1 bg-background">
        <div className="mx-auto w-full max-w-3xl px-4 py-2 sm:px-6">
          <PullToRefresh
            onRefresh={reconcile}
            copy={{
              pulling: t("shared.pullToRefresh.pulling"),
              release: t("shared.pullToRefresh.release"),
              refreshing: t("shared.pullToRefresh.refreshing"),
            }}
          >
            <OfflineShellVersionBanner t={t} />
            {discardNotice}
            {foreignPendingChanges ? (
              <p
                className={`${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 text-pretty`}
                role="status"
                aria-live="polite"
              >
                {t("shared.offlineManifest.reconcile.foreignPending")}
              </p>
            ) : null}
            <SkipLink
              href="#deck-flow"
              label={t("shared.offlineManifest.single.skipLink")}
              level="page"
            />
            <DeckRollCall
              view={view}
              controls={controls}
              attention={
                needsAttention ? (
                  <TripAttention view={view} controls={controls} priorMissing={priorMissing} />
                ) : undefined
              }
              details={
                <TripDetails
                  view={view}
                  controls={controls}
                  tripId={tripId}
                  noteLossMessage={noteLossMessage}
                  onPaper={() => setPaper({ origin: window.location.origin })}
                />
              }
            />
          </PullToRefresh>
        </div>
        <RollCallTouchCue message={t("manifest.touchRefused")} />
      </main>
    </>
  );
}
