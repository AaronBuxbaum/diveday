import type { Certification, TripRequirement, WaiverRecord } from "@/db/schema";
import { calculateReadiness } from "./readiness";

export const diverReadiness = (
  input: Omit<Parameters<typeof calculateReadiness>[0], "participantType">,
) => calculateReadiness({ ...input, participantType: "diver" });

export const now = new Date("2026-07-18T12:00:00.000Z");
export const requirement = {
  requiresWaiver: true,
  minimumCertificationLevel: "advanced_open_water",
  requiredSpecialties: [],
} as unknown as TripRequirement;
export const signedWaiver = {
  status: "completed",
} as WaiverRecord;

export function certification(overrides: Partial<Certification> = {}): Certification {
  return {
    status: "verified",
    level: "advanced_open_water",
    ...overrides,
  } as Certification;
}

/** A trip requirement that also demands a Deep specialty card. */
export const deepRequirement = {
  ...requirement,
  requiredSpecialties: ["deep"],
} as unknown as TripRequirement;

/** A trip requirement that demands a verified nitrox card to board. */
export const nitroxRequirement = {
  ...requirement,
  requiresNitrox: true,
} as unknown as TripRequirement;

/** A trip requirement that demands payment to board. */
export const paymentRequirement = {
  ...requirement,
  requiresPayment: true,
} as unknown as TripRequirement;
