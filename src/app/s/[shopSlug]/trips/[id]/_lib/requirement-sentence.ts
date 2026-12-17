import type { KnownDiverFact } from "@/features/bookings/booking-handoff";
import type { DiverTranslator } from "@/i18n/messages";
import { tripRequirementList } from "@/i18n/readiness-labels";
import { certificationRank } from "@/lib/boarding/readiness";

/**
 * **Who this trip is for**: one line, no box, and the form's own first line, so it is read with the
 * party-size control it governs rather than floating above the card.
 */
export function requirementSentenceFor(
  requirement: Parameters<typeof tripRequirementList>[1] | null,
  t: DiverTranslator,
  locale: string,
  known: { facts: readonly KnownDiverFact[] } | null = null,
): string | null {
  if (!requirement) return null;
  const list = tripRequirementList(t, requirement, locale);
  if (!list) return null;
  const holds = (known?.facts ?? []).find((fact) => fact.kind === "card")?.level ?? null;
  const note = t("trip.requirementNote", { list });
  const asked = requirement.minimumCertificationLevel;
  if (!asked || (holds && certificationRank(holds) >= certificationRank(asked))) return note;
  return `${note} ${t("trip.requirementAskShop")}`;
}
