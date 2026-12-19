import type { Certification } from "@/db/schema/certifications";
import type { DiverProfile } from "@/features/people/diver-profile";

type LevelCard = DiverProfile["certifications"][number];
type SpecialtyCard = DiverProfile["specialtyCertifications"][number];
type NitroxCard = DiverProfile["nitroxCertifications"][number];

const MADE_AT = new Date("2026-06-01T12:00:00Z");

function cardColumns(id: string) {
  return {
    id,
    shopId: "shop-1",
    personId: "person-1",
    agency: "padi" as const,
    identifier: "1234",
    declaredIdentifier: null,
    status: "pending" as const,
    reviewNote: null,
    reviewedAt: null,
    reviewedByPersonId: null,
    agencyCheckedAt: null,
    agencyCheckVerdict: null,
    agencyCheckVerdictAt: null,
    agencyCheckVerdictByPersonId: null,
    importedAt: null,
    importedFromLabel: null,
    selfDeclaredAt: null,
    issuedByShopAt: null,
    issuedFromTripId: null,
    issuedByPersonId: null,
    processedWithAgencyAt: null,
    processedByPersonId: null,
    listedFromCertificationId: null,
    juniorStatus: null,
    juniorStatusVerifiedAt: null,
    juniorStatusVerifiedByPersonId: null,
    deletedAt: null,
    deletedByPersonId: null,
    deletionKind: null,
    createdAt: MADE_AT,
  };
}

export function aLevelCard(overrides: Partial<LevelCard> = {}): LevelCard {
  return {
    ...cardColumns("card-1"),
    kind: "level",
    level: "open_water",
    specialty: null,
    reviewedByName: null,
    juniorStatusVerifiedByName: null,
    agencyCheckVerdictByName: null,
    ...overrides,
  };
}

export function aSpecialtyCard(overrides: Partial<SpecialtyCard> = {}): SpecialtyCard {
  return {
    ...cardColumns("specialty-1"),
    kind: "specialty",
    level: null,
    specialty: "deep",
    reviewedByName: null,
    ...overrides,
  };
}

export function aNitroxCard(overrides: Partial<NitroxCard> = {}): NitroxCard {
  return {
    ...cardColumns("nitrox-1"),
    kind: "nitrox",
    level: null,
    specialty: null,
    reviewedByName: null,
    ...overrides,
  };
}

export function aCertification(overrides: Partial<Certification> = {}): Certification {
  const reviewNeeded =
    overrides.status === "verified" && !overrides.importedAt && !overrides.issuedByShopAt;
  return {
    ...cardColumns("card-1"),
    kind: "level",
    level: "open_water",
    specialty: null,
    ...(reviewNeeded ? { reviewedAt: MADE_AT, reviewedByPersonId: "staff-1" } : {}),
    ...overrides,
  };
}
