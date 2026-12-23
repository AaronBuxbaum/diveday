import { CompactDisclosureRow } from "@/components/ui/disclosure";
import type { DiverStatusRow } from "@/features/people/diver-status";
import { readinessBlockerText } from "@/i18n/readiness-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";

/**
 * The blockers that mean the diver does not hold a card the trip asks for, as opposed to one the
 * shop has not looked at yet.
 */
const NOT_HELD = new Set<ReadinessBlocker["code"]>([
  "certification_missing",
  "certification_insufficient",
  "specialty_missing",
  "nitrox_missing",
]);

/** Every certification blocker a status row carries, the first one first. */
function blockersOf(row: DiverStatusRow | undefined): ReadinessBlocker[] {
  if (!row || !("blocker" in row.sentence)) return [];
  return [row.sentence.blocker, ...(row.alsoBlockers ?? [])];
}

/** Whether the row has a card the diver does not hold, so it collapses to one line. */
export function saysNotCertified(row: DiverStatusRow | undefined): boolean {
  return blockersOf(row).some((blocker) => NOT_HELD.has(blocker.code));
}

/** Whether every reason is a card not held, so nothing behind the door waits for a look. */
export function onlyNotHeld(row: DiverStatusRow | undefined): boolean {
  const blockers = blockersOf(row);
  return blockers.length > 0 && blockers.every((blocker) => NOT_HELD.has(blocker.code));
}

/** One requirement behind the door: its words, and whether it is a card not held. */
export type TripNeedsLine = { text: string; notHeld: boolean };

/**
 * One short line per requirement the diver does not meet, for the list behind the door. A card that
 * is only waiting for a look keeps its own full sentence, because that sentence is its fix, and is
 * not drawn in danger ink: it is a verify task, not a missing card.
 */
export function tripNeedsLines(
  t: StaffTranslator,
  row: DiverStatusRow | undefined,
): TripNeedsLine[] {
  return blockersOf(row).map((blocker) => ({
    text: needText(t, blocker),
    notHeld: NOT_HELD.has(blocker.code),
  }));
}

function needText(t: StaffTranslator, blocker: ReadinessBlocker): string {
  const params = blocker.params;
  switch (blocker.code) {
    case "certification_insufficient":
      if (params?.heldUnverified) return readinessBlockerText(t, blocker);
      if (params?.requiredLevel && params.heldLevel) {
        return t("divers.certifications.tripNeeds.levelHeld", {
          level: t(`shared.readiness.certificationLevels.${params.requiredLevel}`),
          held: t(`shared.readiness.certificationLevels.${params.heldLevel}`),
        });
      }
      return params?.requiredLevel
        ? t("divers.certifications.tripNeeds.level", {
            level: t(`shared.readiness.certificationLevels.${params.requiredLevel}`),
          })
        : t("divers.certifications.tripNeeds.card");
    case "certification_missing":
      return t("divers.certifications.tripNeeds.card");
    case "specialty_missing":
      return params?.specialty
        ? t("divers.certifications.tripNeeds.specialty", {
            specialty: t(`shared.readiness.specialties.${params.specialty}`),
          })
        : readinessBlockerText(t, blocker);
    case "nitrox_missing":
      return t("divers.certifications.tripNeeds.nitrox");
    case "requirements_not_configured":
    case "identity_unconfirmed":
    case "waiver_not_sent":
    case "waiver_lapsed":
    case "waiver_runs_out":
    case "waiver_pending":
    case "medical_review":
    case "medical_not_cleared":
    case "waiver_seal_failed":
    case "guardian_signature_missing":
    case "course_form_unsigned":
    case "course_form_guardian_missing":
    case "training_mark_invalid":
    case "certification_pending":
    case "certification_self_declared":
    case "certification_in_training":
    case "certification_not_yet":
    case "specialty_pending":
    case "specialty_import_unconfirmed":
    case "nitrox_pending":
    case "nitrox_self_declared":
    case "under_minimum_age":
    case "payment_due":
    case "payment_refunded":
    case "readiness_unavailable":
      return readinessBlockerText(t, blocker);
  }
}

/** The list itself, shared by the file row and the status ledger. */
function TripNeedsList({ lines }: { lines: TripNeedsLine[] }) {
  return (
    <ul className="mt-2 list-disc space-y-1 ps-5 text-sm">
      {lines.map((line) => (
        <li key={line.text} className={line.notHeld ? "text-danger" : "text-muted"}>
          {line.text}
        </li>
      ))}
    </ul>
  );
}

/** **What the trip needs, one line each**, at the top of the open group. */
export function TripNeedsRow({ t, lines }: { t: StaffTranslator; lines: TripNeedsLine[] }) {
  if (lines.length === 0) return null;
  return (
    <li className="px-5 py-4 sm:px-6">
      <p className="font-medium">{t("divers.certifications.tripNeeds.heading")}</p>
      <TripNeedsList lines={lines} />
    </li>
  );
}

/**
 * The same list on the status ledger, folded: the ledger row says "Not certified for this trip" and
 * its fix, and the reasons open under it on a tap.
 */
export function TripNeedsDisclosure({ t, lines }: { t: StaffTranslator; lines: TripNeedsLine[] }) {
  if (lines.length === 0) return null;
  return (
    <CompactDisclosureRow
      label={t("divers.certifications.tripNeeds.heading")}
      className="text-muted"
      bodyClassName=""
    >
      <TripNeedsList lines={lines} />
    </CompactDisclosureRow>
  );
}
