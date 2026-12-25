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
import { firstRow } from "@/lib/platform/must-exist";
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

export type WaiverRecordKey = { shopId: string; waiverRecordId: string };

type WaiverSeat = { id?: string; shopId: string; bookingId: string | null; personId: string };

export const recordKeyOf = (record: { id: string; shopId: string }): WaiverRecordKey => ({
  shopId: record.shopId,
  waiverRecordId: record.id,
});

const theRecord = (key: WaiverRecordKey) =>
  and(eq(waiverRecords.id, key.waiverRecordId), eq(waiverRecords.shopId, key.shopId));

export async function issueWaiverRecord(db: DbExecutor, values: WaiverSeat & WaiverTemplateCopy) {
  return firstRow(
    await db.insert(waiverRecords).values(values).returning({ id: waiverRecords.id }),
    "the release just opened",
  );
}

export async function recordSignedWaiver(
  db: DbExecutor,
  shopId: string,
  values: Omit<NewWaiverRecord, "shopId"> & { status: "completed" },
) {
  return firstRow(
    await db
      .insert(waiverRecords)
      .values({ ...values, shopId })
      .returning(),
    "the signed release just recorded",
  );
}

export async function markWaiverStarted(db: DbExecutor, record: WaiverRecordKey, now: Date) {
  const [saved] = await db
    .update(waiverRecords)
    .set({ startedAt: sql`coalesce(${waiverRecords.startedAt}, ${now})` })
    .where(and(theRecord(record), eq(waiverRecords.status, "pending")))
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
  record: WaiverRecordKey,
  signature: WaiverSignature,
) {
  const [saved] = await db
    .update(waiverRecords)
    .set(signature)
    .where(and(theRecord(record), eq(waiverRecords.status, "pending")))
    .returning();
  return saved;
}

export async function sealWaiverRecord(
  db: DbExecutor,
  record: WaiverRecordKey,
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
    .where(theRecord(record));
}

export async function recordWaiverSealVerdict(
  db: DbExecutor,
  record: WaiverRecordKey,
  verdict: Pick<NewWaiverRecord, "integrityValid" | "integrityCheckedAt">,
) {
  await db.update(waiverRecords).set(verdict).where(theRecord(record));
}

export type WaiverSupersedeScope =
  | { shopId: string; bookingIds: readonly string[]; exceptPersonId?: string }
  | { shopId: string; unattachedOf: string }
  | { shopId: string; pendingOf: string }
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
  if ("pendingOf" in scope) {
    return and(
      eq(waiverRecords.shopId, scope.shopId),
      eq(waiverRecords.personId, scope.pendingOf),
      eq(waiverRecords.status, "pending"),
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
  input: { shopId: string; now: Date } & ({ bookingId: string } | { personId: string }),
) {
  return db
    .update(waiverRecords)
    .set({ supersededAt: input.now })
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        "bookingId" in input
          ? eq(waiverRecords.bookingId, input.bookingId)
          : eq(waiverRecords.personId, input.personId),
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
  record: WaiverRecordKey,
  answer: MedicalReferralAnswer,
) {
  const [written] = await db
    .update(waiverRecords)
    .set(answer)
    .where(
      and(
        theRecord(record),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
        isNull(waiverRecords.medicalClearedAt),
      ),
    )
    .returning({ id: waiverRecords.id });
  return written;
}

export async function recordDiverMedicalForm(
  db: DbExecutor,
  record: WaiverRecordKey,
  form: { url: string; sentAt: Date },
  readContact: { email: string | null; phone: string | null },
) {
  const [written] = await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: form.url, diverMedicalFormSentAt: form.sentAt })
    .where(
      and(
        theRecord(record),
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
  record: WaiverRecordKey,
  url: string,
) {
  const [moved] = await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: null })
    .where(
      and(
        theRecord(record),
        eq(waiverRecords.diverMedicalFormUrl, url),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .returning({ id: waiverRecords.id });
  return moved;
}

export async function withdrawDiverMedicalForm(db: DbExecutor, record: WaiverRecordKey) {
  await db
    .update(waiverRecords)
    .set({ diverMedicalFormUrl: null, diverMedicalFormSentAt: null })
    .where(theRecord(record));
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
  target: WaiverRecordKey & { personId?: string },
  attempt: WaiverDeliveryAttempt,
) {
  const [owned] = await db
    .update(waiverRecords)
    .set(attempt)
    .where(
      and(
        theRecord(target),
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

const supersededIfStillPending = (now: Date, ofNoSeat: boolean) =>
  sql`case when ${waiverRecords.status} = 'pending' and ${waiverRecords.supersededAt} is null${ofNoSeat ? sql` and ${waiverRecords.bookingId} is null` : sql``} then ${now}::timestamptz else ${waiverRecords.supersededAt} end`;

export async function refileWaiverRecord(
  db: DbExecutor,
  record: WaiverRecordKey,
  input: {
    moved: Sealed &
      Pick<WaiverRecordRow, "personId" | "movedFromPersonId" | "movedAt" | "movedByPersonId">;
    now: Date;
  },
) {
  const { moved } = input;
  await db
    .update(waiverRecords)
    .set({
      personId: moved.personId,
      movedFromPersonId: moved.movedFromPersonId,
      movedAt: moved.movedAt,
      movedByPersonId: moved.movedByPersonId,
      supersededAt: supersededIfStillPending(input.now, true),
      integrityHash: moved.integrityHash,
      integrityVersion: moved.integrityVersion,
      ...waiverIntegrityVerdict(moved, input.now),
    })
    .where(theRecord(record));
}

export async function eraseWaiverRecordsOf(
  db: DbExecutor,
  diver: { shopId: string; personId: string },
  input: { now: Date; actorPersonId: string | null },
) {
  return db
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
      supersededAt: supersededIfStillPending(input.now, false),
      anonymizedAt: input.now,
      anonymizedByPersonId: input.actorPersonId,
    })
    .where(and(eq(waiverRecords.shopId, diver.shopId), eq(waiverRecords.personId, diver.personId)))
    .returning();
}

export async function eraseWaiverGuardianEmail(
  db: DbExecutor,
  record: WaiverRecordKey,
  input: { actorPersonId: string; now: Date; written: Sealed },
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
    .where(theRecord(record));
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
