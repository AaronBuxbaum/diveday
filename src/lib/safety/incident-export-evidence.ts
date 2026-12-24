import type { Certification, NitroxCertification, SpecialtyCertification } from "@/db/schema";
import { isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { waiverStanding } from "@/lib/waivers/waiver-records-standing";
import { isUnclearedReferral, type WaiverStateFields } from "@/lib/waivers/waivers";
import {
  INCIDENT_WAIVER_CODES,
  type IncidentCertificationEvidence,
  type IncidentWaiverStatus,
  NOT_SENT_WAIVER,
} from "./incident-export-document";

/** What the log says of one diver's cards and release, read from the shop's own records. */
export type IncidentDiverEvidenceInput = {
  bookingId: string;
  certificationsStartedAt?: string | null;
  certificationsCapturedAt?: string | null;
  certificationsAtCapture?: IncidentCertificationEvidence[] | null;
  certifications: readonly (Certification & { reviewedByName?: string | null })[];
  specialtyCertifications: readonly (SpecialtyCertification & { reviewedByName?: string | null })[];
  nitroxCertifications: readonly (NitroxCertification & { reviewedByName?: string | null })[];
  /** The governing record after the sign-once rule (`effectiveWaiverForBooking`), or null. */
  waiver: WaiverStateFields | null;
  /** The staff member who attested the governing paper waiver, if any. */
  waiverRecordedByName?: string | null;
  /** The staff member who recorded a physician's clearance on the governing record, if any. */
  waiverMedicalClearedByName?: string | null;
  /** The staff member who recorded a physician's refusal on it, if any. */
  waiverMedicalClearanceDeclinedByName?: string | null;
};

export function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function certificationEvidence(
  input: IncidentDiverEvidenceInput,
): IncidentCertificationEvidence[] {
  return [
    ...input.certifications.map((card) => ({
      kind: "level" as const,
      agency: card.agency,
      level: card.level,
      specialty: null,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
    ...input.specialtyCertifications.map((card) => ({
      kind: "specialty" as const,
      agency: card.agency,
      level: null,
      specialty: card.specialty,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      // A Deep claim typed on /ready is as much a claim as a typed rung.
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
    ...input.nitroxCertifications.map((card) => ({
      kind: "nitrox" as const,
      agency: card.agency,
      level: null,
      specialty: null,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
  ];
}

export function waiverStatus(
  record: WaiverStateFields | null,
  recordedByName: string | null | undefined,
  medicalClearedByName: string | null | undefined,
  medicalClearanceDeclinedByName: string | null | undefined,
): IncidentWaiverStatus {
  // The same fail-closed derivation readiness uses. A record parked in medical
  // review reads `medical_review` — a status, never the answers behind it.
  //
  // Defense in depth on supersession: the db layer already resolves the
  // governing record through `effectiveWaiverForBooking`, which never returns
  // a superseded completion — but if a caller ever hands one in anyway, it is
  // a signature that no longer stands and must read as the stated absence, not
  // as signed evidence on a document handed to an insurer.
  //
  // A superseded referral no physician cleared is not that: superseding moved
  // the hold off a seat and answered nothing, so it still governs (a retired
  // refusal) and prints as the hold, with its evidence.
  const state =
    record?.supersededAt && !isUnclearedReferral(record)
      ? "not_sent"
      : INCIDENT_WAIVER_CODES[waiverStanding(record)];
  if (!record || state === "not_sent") return NOT_SENT_WAIVER;
  return {
    state,
    signedAt: iso(record.signedAt ?? record.completedAt),
    templateTitle: record.templateTitle,
    templateVersion: record.templateVersion,
    signatureMethod: record.signatureMethod,
    recordedByName:
      record.signatureMethod === "in_person_attested" ? (recordedByName ?? null) : null,
    medicalClearedAt: iso(record.medicalClearedAt),
    medicalClearedByName: record.medicalClearedAt ? (medicalClearedByName ?? null) : null,
    medicalClearanceDeclinedAt: iso(record.medicalClearanceDeclinedAt),
    medicalClearanceDeclinedByName: record.medicalClearanceDeclinedAt
      ? (medicalClearanceDeclinedByName ?? null)
      : null,
    // Keyed off *either* answer, so a refusal prints its evidence. Narrowing
    // these to `medicalClearedAt` would have left the packet stating "not
    // cleared" with no date, no clinician and no document beside it.
    medicalClearanceEvaluatedOn: answered(record)
      ? (record.medicalClearanceEvaluatedOn ?? null)
      : null,
    medicalClearancePhysicianName: answered(record)
      ? (record.medicalClearancePhysicianName ?? null)
      : null,
    medicalClearanceDocumentOnFile: Boolean(answered(record) && record.medicalClearanceDocumentUrl),
  };
}

/** A superseded referral no physician cleared: what versions 1 to 3 printed as `not_sent`. */
export function isSupersededHold(record: WaiverStateFields | null | undefined): boolean {
  return record?.supersededAt ? isUnclearedReferral(record) : false;
}

/** A physician answered this record, either way. The evidence columns hang off this, not off the verdict. */
function answered(record: WaiverStateFields): boolean {
  return Boolean(record.medicalClearedAt || record.medicalClearanceDeclinedAt);
}
