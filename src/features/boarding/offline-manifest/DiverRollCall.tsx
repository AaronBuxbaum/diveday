import { RollCallMark } from "@/components/RollCallMark";
import { RollCallMarkTap, rollCallMarkState } from "@/components/RollCallMarkTap";
import { ROLL_CALL_ROW_TONE } from "@/components/row-tones";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { ITEM_TITLE_CLASS } from "@/components/ui/typography";
import { ridingOnlyMedicalSentences } from "@/i18n/manifest-labels";
import { rentalFitLineText } from "@/i18n/rental-labels";
import type { RollCallRecordedTone } from "@/lib/boarding/manifests";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import type { OfflineTripControls } from "./controls";
import { offlineDiverRowFacts } from "./diver-row-facts";
import { OfflineRollCallException } from "./RollCallException";
import {
  BUDDY_NAMES_WRAP,
  buddyNamesList,
  OFFLINE_DISCLOSURE_SUMMARY_CLASS,
  offlineRollCallRowId,
  reTap,
} from "./shared";
import type { OfflineTripView } from "./trip-view";

export function OfflineDiverRow({
  diver,
  index,
  view,
  controls,
}: {
  diver: OfflineTripView["manifest"]["divers"][number];
  index: number;
  view: OfflineTripView;
  controls: OfflineTripControls;
}) {
  const { checkpoint, isDeparture, expired } = view;
  const { t, locale, busyBooking, record } = controls;
  const {
    state,
    rowState,
    missing,
    recordedTone,
    blockedAtDock,
    showBoardControl,
    withheld,
    medicalWarnings,
    training,
    statusLine,
  } = offlineDiverRowFacts(diver, index, view, controls);
  const warningDate = (day: string) => formatCalendarDate(day, locale);
  return (
    <li
      key={diver.bookingId}
      id={offlineRollCallRowId(diver.bookingId)}
      // A diver who did not come back prints as an outline, never a fill (`.claude/rules/print-ink.md`).
      data-print-critical={rowState.notBackAboard ? "" : undefined}
      // Every row is a jump target for the missing-divers grid, so every row carries the scroll margin.
      // A block is said in the status line's ink only; aboard over a block takes the awaiting slate.
      className={`scroll-mt-24 border-s-4 p-4 sm:p-5 ${offlineRowTone(recordedTone, blockedAtDock)}`}
    >
      {/* The trailing circle is the row's one tap; the exception is in the panel. An expired copy has no tap. */}
      <div
        className={
          expired
            ? "flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"
            : "flex items-start gap-3"
        }
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {/* The chip shares the 56px mark's centre; `bg-surface` so the chip has an edge. */}
            <span className={`flex shrink-0 items-center${expired ? "" : " sm:h-14"}`}>
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface text-sm font-bold tabular-nums">
                {String(index + 1).padStart(2, "0")}
              </span>
            </span>
            <h3 className={`min-w-0 break-words ${ITEM_TITLE_CLASS}`}>{diver.fullName}</h3>
          </div>
          {/*
            One status line. Readiness at every checkpoint: this copy is what the desk knew. Danger ink only for a
            diver not back aboard or blocked at the rail (`blockedAtRail`).
          */}
          <p
            className={`mt-1 text-base font-semibold break-words ${
              missing || blockedAtDock ? "text-danger" : "text-ink"
            }`}
          >
            {statusLine}
          </p>
          {!withheld && diver.safetyAdvisoryText ? (
            <p className="mt-2 text-base text-warning-strong">{diver.safetyAdvisoryText}</p>
          ) : null}
          {/*
            The observation on an alarmed row sits in the open, so nobody offshore writes it twice
            (ADR 20260828-a-missing-diver-gets-a-sentence).
          */}
          {state?.note ? <p className="mt-1 max-w-xl text-base break-words">{state.note}</p> : null}
          <details className="group/offlinefacts mt-2 max-w-xl">
            <summary className={OFFLINE_DISCLOSURE_SUMMARY_CLASS}>
              <DisclosureCaret className="group-open/offlinefacts:rotate-90" />
              <span className="group-hover/summary:underline">
                {t(
                  medicalWarnings
                    ? "manifest.diverFactsSummaryWithMedical"
                    : "manifest.diverFactsSummary",
                )}
              </span>
            </summary>
            <div className="mb-1 grid gap-2 rounded-inset border border-border/70 bg-surface-sunken/50 p-3 text-base">
              {/* Never judges whether the team is split. */}
              {diver.buddyTeamNames && diver.buddyTeamNames.length > 0 ? (
                <p className={BUDDY_NAMES_WRAP}>
                  {t("shared.buddyTeam.with", {
                    names: buddyNamesList(locale, diver.buddyTeamNames),
                  })}
                </p>
              ) : null}
              {/* A held seat was saved with the matched person's particulars cleared. Either signal withholds, failing closed. */}
              {withheld ? (
                <>
                  <p className="text-muted">{t("manifest.identityWithheldDetails")}</p>
                  {/* Only on a row the save withheld; nothing from `emergencyContact*` is read here. */}
                  {diver.identityWithheld && diver.heldEmergencyContact ? (
                    <p>
                      <span className="font-bold">{t("manifest.heldEmergencyContactLabel")}</span>
                      <span className="mt-0.5 block text-muted">
                        {`${diver.heldEmergencyContact.name} · ${diver.heldEmergencyContact.phone}`}
                      </span>
                    </p>
                  ) : null}
                </>
              ) : (
                <>
                  <p>
                    <span className="font-bold">
                      {t("shared.offlineManifest.single.emergencyContact")}
                    </span>
                    <span className="mt-0.5 block text-muted">
                      {diver.emergencyContactName && diver.emergencyContactPhone
                        ? `${diver.emergencyContactName} · ${diver.emergencyContactPhone}`
                        : t("shared.offlineManifest.single.notOnFile")}
                    </span>
                  </p>
                  {/* A fact not recorded is never shown as one. */}
                  {diver.participantType === "rider" ||
                  (diver.rentalFit.state === "not_recorded" && !diver.nitroxRequested) ? null : (
                    <p>
                      <span className="font-bold">
                        {t("shared.offlineManifest.single.rentalFit")}
                      </span>
                      <span className="mt-0.5 block text-muted">
                        {rentalFitLineText(t, locale, diver.rentalFit)}
                        {diver.nitroxRequested
                          ? ` ${t("shared.offlineManifest.single.nitroxRequestedSuffix")}`
                          : ""}
                      </span>
                    </p>
                  )}
                  {diver.dietaryNote ? (
                    <p>
                      <span className="font-bold">{t("manifest.dietaryNoteLabel")}</span>
                      <span className="mt-0.5 block text-muted break-words">
                        {diver.dietaryNote}
                      </span>
                    </p>
                  ) : null}
                  {/*
                    Words only on a copy a permitted reader saved with them (H-20261023-medical-alert-for-the). Reading writes
                    no event: the save was recorded.
                  */}
                  {diver.medicalAlert ? (
                    <p>
                      <span className="font-bold">{t("manifest.medicalAlertHeading")}</span>
                      {diver.medicalAlert.text ? (
                        <>
                          <span className="mt-0.5 block break-words whitespace-pre-wrap">
                            {diver.medicalAlert.text}
                          </span>
                          {view.envelope.medicalAlertsSavedBy ? (
                            <span className="mt-0.5 block text-muted">
                              {t("manifest.medicalAlertSavedBy", {
                                name: view.envelope.medicalAlertsSavedBy.name,
                              })}
                            </span>
                          ) : null}
                          <span className="mt-0.5 block text-muted">
                            {t("manifest.medicalAlertNotReviewed")}
                          </span>
                        </>
                      ) : (
                        <span className="mt-0.5 block text-muted">
                          {t("manifest.medicalAlertReadersOffline")}
                        </span>
                      )}
                    </p>
                  ) : null}
                  {medicalWarnings ? (
                    <p>
                      {ridingOnlyMedicalSentences(t, medicalWarnings, warningDate).map((line) => (
                        <span key={line} className="block font-medium text-warning-strong">
                          {line}
                        </span>
                      ))}
                      {medicalWarnings.refusedOn ? (
                        <span className="block font-medium text-warning-strong">
                          {t("manifest.medicalEarlierRefusal", {
                            date: warningDate(medicalWarnings.refusedOn),
                          })}
                        </span>
                      ) : null}
                      {medicalWarnings.referredOn ? (
                        <span className="mt-0.5 block font-medium text-warning-strong">
                          {t("manifest.medicalReferralUnresolved", {
                            date: warningDate(medicalWarnings.referredOn),
                          })}
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                  {training.fact ? <p>{training.fact}</p> : null}
                  {training.warnings.map((line) => (
                    <p key={line} className="font-medium text-warning-strong">
                      {line}
                    </p>
                  ))}
                </>
              )}
            </div>
          </details>
        </div>
        {expired ? (
          // Centres the first line on the name line beside it.
          <p className="text-sm font-semibold text-danger sm:py-1.5">
            {t("shared.offlineManifest.single.record.expiredRecordOnLive")}
          </p>
        ) : (
          // `ps-3` is the circle's hit area reach, so a miss never opens the name's disclosure.
          <div className="flex shrink-0 ps-3">
            {missing ? (
              // Recorded not back aboard: no tap on the row; both ways out are in the panel
              // (ADR 20260815-offline-can-unsay-a-missing-diver).
              <RollCallMark state="notBack" />
            ) : showBoardControl ? (
              <RollCallMarkTap
                state={rollCallMarkState(rowState)}
                // The live page's own names: a captain alternates between the two surfaces.
                label={
                  state?.state === "boarded"
                    ? t("manifest.boardedCheckAriaLabel")
                    : t("shared.offlineManifest.single.markBoarded")
                }
                busy={busyBooking === diver.bookingId || state?.evidenceConflict === true}
                onTap={() =>
                  void record(
                    { bookingId: diver.bookingId },
                    // Re-tapping a settled "Boarded" retracts only this device's own statement.
                    reTap(state, state?.state === "boarded", "boarded"),
                    state,
                  )
                }
              />
            ) : (
              // Blocked at the dock: the clearing act is ashore, so the mark is not tappable.
              <RollCallMark state={rollCallMarkState(rowState, { blockedAtDock: true })} />
            )}
          </div>
        )}
      </div>
      {/* Under the whole row, so the controls take its width on a phone. */}
      {expired ? null : (
        <OfflineRollCallException
          key={checkpoint}
          subject={{ bookingId: diver.bookingId }}
          subjectKey={diver.bookingId}
          name={diver.fullName}
          state={state}
          rowState={rowState}
          isDeparture={isDeparture}
          isCrew={false}
          controls={controls}
        />
      )}
    </li>
  );
}

/** A block never paints the row: aboard over a block takes the awaiting slate, never the boarded green. */
function offlineRowTone(recordedTone: RollCallRecordedTone | null, blockedAtDock: boolean): string {
  if (recordedTone === "boarded" && blockedAtDock) return ROLL_CALL_ROW_TONE.awaiting;
  return recordedTone ? ROLL_CALL_ROW_TONE[recordedTone] : ROLL_CALL_ROW_TONE.awaiting;
}
