import { getTableColumns } from "drizzle-orm";
import { waiverRecords } from "@/db/schema";
import type { WaiverSealedField } from "@/lib/waivers/waiver-integrity";
import type { WaiverStateFields } from "@/lib/waivers/waivers";

/**
 * **A waiver record as every status read needs it**: every column except the ones only the signing
 * page, the signed
 * copy and the integrity audit read.
 *
 * - `templateBody` — the full release text as signed, the widest column on the
 *   row and the one a roster, a readiness pass or a booking handoff never
 *   shows. The signed copy (`getSignedWaiverRecordForShop`) and the
 *   integrity audit read it through {@link WAIVER_SEALED_COLUMNS}, because
 *   the seal covers it.
 * - `shopAnswers` — the shop's own questions as answered. They inform and
 *   never gate, so no status read, roster or manifest has a use for them; the
 *   signed record reads them through {@link WAIVER_SEALED_COLUMNS}, because
 *   the seal covers them.
 * - `medicalAlert` — the diver's medical alert for the crew, medical-class
 *   free text that informs and never gates. Only its own readers see it
 *   (`src/db/safety/medical-alerts.ts`, behind `canReadMedicalAlert`) and the signed
 *   record through {@link WAIVER_SEALED_COLUMNS}; a roster or readiness pass
 *   that carried it would hand it to every staffer.
 * - `integrityHash` — only the integrity check reads the seal, through
 *   {@link WAIVER_SEALED_COLUMNS}.
 *
 * `medicalAnswers` stays: the roster's medical-hold summary
 * (`flaggedMedicalPrompts`) reads it on a `medical_review` record.
 *
 * The narrowing is in the type too: a reader that starts needing one of these
 * fails to compile rather than reading `undefined`.
 */
const {
  templateBody: _templateBody,
  shopAnswers: _shopAnswers,
  medicalAlert: _medicalAlert,
  integrityHash: _integrityHash,
  ...stateColumns
} = getTableColumns(waiverRecords);

export const WAIVER_STATE_COLUMNS = stateColumns;

/**
 * One waiver record read through {@link WAIVER_STATE_COLUMNS} — the shape the
 * status rules in `src/lib/waivers/waivers.ts` decide from. A reader annotated with it
 * fails to compile if the column list above ever drops a field those rules
 * read.
 */
export type WaiverStateRecord = WaiverStateFields;

const allColumns = getTableColumns(waiverRecords);

/**
 * **A waiver record as the integrity readers need it**: every column
 * any seal version covers, and the seal (`WAIVER_SEALED_FIELDS`,
 * src/lib/waivers/waiver-integrity.ts). Never the bearer token, the unsigned draft,
 * the delivery columns or the shop's later acts on the row, none of which a
 * seal covers or a signature log shows.
 */
export const WAIVER_SEALED_COLUMNS = {
  id: allColumns.id,
  shopId: allColumns.shopId,
  bookingId: allColumns.bookingId,
  personId: allColumns.personId,
  templateId: allColumns.templateId,
  templateTitle: allColumns.templateTitle,
  templateVersion: allColumns.templateVersion,
  templateBody: allColumns.templateBody,
  status: allColumns.status,
  signedName: allColumns.signedName,
  signatureMethod: allColumns.signatureMethod,
  recordedByPersonId: allColumns.recordedByPersonId,
  consentedAt: allColumns.consentedAt,
  signedAt: allColumns.signedAt,
  medicalAnswers: allColumns.medicalAnswers,
  medicalReviewRequired: allColumns.medicalReviewRequired,
  shopAnswers: allColumns.shopAnswers,
  medicalAlert: allColumns.medicalAlert,
  signedVia: allColumns.signedVia,
  guardianName: allColumns.guardianName,
  guardianRelationship: allColumns.guardianRelationship,
  guardianEmail: allColumns.guardianEmail,
  guardianSignatureMethod: allColumns.guardianSignatureMethod,
  guardianConsentedAt: allColumns.guardianConsentedAt,
  guardianSignedAt: allColumns.guardianSignedAt,
  completedAt: allColumns.completedAt,
  importedFromLabel: allColumns.importedFromLabel,
  importSourceDocumentUrl: allColumns.importSourceDocumentUrl,
  importSourceMedicalDocumentUrl: allColumns.importSourceMedicalDocumentUrl,
  createdAt: allColumns.createdAt,
  anonymizedAt: allColumns.anonymizedAt,
  anonymizedByPersonId: allColumns.anonymizedByPersonId,
  movedFromPersonId: allColumns.movedFromPersonId,
  movedAt: allColumns.movedAt,
  movedByPersonId: allColumns.movedByPersonId,
  guardianEmailErasedAt: allColumns.guardianEmailErasedAt,
  guardianEmailErasedByPersonId: allColumns.guardianEmailErasedByPersonId,
  integrityHash: allColumns.integrityHash,
  integrityVersion: allColumns.integrityVersion,
  medicalClearedAt: allColumns.medicalClearedAt,
  medicalClearedByPersonId: allColumns.medicalClearedByPersonId,
  medicalClearanceDeclinedAt: allColumns.medicalClearanceDeclinedAt,
  medicalClearanceDeclinedByPersonId: allColumns.medicalClearanceDeclinedByPersonId,
  medicalClearanceEvaluatedOn: allColumns.medicalClearanceEvaluatedOn,
  medicalClearancePhysicianName: allColumns.medicalClearancePhysicianName,
  medicalClearanceDocumentFromDiver: allColumns.medicalClearanceDocumentFromDiver,
} satisfies Record<WaiverSealedField, unknown>;
