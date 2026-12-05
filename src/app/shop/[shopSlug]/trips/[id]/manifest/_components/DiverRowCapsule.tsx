import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { birthdayCalloutText } from "@/i18n/birthday-labels";
import { buddyAlertText } from "@/i18n/buddy-labels";
import { medicalHoldChip, medicalWarningChips } from "@/i18n/manifest-labels";
import { staffParticipantTypeLabel, staffSeatTypeNote } from "@/i18n/participant-labels";
import { readinessStatusText, readinessStatusTone } from "@/i18n/readiness-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifests";
import type { DiverRowState } from "./diver-row-state";

/**
 * **The row's one capsule**, drawn from the kind `diverRowState` chose —
 * or nothing (issue #2307: one chain decides it, so screen and paper
 * agree). A function rather than a component because the row asks whether
 * there *is* one before it draws the line that holds it.
 */
export function diverCapsule(
  diver: TripManifest["divers"][number],
  { splitAfterDive, diverStatus, capsuleKind, medicalDays, medicalHold }: DiverRowState,
  t: StaffTranslator,
): ReactNode {
  return capsuleKind === "buddy" && diver.buddyAlert ? (
    <Badge tone={splitAfterDive ? "danger" : "warning"} size="lg" wraps className="max-w-full">
      <span className="min-w-0 wrap-anywhere">
        {buddyAlertText(t, diver.buddyAlert, diver.buddyMissing)}
      </span>
    </Badge>
  ) : capsuleKind === "blocked" ? (
    <Badge tone={readinessStatusTone(diverStatus)} wraps className="max-w-full">
      {readinessStatusText(t, diverStatus)}
    </Badge>
  ) : capsuleKind === "medicalHold" && medicalHold ? (
    <Badge tone="warning" wraps className="max-w-full">
      {medicalHoldChip(t, medicalHold)}
    </Badge>
  ) : capsuleKind === "medical" ? (
    <Badge tone="warning" wraps className="max-w-full">
      {medicalWarningChips(t, medicalDays)[0]}
    </Badge>
  ) : capsuleKind === "minor" ? (
    <Badge tone="warning" tabularNums wraps className="max-w-full">
      {t("manifest.minorAge", { age: diver.age ?? 0 })}
    </Badge>
  ) : capsuleKind === "depth" ? (
    <Badge tone="warning" wraps className="max-w-full">
      {t("manifest.depthChip")}
    </Badge>
  ) : capsuleKind === "birthday" && diver.birthday ? (
    <Badge tone="primary" wraps className="max-w-full">
      {birthdayCalloutText(t, diver.birthday)}
    </Badge>
  ) : null;
}

/** The seat's type in words, beside the capsule — or nothing for a diver. */
export function diverTypeBadge(
  diver: TripManifest["divers"][number],
  t: StaffTranslator,
): ReactNode {
  // **Snorkeler or rider, in words** (ADR 20261007-participant-types).
  // Neutral and outside the one-capsule chain, like the not-here pill:
  // it is not an exception to act on, it is who this body is.
  const seatNote = staffSeatTypeNote(t, diver);
  const typeBadge = seatNote ? (
    <Badge tone="warning" wraps className="max-w-full">
      {seatNote}
    </Badge>
  ) : diver.participantType && diver.participantType !== "diver" ? (
    <Badge tone="neutral" wraps className="max-w-full">
      {staffParticipantTypeLabel(t, diver.participantType)}
    </Badge>
  ) : null;
  return typeBadge;
}
