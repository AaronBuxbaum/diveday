import {
  medicalHoldChip,
  medicalWarningChips,
  ridingOnlyMedicalSentences,
  rollCallLabelText,
  trainingDiveLines,
} from "@/i18n/manifest-labels";
import { rentalFitLineText } from "@/i18n/rental-labels";
import { rollCallLabel, rollCallRecordedTone, rollCallRowState } from "@/lib/boarding/manifests";
import { latestOfflineArrival } from "@/lib/boarding/offline-manifest-latest-records";
import { runningLateOnManifest } from "@/lib/boarding/running-late";
import { isHeldSeat } from "@/lib/bookings/held-seat";
import { joinedDiving, leftDiving } from "@/lib/bookings/participant-types";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { formatTime } from "@/lib/time/format";
import type { OfflineTripControls } from "./controls";
import { offlineDiverStatusLine } from "./status-line";
import type { OfflineTripView } from "./trip-view";

type OfflineDiver = OfflineTripView["manifest"]["divers"][number];

/**
 * What one saved diver's row says at this checkpoint, for the screen and the paper sheet alike, so the
 * sheet can never say what the phone does not. Pure.
 */
export function offlineDiverRowFacts(
  diver: OfflineDiver,
  index: number,
  view: OfflineTripView,
  { t, locale }: Pick<OfflineTripControls, "t" | "locale">,
) {
  const { checkpoint, isDeparture } = view;
  // The answer the head count was built from; a second call could drift.
  const state = view.localStates[index];
  const ready = diver.readiness.status === "ready";
  // The live manifest's own derivation (`src/lib/boarding/manifests.ts`), never a copy of it.
  const rowState = rollCallRowState(checkpoint, state);
  const missing = rowState.notBackAboard;
  const recordedTone = rollCallRecordedTone(rowState);
  // The live page's fill rule, from `blockedAtRail`: aboard over a block keeps the blocked tone.
  const blockedAtDock = view.blockedAtRail[index] ?? !ready;
  // Divers board at departure only once readiness clears them.
  const showBoardControl = ready || !isDeparture;
  // The live roll call's medical warnings, dates only. A held seat never carries them.
  const withheld = diver.identityWithheld || isHeldSeat(diver);
  const medicalWarnings = withheld ? undefined : diver.medicalWarnings;
  // Strongest first (H-20261009-rider-snorkeler-medical, H-20261007-after-physician-says-no), with the
  // after-dive medical hold ahead (`medicalHoldAfterDive`).
  const medicalHold = withheld ? null : (view.medicalHold[index] ?? null);
  const medicalChip = medicalHold
    ? medicalHoldChip(t, medicalHold)
    : medicalWarnings
      ? medicalWarningChips(t, medicalWarnings)[0]
      : undefined;
  const training = trainingDiveLines(t, diver);
  // A dock row not boarded yet with no counter word, this device's queued arrival included.
  const arrived =
    latestOfflineArrival(view.envelope.snapshot, diver.bookingId, view.envelope.arrivalEvents)
      ?.state === "arrived";
  const lateAt = runningLateOnManifest({
    checkpoint,
    runningLateAt: diver.runningLateAt ? new Date(diver.runningLateAt) : null,
    rollCallState: state?.state,
    checkedIn: arrived,
    notHere: diver.notHere,
  });
  const stateWord = `${rollCallLabelText(t, rollCallLabel(checkpoint, state))}${
    state?.pending ? ` ${t("shared.offlineManifest.single.statePendingSuffix")}` : ""
  }`;
  const statusLine = offlineDiverStatusLine({
    stateWord,
    blockerTexts: ready ? null : diver.readiness.blockers.map((blocker) => blocker.text),
    blockedWord: t("shared.offlineManifest.single.blockedBadge"),
    notHereWord: diver.notHere
      ? diver.turnedAway
        ? t("shared.offlineManifest.single.turnedAwayBadge")
        : t("shared.offlineManifest.single.notHereBadge")
      : null,
    medicalWord: medicalChip ?? null,
    medicalAlertWord: diver.medicalAlert && !withheld ? t("manifest.medicalAlertChip") : null,
    participantWord: participantWord(diver, t),
    lateWord: lateAt
      ? t("manifest.runningLate", {
          time: formatTime(lateAt, locale, view.envelope.snapshot.shop.timezone),
        })
      : null,
  });
  return {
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
  };
}

/**
 * The facts behind "Contact & gear", as paper restates them (`DiverRowPrint.tsx` prints every one).
 * Nitrox first: the rack is handed out from this paper. A medical alert's words are never a fact here.
 */
export function offlineDiverFactLines(
  diver: OfflineDiver,
  facts: Pick<ReturnType<typeof offlineDiverRowFacts>, "withheld" | "medicalWarnings" | "training">,
  { t, locale }: Pick<OfflineTripControls, "t" | "locale">,
): { gear: string[]; medical: string[]; other: string[] } {
  if (facts.withheld) return { gear: [], medical: [], other: [] };
  const warningDate = (day: string) => formatCalendarDate(day, locale);
  const gear: string[] = [];
  if (diver.nitroxRequested) gear.push(t("shared.offlineManifest.sheet.nitroxRequested"));
  // A fact not recorded is never shown as one.
  if (
    !(
      diver.participantType === "rider" ||
      (diver.rentalFit.state === "not_recorded" && !diver.nitroxRequested)
    )
  ) {
    gear.push(
      `${t("shared.offlineManifest.single.rentalFit")}: ${rentalFitLineText(t, locale, diver.rentalFit)}`,
    );
  }
  const warnings = facts.medicalWarnings;
  const medical = warnings
    ? [
        ...ridingOnlyMedicalSentences(t, warnings, warningDate),
        ...(warnings.refusedOn
          ? [t("manifest.medicalEarlierRefusal", { date: warningDate(warnings.refusedOn) })]
          : []),
        ...(warnings.referredOn
          ? [t("manifest.medicalReferralUnresolved", { date: warningDate(warnings.referredOn) })]
          : []),
      ]
    : [];
  const other = [
    ...(facts.training.fact ? [facts.training.fact] : []),
    ...facts.training.warnings,
    ...(diver.dietaryNote ? [`${t("manifest.dietaryNoteLabel")}: ${diver.dietaryNote}`] : []),
  ];
  return { gear, medical, other };
}

/** Every row is still called; this only says who the body is (ADR 20261007-participant-types). */
function participantWord(diver: OfflineDiver, t: OfflineTripControls["t"]): string | null {
  const left = leftDiving(diver);
  if (left === "snorkeler") return t("manifest.participantType.bookedAsDiver.snorkeler");
  if (left === "rider") return t("manifest.participantType.bookedAsDiver.rider");
  const joined = joinedDiving(diver);
  if (joined === "snorkeler") return t("manifest.participantType.bookedAsNonDiver.snorkeler");
  if (joined === "rider") return t("manifest.participantType.bookedAsNonDiver.rider");
  if (diver.participantType === "snorkeler") return t("manifest.participantType.snorkeler");
  if (diver.participantType === "rider") return t("manifest.participantType.rider");
  return null;
}
