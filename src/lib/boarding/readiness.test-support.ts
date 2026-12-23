import type { Certification } from "@/db/schema";
import { aCertification } from "@/test/cards";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import { calculateReadiness } from "./readiness";

export const diverReadiness = (
  input: Omit<Parameters<typeof calculateReadiness>[0], "participantType">,
) => calculateReadiness({ ...input, participantType: "diver" });

export const now = new Date("2026-07-18T12:00:00.000Z");
export const requirement = aTripRequirement({
  requiresWaiver: true,
  minimumCertificationLevel: "advanced_open_water",
  requiredSpecialties: [],
});
export const signedWaiver = aWaiverRecord({
  status: "completed",
});

export function certification(overrides: Partial<Certification> = {}): Certification {
  return aCertification({
    status: "verified",
    level: "advanced_open_water",
    ...overrides,
  });
}

/** A trip requirement that also demands a Deep specialty card. */
export const deepRequirement = aTripRequirement({
  ...requirement,
  requiredSpecialties: ["deep"],
});

/** A trip requirement that demands a verified nitrox card to board. */
export const nitroxRequirement = aTripRequirement({
  ...requirement,
  requiresNitrox: true,
});

/** A trip requirement that demands payment to board. */
export const paymentRequirement = aTripRequirement({
  ...requirement,
  requiresPayment: true,
});
