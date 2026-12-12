import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { includingRemoved, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { waiverIntegrityVerdict } from "@/lib/waivers/waiver-integrity";

type NewWaiverRecord = typeof waiverRecords.$inferInsert;
type WaiverRecordRow = typeof waiverRecords.$inferSelect;
type WaiverTemplateCopy = Pick<
  NewWaiverRecord,
  "templateId" | "templateTitle" | "templateVersion" | "templateGeneration" | "templateBody"
>;
type ProviderStatus = NonNullable<WaiverRecordRow["deliveryProviderStatus"]>;
type Sealed = Parameters<typeof waiverIntegrityVerdict>[0] & {
  integrityHash: string | null;
  integrityVersion: number | null;
};

export async function issueWaiverRecord(
  db: DbExecutor,
  values: Pick<NewWaiverRecord, "id" | "shopId" | "bookingId" | "personId"> & WaiverTemplateCopy,
) {
  const [record] = await db
    .insert(waiverRecords)
    .values(values)
    .returning({ id: waiverRecords.id });
  return record;
}

export async function recordSignedWaiver(
  db: DbExecutor,
  values: NewWaiverRecord & { status: "completed" },
) {
  const [record] = await db.insert(waiverRecords).values(values).returning();
  return record;
}

export async function markWaiverStarted(db: DbExecutor, recordId: string, now: Date) {
  const [saved] = await db
    .update(waiverRecords)
    .set({ startedAt: sql`coalesce(${waiverRecords.startedAt}, ${now})` })
    .where(and(eq(waiverRecords.id, recordId), eq(waiverRecords.status, "pending")))
    .returning({ id: waiverRecords.id });
  return saved;
}

export type WaiverSignature = Pick<
  NewWaiverRecord,
  | "status"
  | "signedName"
  | "signatureMethod"
  | "consentedAt"
  | "signedAt"
  | "medicalAnswers"
  | "medicalReviewRequired"
  | "shopAnswers"
  | "medicalAlert"
  | "signedVia"
  | "completedAt"
  | "guardianName"
  | "guardianRelationship"
  | "guardianEmail"
  | "guardianSignatureMethod"
  | "guardianConsentedAt"
  | "guardianSignedAt"
>;

export async function signPendingWaiver(
  db: DbExecutor,
  recordId: string,
  signature: WaiverSignature,
) {
  const [saved] = await db
    .update(waiverRecords)
    .set(signature)
    .where(and(eq(waiverRecords.id, recordId), eq(waiverRecords.status, "pending")))
    .returning({ id: waiverRecords.id, status: waiverRecords.status });
  return saved;
}

export async function sealWaiverRecord(
  db: DbExecutor,
  recordId: string,
  sealed: Sealed,
  checkedAt: Date,
) {
  await db
    .update(waiverRecords)
    .set({
      integrityHash: sealed.integrityHash,
      integrityVersion: sealed.integrityVersion,
      ...waiverIntegrityVerdict(sealed, checkedAt),
    })
    .where(eq(waiverRecords.id, recordId));
}

export async function recordWaiverSealVerdict(
  db: DbExecutor,
  recordId: string,
  verdict: Pick<NewWaiverRecord, "integrityValid" | "integrityCheckedAt">,
) {
  await db.update(waiverRecords).set(verdict).where(eq(waiverRecords.id, recordId));
}

export type WaiverSupersedeScope =
  | { shopId: string; bookingIds: readonly string[]; exceptPersonId?: string }
  | { shopId: string; unattachedOf: string }
  | { shopId: string; personId: string; recordIds: readonly string[] };

function liveRecordsIn(scope: WaiverSupersedeScope): SQL | undefined {
  if ("bookingIds" in scope) {
    return and(
      eq(waiverRecords.shopId, scope.shopId),
      inArray(waiverRecords.bookingId, [...scope.bookingIds]),
      scope.exceptPersonId ? ne(waiverRecords.personId, scope.exceptPersonId) : undefined,
      isNull(waiverRecords.supersededAt),
    );
  }
  if ("unattachedOf" in scope) {
    return and(
      eq(waiverRecords.shopId, scope.shopId),
      eq(waiverRecords.personId, scope.unattachedOf),
      isNull(waiverRecords.bookingId),
      isNull(waiverRecords.supersededAt),
    );
  }
  return and(
    eq(waiverRecords.shopId, scope.shopId),
    eq(waiverRecords.personId, scope.personId),
    inArray(waiverRecords.id, [...scope.recordIds]),
    isNull(waiverRecords.supersededAt),
  );
}

export async function supersedeLiveWaivers(db: DbExecutor, scope: WaiverSupersedeScope, now: Date) {
  await db.update(waiverRecords).set({ supersededAt: now }).where(liveRecordsIn(scope));
}

export async function retireDeclinedMedicalReview(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; now: Date },
) {
  return db
    .update(waiverRecords)
    .set({ supersededAt: input.now })
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.bookingId, input.bookingId),
        eq(waiverRecords.status, "medical_review"),
        isNotNull(waiverRecords.medicalClearanceDeclinedAt),
        isNull(waiverRecords.medicalClearedAt),
        isNull(waiverRecords.supersededAt),
      ),
    )
    .returning({ personId: waiverRecords.personId });
}

export type MedicalReferralAnswer = Pick<
  NewWaiverRecord,
  | "medicalClearedAt"
  | "medicalClearedByPersonId"
  | "medicalClearanceDeclinedAt"
  | "medicalClearanceDeclinedByPersonId"
  | "medicalClearanceEvaluatedOn"
  | "medicalClearancePhysicianName"
  | "medicalClearanceDocumentFromDiver"
  | "medicalClearanceDocumentUrl"
  | "diverMedicalFormUrl"
>;

export async function answerMedicalReferral(
  db: DbExecutor,
  recordId: string,
  answer: MedicalReferralAnswer,
) {
  const [written] = await db
    .update(waiverRecords)
    .set(answer)
    .where(
      and(
        eq(waiverRecords.id, recordId),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
        isNull(waiverRecords.medicalClearedAt),
      ),
    )
    .returning({ id: waiverRecords.id });
  return written;
}

export async function recordDiverMedicalForm(
  db: DbExecutor,
  record: Pick<WaiverRecordRow, "id" | "shopId">,
  form: { url: string; sentAt: Date },
  readContact: { email: string | null; phone: string | null },
) {
  const [written] = await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: form.url, diverMedicalFormSentAt: form.sentAt })
    .where(
      and(
        eq(waiverRecords.id, record.id),
        eq(waiverRecords.shopId, record.shopId),
        eq(waiverRecords.status, "medical_review"),
        isNull(waiverRecords.supersededAt),
        isNull(waiverRecords.medicalClearedAt),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
        isNull(waiverRecords.anonymizedAt),
        isNull(waiverRecords.diverMedicalFormSentAt),
        sql`exists (select 1 from ${includingRemoved(peopleWithRemoved)} where ${peopleWithRemoved.id} = ${waiverRecords.personId} and ${peopleWithRemoved.shopId} = ${waiverRecords.shopId} and ${peopleWithRemoved.email} is not distinct from ${readContact.email} and ${peopleWithRemoved.phone} is not distinct from ${readContact.phone})`,
      ),
    )
    .returning({ id: waiverRecords.id });
  return written;
}

export async function releaseDiverMedicalFormFrom(
  db: DbExecutor,
  input: { recordId: string; shopId: string; url: string },
) {
  const [moved] = await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: null })
    .where(
      and(
        eq(waiverRecords.id, input.recordId),
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.diverMedicalFormUrl, input.url),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .returning({ id: waiverRecords.id });
  return moved;
}

export async function withdrawDiverMedicalForm(db: DbExecutor, recordId: string) {
  await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: null, diverMedicalFormSentAt: null })
    .where(eq(waiverRecords.id, recordId));
}

export type WaiverDeliveryAttempt = Pick<
  NewWaiverRecord,
  | "deliveryStatus"
  | "deliveryProviderMessageId"
  | "deliveryProviderStatus"
  | "deliveryProviderStatusAt"
  | "deliveryError"
>;

export async function recordWaiverDeliveryAttempt(
  db: DbExecutor,
  target: { recordId: string; shopId: string; personId?: string },
  attempt: WaiverDeliveryAttempt,
) {
  const [owned] = await db
    .update(waiverRecords)
    .set(attempt)
    .where(
      and(
        eq(waiverRecords.id, target.recordId),
        eq(waiverRecords.shopId, target.shopId),
        ...(target.personId ? [eq(waiverRecords.personId, target.personId)] : []),
      ),
    )
    .returning({ id: waiverRecords.id });
  return owned;
}

export async function recordWaiverProviderStatus(
  db: DbExecutor,
  input: {
    providerMessageId: string;
    shopId?: string;
    status: ProviderStatus;
    occurredAt: Date;
    detail: string | null;
    softerVerdictKeeps?: readonly ProviderStatus[];
  },
) {
  const [updated] = await db
    .update(waiverRecords)
    .set({
      deliveryProviderStatus: input.status,
      deliveryProviderStatusAt: input.occurredAt,
      deliveryError: input.detail,
    })
    .where(
      and(
        eq(waiverRecords.deliveryProviderMessageId, input.providerMessageId),
        ...(input.shopId ? [eq(waiverRecords.shopId, input.shopId)] : []),
        or(
          isNull(waiverRecords.deliveryProviderStatusAt),
          lte(waiverRecords.deliveryProviderStatusAt, input.occurredAt),
        ),
        input.softerVerdictKeeps
          ? or(
              isNull(waiverRecords.deliveryProviderStatus),
              notInArray(waiverRecords.deliveryProviderStatus, [...input.softerVerdictKeeps]),
            )
          : undefined,
      ),
    )
    .returning({ id: waiverRecords.id });
  return updated;
}

export async function moveUnsignedWaiverLinks(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingIds: readonly string[];
    fromPersonId: string;
    toPersonId: string;
    actorPersonId: string;
    now: Date;
  },
) {
  return db
    .update(waiverRecords)
    .set({
      personId: input.toPersonId,
      deliveryError: null,
      deliveryProviderMessageId: null,
      deliveryProviderStatus: null,
      deliveryProviderStatusAt: null,
      movedFromPersonId: input.fromPersonId,
      movedAt: input.now,
      movedByPersonId: input.actorPersonId,
    })
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        inArray(waiverRecords.bookingId, [...input.bookingIds]),
        eq(waiverRecords.personId, input.fromPersonId),
        isNull(waiverRecords.signedAt),
        isNull(waiverRecords.integrityHash),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .returning({ id: waiverRecords.id });
}

export async function refileWaiverRecord(
  db: DbExecutor,
  input: {
    shopId: string;
    record: Pick<WaiverRecordRow, "id" | "status" | "bookingId" | "supersededAt">;
    moved: Sealed &
      Pick<WaiverRecordRow, "personId" | "movedFromPersonId" | "movedAt" | "movedByPersonId">;
    now: Date;
  },
) {
  const { moved, record } = input;
  const unsignedLinkOfNoSeat =
    record.status === "pending" && record.bookingId === null && !record.supersededAt;
  await db
    .update(waiverRecords)
    .set({
      personId: moved.personId,
      movedFromPersonId: moved.movedFromPersonId,
      movedAt: moved.movedAt,
      movedByPersonId: moved.movedByPersonId,
      ...(unsignedLinkOfNoSeat ? { supersededAt: input.now } : {}),
      integrityHash: moved.integrityHash,
      integrityVersion: moved.integrityVersion,
      ...waiverIntegrityVerdict(moved, input.now),
    })
    .where(and(eq(waiverRecords.id, record.id), eq(waiverRecords.shopId, input.shopId)));
}

export async function eraseWaiverRecord(
  db: DbExecutor,
  record: Pick<WaiverRecordRow, "id" | "status" | "supersededAt">,
  input: { now: Date; actorPersonId: string | null },
) {
  const [stripped] = await db
    .update(waiverRecords)
    .set({
      signedName: null,
      medicalAnswers: null,
      shopAnswers: null,
      medicalAlert: null,
      guardianName: null,
      guardianEmail: null,
      deliveryError: null,
      importedFromLabel: null,
      importSourceDocumentUrl: null,
      importSourceMedicalDocumentUrl: null,
      medicalClearanceDocumentUrl: null,
      diverMedicalFormUrl: null,
      startedAt: null,
      supersededAt:
        record.status === "pending" && !record.supersededAt ? input.now : record.supersededAt,
      anonymizedAt: input.now,
      anonymizedByPersonId: input.actorPersonId,
    })
    .where(eq(waiverRecords.id, record.id))
    .returning();
  return stripped;
}

export async function eraseWaiverGuardianEmail(
  db: DbExecutor,
  input: { shopId: string; recordId: string; actorPersonId: string; now: Date; written: Sealed },
) {
  await db
    .update(waiverRecords)
    .set({
      guardianEmail: null,
      guardianEmailErasedAt: input.now,
      guardianEmailErasedByPersonId: input.actorPersonId,
      integrityHash: input.written.integrityHash,
      integrityVersion: input.written.integrityVersion,
      ...waiverIntegrityVerdict(input.written, input.now),
    })
    .where(and(eq(waiverRecords.id, input.recordId), eq(waiverRecords.shopId, input.shopId)));
}

export async function forgetWaiverMessageIds(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    forgotten: (column: AnyPgColumn) => SQL;
    unforgotten: (column: AnyPgColumn) => SQL | undefined;
  },
) {
  await db
    .update(waiverRecords)
    .set({ deliveryProviderMessageId: input.forgotten(waiverRecords.deliveryProviderMessageId) })
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.personId, input.personId),
        input.unforgotten(waiverRecords.deliveryProviderMessageId),
      ),
    );
}
