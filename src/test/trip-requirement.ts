import type { DiveSpecialty, TripRequirement } from "@/db/schema";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export type TripRequirementOverrides = Omit<Partial<TripRequirement>, "requiredSpecialties"> & {
  requiredSpecialties?: readonly DiveSpecialty[];
};

export function aTripRequirement(overrides: TripRequirementOverrides = {}): TripRequirement {
  const { requiredSpecialties = [], ...rest } = overrides;
  return {
    tripId: "trip-1",
    shopId: "shop-1",
    requiresWaiver: true,
    minimumCertificationLevel: null,
    requiresNitrox: false,
    minimumCertificationIsDefault: false,
    requiresPayment: false,
    createdAt: MADE_AT,
    updatedAt: MADE_AT,
    ...rest,
    requiredSpecialties: [...requiredSpecialties],
  };
}
