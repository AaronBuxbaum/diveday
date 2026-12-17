import { type ComponentProps, type ReactNode, useCallback, useState } from "react";
import { BoatSafetyNotices } from "@/components/BoatSafetyNotices";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenNotPrinted } from "@/components/paper/ScreenNotPrinted";
import { RollCallTouchCue } from "@/components/RollCallTouchCue";
import { SkipLink } from "@/components/SkipLink";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/form";
import { offlineCausalContext } from "@/lib/boarding/roll-call-offline-causality";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { OfflineArrivalRefusals } from "./ArrivalRefusals";
import { OfflineCausalConflicts } from "./CausalConflicts";
import { OfflineChecklist, OfflineSnags } from "./Checklist";
import { OfflineCheckpointNav } from "./CheckpointNav";
import { OfflineCounter } from "./Counter";
import type { OfflineTripControls } from "./controls";
import { OfflineDeckSafety } from "./DeckNotices";
import { OfflineDeckRollCall } from "./DeckRollCall";
import { OfflineManifestSheet } from "./ManifestSheet";
import { MissingRollCallRefusals } from "./MissingRollCallRefusals";
import { OfflineShellVersionBanner } from "./OfflineShellVersionBanner";
import { OFFLINE_NOTICE_CLASS } from "./offline-notice";
import { StatusMessage } from "./StatusMessage";
import { OfflineTripFoot } from "./TripFoot";
import { OfflineTripHeader } from "./TripHeader";
import type { OfflineTripView } from "./trip-view";

function hasCausalConflict(view: OfflineTripView): boolean {
  const { snapshot } = view.envelope;
  return (
    view.manifest.divers.some(
      (diver) =>
        offlineCausalContext(
          snapshot,
          view.envelope.events,
          { bookingId: diver.bookingId },
          view.checkpoint,
        ).conflict,
    ) ||
    view.manifest.crew.some(
      (member) =>
        offlineCausalContext(
          snapshot,
          view.envelope.events,
          { crewPersonId: member.id },
          view.checkpoint,
        ).conflict,
    )
  );
}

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

export function OfflineTripScreen({
  view,
  controls,
  tripId,
  foreignPendingChanges,
  noteLossMessage,
  shellVersionCopy,
  discardNotice,
  reconcile,
}: {
  view: OfflineTripView;
  controls: OfflineTripControls;
  tripId: string;
  foreignPendingChanges: boolean;
  noteLossMessage: string;
  shellVersionCopy: ComponentProps<typeof OfflineShellVersionBanner>["copy"];
  discardNotice: ReactNode;
  reconcile: () => Promise<void>;
}) {
  const { envelope } = view;
  const { t } = controls;
  const openedGap = view.previousGaps.get(view.checkpoint);
  const priorMissing = openedGap?.kind === "unmarked" && openedGap.missing > 0;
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
          <PullToRefresh onRefresh={reconcile}>
            <OfflineShellVersionBanner copy={shellVersionCopy} />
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
            <OfflineDeckRollCall
              view={view}
              controls={controls}
              attention={
                view.overTotalPersons ||
                priorMissing ||
                hasCausalConflict(view) ||
                view.crewMissing ||
                view.rejected > 0 ||
                view.completeness.crewReason === "crew_none_assigned" ||
                view.completeness.crewReason === "crew_none_aboard" ? (
                  <>
                    {view.overTotalPersons || priorMissing ? (
                      <OfflineDeckSafety view={view} controls={controls} />
                    ) : null}
                    <OfflineCrewAttention view={view} controls={controls} />
                    <OfflineCausalConflicts view={view} controls={controls} />
                    <MissingRollCallRefusals view={view} controls={controls} />
                  </>
                ) : undefined
              }
              details={
                <>
                  <OfflineTripHeader view={view} controls={controls} />
                  {envelope.snapshot.rollCallMeetingDays &&
                  envelope.snapshot.rollCallMeetingDays.length > 1 ? (
                    <Field label={t("manifest.conflicts.meetingDay")} htmlFor="offline-meeting-day">
                      <select
                        id="offline-meeting-day"
                        className={controlClass}
                        value={
                          // mutation-ok: no day chosen and the first day are both 0
                          controls.selectedMeetingDay ?? 0
                        }
                        onChange={(event) => controls.setMeetingDay?.(Number(event.target.value))}
                      >
                        {envelope.snapshot.rollCallMeetingDays?.map((day, index) => (
                          <option key={day.startsAt} value={index}>
                            {cachedFormatter("date", Intl.DateTimeFormat, controls.locale, {
                              dateStyle: "full",
                              timeZone: envelope.snapshot.shop.timezone,
                            }).format(new Date(day.startsAt))}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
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
                    // mutation-ok: padding only; the link goes to the same place
                    className={buttonClass({ variant: "link", flush: true, className: "mt-2" })}
                  >
                    {t("shared.offlineManifest.single.rollCallJump")}
                  </a>
                  {view.expired ? null : (
                    <p className="mt-2">
                      <button
                        type="button"
                        onClick={() => setPaper({ origin: window.location.origin })}
                        className={buttonClass({ variant: "secondary", size: "sm" })}
                      >
                        {t("shared.offlineManifest.sheet.door")}
                      </button>
                    </p>
                  )}

                  {/* Above the roster: the numbers reached for while somebody is bent. Rides in the snapshot. */}
                  <section id="offline-emergency-reference" tabIndex={-1} className="scroll-mt-24">
                    <EmergencyReferenceCard
                      className="mt-6"
                      reference={envelope.snapshot.shop.emergencyReference}
                      copy={{
                        heading: t("manifest.emergency.heading"),
                        empty: t("manifest.emergency.empty"),
                        vesselLabel: t("manifest.emergency.vesselLabel"),
                        callSignLabel: t("manifest.emergency.callSignLabel"),
                        mmsiLabel: t("manifest.emergency.mmsiLabel"),
                        workingChannelLabel: t("manifest.emergency.workingChannelLabel"),
                        distressChannel: t("manifest.emergency.distressChannel"),
                        shoreContactLabel: t("manifest.emergency.shoreContactLabel"),
                        planLabel: t("manifest.emergency.planLabel"),
                      }}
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

                    <OfflineCausalConflicts view={view} controls={controls} />
                  </section>

                  <OfflineTripFoot view={view} controls={controls} tripId={tripId} />
                </>
              }
            />
          </PullToRefresh>
        </div>
        <RollCallTouchCue message={t("manifest.touchRefused")} />
      </main>
    </>
  );
}
