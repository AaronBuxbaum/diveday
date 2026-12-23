import type { NitroxCertification, SpecialtyCertification } from "@/db/schema";
import { aNitroxCard, aSpecialtyCard } from "@/test/cards";

const REVIEWED_AT = new Date("2026-06-01T12:00:00Z");

function reviewFor(card: Partial<SpecialtyCertification | NitroxCertification>) {
  return card.status === "verified" && !card.importedAt && !card.issuedByShopAt
    ? { reviewedAt: REVIEWED_AT, reviewedByPersonId: "staff-1" }
    : {};
}

export function aSpecialtyCertification(
  overrides: Partial<SpecialtyCertification> = {},
): SpecialtyCertification {
  return aSpecialtyCard({ ...reviewFor(overrides), ...overrides });
}

export function aNitroxCertification(
  overrides: Partial<NitroxCertification> = {},
): NitroxCertification {
  return aNitroxCard({ ...reviewFor(overrides), ...overrides });
}
