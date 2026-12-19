import { GUARDIAN_RELATIONSHIPS, type GuardianRelationship } from "@/lib/people/guardian";
import type { DiverMessageKey, DiverTranslator } from "./messages";
import type { StaffTranslator } from "./staff-messages";

export const DIVER_GUARDIAN_RELATIONSHIP_KEYS: Record<GuardianRelationship, DiverMessageKey> = {
  parent: "waiver.guardianRelationshipParent",
  legal_guardian: "waiver.guardianRelationshipLegalGuardian",
};

/** The one word a relationship code goes by, in the staff bundle's language. */
export function guardianRelationshipText(
  t: StaffTranslator,
  relationship: GuardianRelationship,
): string {
  return t(`shared.guardian.relationship.${relationship}`);
}

/**
 * "Co-signed by Jonas Fischer (parent)" — the one sentence every staff surface
 * that shows a signature uses for the guardian half of it, so the roster, the
 * manifest, the signature log and the diver record say it identically.
 */
export function guardianCoSignedText(
  t: StaffTranslator,
  guardian: { name: string; relationship: GuardianRelationship },
): string {
  return t("shared.guardian.coSignedBy", {
    name: guardian.name,
    relationship: guardianRelationshipText(t, guardian.relationship),
  });
}

/** The waiver page's relationship options, in the diver's language and the rule's order. */
export function diverGuardianRelationshipOptions(
  t: DiverTranslator,
): Array<{ value: GuardianRelationship; label: string }> {
  return GUARDIAN_RELATIONSHIPS.map((value) => ({
    value,
    label: t(DIVER_GUARDIAN_RELATIONSHIP_KEYS[value]),
  }));
}

/** The paper-release form's relationship options, in the staff bundle's language. */
export function staffGuardianRelationshipOptions(
  t: StaffTranslator,
): Array<{ value: GuardianRelationship; label: string }> {
  return GUARDIAN_RELATIONSHIPS.map((value) => ({
    value,
    label: t(`shared.guardian.relationshipOption.${value}`),
  }));
}
