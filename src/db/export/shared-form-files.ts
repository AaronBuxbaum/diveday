import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { verifyCourseFormIntegrity } from "@/lib/training/course-form-integrity";
import { type ShopRow, sharedFile } from "./shared-files";

// Diver: medical_answers is deliberately absent — see the module docblock.
export const WAIVER_RECORDS_CSV = sharedFile<ShopRow<"waiverRows">>({
  file: "waiver_records.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "template_id", in: "shop", value: (row) => row.templateId },
    { header: "template_title", in: "both", value: (row) => row.templateTitle },
    { header: "template_version", in: "both", value: (row) => row.templateVersion },
    { header: "template_generation", in: "shop", value: (row) => row.templateGeneration },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "signed_name", in: "both", value: (row) => row.signedName },
    { header: "signature_method", in: "both", value: (row) => row.signatureMethod },
    // Which kind of door signed it: a kind, never a link.
    { header: "signed_via", in: "both", value: (row) => row.signedVia },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.recordedByPersonId ? personName.get(row.recordedByPersonId) : null,
    },
    { header: "started_at", in: "both", value: (row) => row.startedAt },
    { header: "consented_at", in: "both", value: (row) => row.consentedAt },
    { header: "signed_at", in: "both", value: (row) => row.signedAt },
    { header: "completed_at", in: "both", value: (row) => row.completedAt },
    { header: "medical_review_required", in: "both", value: (row) => row.medicalReviewRequired },
    {
      header: "medical_answers",
      in: "both",
      value: (row) => (row.medicalAnswers ? JSON.stringify(row.medicalAnswers) : null),
    },
    // The shop's own questions as asked, with the diver's answers
    // (glossary *Shop question*). Inside the v1 seal when present, so a
    // destination re-verifying the hash needs them. Not withheld
    // (H-20261025-per-diver-record-export): on a seat still held
    // over who is in it the staff card withholds them because they may not be
    // this diver's, and the diver's bundle has no way to tell a held seat, so
    // free text somebody else typed must not travel in it.
    {
      header: "shop_answers",
      in: "shop",
      value: (row) => (row.shopAnswers ? JSON.stringify(row.shopAnswers) : null),
    },
    // The medical alert for the crew (glossary *Medical alert for the crew*):
    // the diver's own health words, inside the v1 seal when
    // present, so a destination re-verifying the hash needs it. In both
    // bundles, as `medical_answers` is: medical text is not treated specially
    // in an export.
    {
      header: "medical_alert",
      in: "both",
      value: (row) => row.medicalAlert,
    },
    // The physician clearance that ends a medical hold.
    // Its *document* is deliberately not here — see `exportWithout` in
    // src/db/schema/facts/waivers.ts — but the fact and its accountable staff
    // member are the shop's own evidence, and a restore that lost them
    // would re-block every cleared diver with no record of who cleared
    // them or when the physician evaluated them.
    // The clearance is the diver's own fact — a physician evaluated
    // them and the shop recorded it — so it belongs in their bundle,
    // with the answers behind it. The staff member who
    // recorded it is named for the same reason `recorded_by_name` is.
    { header: "medical_cleared_at", in: "both", value: (row) => row.medicalClearedAt },
    {
      header: "medical_cleared_by_person_id",
      in: "shop",
      value: (row) => row.medicalClearedByPersonId,
    },
    {
      header: "medical_cleared_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.medicalClearedByPersonId ? personName.get(row.medicalClearedByPersonId) : null,
    },
    // The same act with the opposite answer, exported for
    // the same reason and with more force: a refusal is the record of
    // why a diver stayed ashore, and a restore that lost it would show
    // the destination a diver still "awaiting" an answer that arrived
    // months ago. Its document is excluded exactly as the clearance's
    // is; the fact and its accountable staff member are the shop's own.
    // And the refusal, which is the diver's own fact more
    // plainly than the clearance is: it is the finding that kept them
    // off a boat, and a subject-access bundle that withheld it would be
    // hiding from somebody the one record they are most entitled to.
    {
      header: "medical_clearance_declined_at",
      in: "both",
      value: (row) => row.medicalClearanceDeclinedAt,
    },
    {
      header: "medical_clearance_declined_by_person_id",
      in: "shop",
      value: (row) => row.medicalClearanceDeclinedByPersonId,
    },
    {
      header: "medical_clearance_declined_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.medicalClearanceDeclinedByPersonId
          ? personName.get(row.medicalClearanceDeclinedByPersonId)
          : null,
    },
    {
      header: "medical_clearance_evaluated_on",
      in: "both",
      value: (row) => row.medicalClearanceEvaluatedOn,
    },
    {
      header: "medical_clearance_physician_name",
      in: "both",
      value: (row) => row.medicalClearancePhysicianName,
    },
    // Whether the evaluation on file is the form the diver sent, accepted by
    // staff, so a destination never reads it as staff-sourced.
    {
      header: "medical_clearance_document_from_diver",
      in: "both",
      value: (row) => row.medicalClearanceDocumentFromDiver,
    },
    // When the diver sent their signed doctor's form from the doctor's page
    //. The fact travels; the file does not, for the reason
    // `medical_clearance_document_url` does not (`index.test.ts`).
    {
      header: "diver_medical_form_sent_at",
      in: "both",
      value: (row) => row.diverMedicalFormSentAt,
    },
    // The guardian's half of a minor's release (ADR
    // 20260907-guardian-co-signature): who co-signed, as what, how,
    // and when. Inside the seal, so a destination that re-verified the
    // hash without them would read every minor's release as tampered.
    // Who co-signed, when the diver was a minor: the guardian's name
    // and email are a third party's personal data, but they are on
    // *this diver's* release, which is the record the subject-access
    // bundle exists to hand over whole (ADR 20260907-guardian-co-signature).
    { header: "guardian_name", in: "both", value: (row) => row.guardianName },
    { header: "guardian_relationship", in: "both", value: (row) => row.guardianRelationship },
    { header: "guardian_email", in: "both", value: (row) => row.guardianEmail },
    {
      header: "guardian_signature_method",
      in: "both",
      value: (row) => row.guardianSignatureMethod,
    },
    { header: "guardian_consented_at", in: "both", value: (row) => row.guardianConsentedAt },
    { header: "guardian_signed_at", in: "both", value: (row) => row.guardianSignedAt },
    { header: "integrity_hash", in: "shop", value: (row) => row.integrityHash },
    { header: "integrity_version", in: "shop", value: (row) => row.integrityVersion },
    { header: "superseded_at", in: "both", value: (row) => row.supersededAt },
    { header: "imported_from_label", in: "shop", value: (row) => row.importedFromLabel },
    {
      header: "import_source_document_url",
      in: "shop",
      value: (row) => row.importSourceDocumentUrl,
    },
    {
      header: "import_source_medical_document_url",
      in: "both",
      value: (row) => row.importSourceMedicalDocumentUrl,
    },
    // Which seal the row's `integrity_hash` is over: version 2 means
    // this release was stripped when its diver was erased, and the
    // signature and medical answers above are blank by decision rather
    // than by omission (ADR 20260802-diver-data-erasure).
    { header: "anonymized_at", in: "shop", value: (row) => row.anonymizedAt },
    { header: "anonymized_by_person_id", in: "shop", value: (row) => row.anonymizedByPersonId },
    // Version 3: the release followed its seat to a new diver record
    //. Inside the seal with `person_id`.
    { header: "moved_from_person_id", in: "shop", value: (row) => row.movedFromPersonId },
    { header: "moved_at", in: "shop", value: (row) => row.movedAt },
    { header: "moved_by_person_id", in: "shop", value: (row) => row.movedByPersonId },
    // Version 4: the guardian asked for their address to be erased and
    // the shop did (H-20261007-guardian-email-erasure). Inside the seal, so a
    // destination re-verifying it needs both.
    { header: "guardian_email_erased_at", in: "shop", value: (row) => row.guardianEmailErasedAt },
    {
      header: "guardian_email_erased_by_person_id",
      in: "shop",
      value: (row) => row.guardianEmailErasedByPersonId,
    },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: { rows: ({ waiverRows }) => waiverRows, note: EXPORT_FILE_NOTES["waiver_records.csv"] },
  diver: {
    rows: ({ waiverRows }) => waiverRows,
    note: "Waiver evidence this diver signed. Medical answers are withheld pending a legal review of subject-access scope.",
  },
});

export const COURSE_FORM_RECORDS_CSV = sharedFile<ShopRow<"courseFormRecordRows">>({
  file: "course_form_records.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "form_id", in: "shop", value: (row) => row.formId },
    { header: "form_version_id", in: "shop", value: (row) => row.formVersionId },
    { header: "form_title", in: "both", value: (row) => row.formTitle },
    { header: "form_version", in: "both", value: (row) => row.formVersion },
    { header: "course_title", in: "both", value: (row) => row.courseTitle },
    { header: "trip_id", in: "both", value: (row) => row.tripId },
    // The charter seat a training-dive signature came through.
    { header: "signed_via_booking_id", in: "both", value: (row) => row.signedViaBookingId },
    { header: "instructor_names", in: "both", value: (row) => row.instructorNames },
    { header: "paper_signed_on", in: "both", value: (row) => row.paperSignedOn },
    { header: "signed_name", in: "both", value: (row) => row.signedName },
    { header: "signature_method", in: "both", value: (row) => row.signatureMethod },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "both",
      value: (row, { personName }) =>
        row.recordedByPersonId ? personName.get(row.recordedByPersonId) : null,
    },
    { header: "consented_at", in: "both", value: (row) => row.consentedAt },
    { header: "signed_at", in: "both", value: (row) => row.signedAt },
    // A minor's form names the guardian who co-signed it, on this diver's
    // own record — handed over whole, as the release's guardian is.
    { header: "guardian_name", in: "both", value: (row) => row.guardianName },
    { header: "guardian_relationship", in: "both", value: (row) => row.guardianRelationship },
    {
      header: "guardian_signature_method",
      in: "both",
      value: (row) => row.guardianSignatureMethod,
    },
    { header: "guardian_consented_at", in: "both", value: (row) => row.guardianConsentedAt },
    { header: "guardian_signed_at", in: "both", value: (row) => row.guardianSignedAt },
    { header: "anonymized_at", in: "shop", value: (row) => row.anonymizedAt },
    { header: "anonymized_by_person_id", in: "shop", value: (row) => row.anonymizedByPersonId },
    // The seal and, beside it, what it says at the moment of export
    //: `valid`, `invalid` or `unsealed`.
    { header: "integrity_hash", in: "shop", value: (row) => row.integrityHash },
    { header: "integrity_version", in: "shop", value: (row) => row.integrityVersion },
    { header: "integrity_check", in: "shop", value: (row) => verifyCourseFormIntegrity(row) },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "form_body", in: "both", value: (row) => row.formBody },
  ],
  shop: {
    rows: ({ courseFormRecordRows }) => courseFormRecordRows,
    note: EXPORT_FILE_NOTES["course_form_records.csv"],
  },
  diver: {
    rows: ({ courseFormRecordRows }) => courseFormRecordRows,
    note: "Each course form this diver signed, with the words exactly as they read when signed.",
  },
});
