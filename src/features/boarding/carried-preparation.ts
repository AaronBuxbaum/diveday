import type { Certification } from "@/db/schema/index";
import { validVerifiedCertification } from "@/lib/boarding/readiness";
import type { ShopWaiverStanding } from "@/lib/waivers/waiver-records-standing";

/**
 * What a diver's preparation still counts for after a blown-out departure: records are filed against
 * the person and the shop, not the seat. Show-only. Money and gear reservations are deliberately absent.
 */
export type CarriedPreparation = "waiver" | "certification" | "fit";

/**
 * What this diver's shop still holds for them, read from the records themselves, never from the
 * absence of a readiness blocker (a departure requiring no card produces no card blocker).
 */
export function carriedPreparation(input: {
  waiver: ShopWaiverStanding;
  certifications: readonly Certification[];
  hasRentalFit: boolean;
}): CarriedPreparation[] {
  const carried: CarriedPreparation[] = [];
  // `lapsed` means sign again and `medical_review` is an open question; neither is kept.
  if (input.waiver.state === "signed") carried.push("waiver");
  // Only a verified card: a self-declared one is unchecked (ADR 20260820-attested-at-booking-verified-at-boarding).
  if (input.certifications.some(validVerifiedCertification)) carried.push("certification");
  if (input.hasRentalFit) carried.push("fit");
  return carried;
}
