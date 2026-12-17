import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  cards,
  certificationJuniorReviews,
  courseFormRecords,
  formDrafts,
  waiverDeliveries,
  waiverRecords,
  waiverSealAcknowledgements,
} from "@/db/schema/index";
import { clearWaiverDrafts } from "@/db/waivers/waiver-drafts";
import { eraseWaiverRecordsOf, recordKeyOf, sealWaiverRecord } from "@/db/waivers/waiver-records";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import {
  buddyMemberNameMatch,
  erasablePhoneDigits,
  logFuzzyMatch,
} from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";
import {
  COURSE_FORM_INTEGRITY_VERSION_ERASED,
  courseFormSeal,
  verifyCourseFormIntegrity,
} from "@/lib/training/course-form-integrity";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_ERASED,
} from "@/lib/waivers/waiver-integrity";

export async function scrubWaiverRecords(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now, retire } = ctx;
  const waiverRows = await tx
    .select()
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, shopId), eq(waiverRecords.personId, personId)));

  // What any door typed into these releases and never signed.
  await clearWaiverDrafts(
    tx,
    shopId,
    waiverRows.map((record) => record.id),
  );

  for (const record of waiverRows) {
    await retire("waiver_document", record.importSourceDocumentUrl);
    await retire("waiver_document", record.importSourceMedicalDocumentUrl);
    // The physician's document goes; the fact of the clearance is the shop's record and stays.
    await retire("waiver_document", record.medicalClearanceDocumentUrl);
    // The signed doctor's form still unanswered.
    await retire("waiver_document", record.diverMedicalFormUrl);
  }

  const sealedBeforeStrip = new Set(
    waiverRows
      .filter((record) => verifyWaiverIntegrity(record) === "valid")
      .map((record) => record.id),
  );
  const strippedRows = await eraseWaiverRecordsOf(
    tx,
    { shopId, personId },
    { now, actorPersonId: ctx.actorPersonId },
  );
  for (const stripped of strippedRows) {
    // Only a record whose seal verified before the strip is re-sealed: never manufacture assurance for an
    // unsealed record or launder a tampered one (as `refileWaiverRecords`). The cached verdict is re-written.
    const sealed = sealedBeforeStrip.has(stripped.id)
      ? {
          ...stripped,
          integrityHash: computeWaiverIntegrityHash(stripped, WAIVER_INTEGRITY_VERSION_ERASED),
          integrityVersion: WAIVER_INTEGRITY_VERSION_ERASED,
        }
      : stripped;
    await sealWaiverRecord(tx, recordKeyOf(stripped), sealed, now);
  }

  // A manager's note on a broken seal may restate medical answers: the words go, who and when stay.
  if (waiverRows.length > 0) {
    await tx
      .update(waiverSealAcknowledgements)
      .set({ note: REDACTED_TEXT })
      .where(
        and(
          eq(waiverSealAcknowledgements.shopId, shopId),
          inArray(
            waiverSealAcknowledgements.waiverRecordId,
            waiverRows.map((record) => record.id),
          ),
        ),
      );
  }

  // Per-channel bounce text (ADR 20260820-waiver-delivery-is-per-channel), swept by waiver record: a diver
  // with no seat still has a release.
  const waiverRecordIds = waiverRows.map((record) => record.id);
  if (waiverRecordIds.length > 0) {
    await tx
      .update(waiverDeliveries)
      .set({ detail: null })
      .where(
        and(
          eq(waiverDeliveries.shopId, shopId),
          inArray(waiverDeliveries.waiverRecordId, waiverRecordIds),
          isNotNull(waiverDeliveries.detail),
        ),
      );
  }
  return [];
}

export async function scrubCourseFormRecords(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now } = ctx;
  // The typed and guardian names go; that a form was signed, which version, how and when stays
  // (ADR 20261008-course-forms). Re-sealed as version 2 only over a record that verified the moment before.
  const formRecords = await tx
    .select()
    .from(courseFormRecords)
    .where(and(eq(courseFormRecords.shopId, shopId), eq(courseFormRecords.personId, personId)));
  for (const record of formRecords) {
    const stripped = {
      ...record,
      signedName: null,
      guardianName: null,
      anonymizedAt: now,
      anonymizedByPersonId: ctx.actorPersonId,
    };
    const reseal =
      verifyCourseFormIntegrity(record) === "valid"
        ? courseFormSeal(stripped, COURSE_FORM_INTEGRITY_VERSION_ERASED)
        : {};
    await tx
      .update(courseFormRecords)
      .set({
        signedName: null,
        guardianName: null,
        anonymizedAt: now,
        anonymizedByPersonId: ctx.actorPersonId,
        ...reseal,
      })
      .where(and(eq(courseFormRecords.id, record.id), eq(courseFormRecords.shopId, shopId)));
  }
  return [];
}

export async function scrubCertificationEvidence(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, now } = ctx;
  // The sighting survives, the agency number does not. Archiving frees the number's partial unique index.
  const personCards = await tx
    .select()
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.personId, personId)));
  await tx
    .delete(certificationJuniorReviews)
    .where(
      and(
        eq(certificationJuniorReviews.shopId, shopId),
        eq(certificationJuniorReviews.personId, personId),
      ),
    );
  // Every kind of card at once; the level-only columns are already null on the others.
  if (personCards.length)
    await tx
      .update(cards)
      .set({
        identifier: sql<string>`'redacted-' || gen_random_uuid()::text`,
        // The diver's own claimed number, which a staffer never overwrote.
        declaredIdentifier: null,
        reviewNote: null,
        importedFromLabel: null,
        juniorStatus: null,
        juniorStatusVerifiedAt: null,
        juniorStatusVerifiedByPersonId: null,
        deletedAt: sql`coalesce(${cards.deletedAt}, ${now.toISOString()}::timestamptz)`,
        deletionKind: "system",
      })
      .where(
        inArray(
          cards.id,
          personCards.map((card) => card.id),
        ),
      );
  return [];
}

export async function scrubUnfinishedForms(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId } = ctx;
  // A `new_diver` draft holds a person's details under the author's `person_id`, and the weekly prune
  // can let it outlive an erasure by days. Deleted, not redacted: the row is the unit about somebody.
  // All three handles, because `people.email` is nullable; the name (NOT NULL) makes the sweep unconditional.
  // Each over-reaches as it does elsewhere and is counted separately.
  const draftHandles: { predicate: string; match: SQL }[] = [];
  if (ctx.email) {
    draftHandles.push({
      predicate: "form_draft_address",
      match: sql`lower(field.value) = ${ctx.email.toLowerCase()}`,
    });
  }
  const draftPhoneDigits = erasablePhoneDigits(ctx.phone);
  if (draftPhoneDigits) {
    draftHandles.push({
      predicate: "form_draft_phone",
      match: sql`regexp_replace(field.value, '\\D', '', 'g') = ${draftPhoneDigits}`,
    });
  }
  const draftNameMatch = buddyMemberNameMatch(ctx.fullName);
  if (draftNameMatch) {
    draftHandles.push({
      predicate: "form_draft_name",
      match: sql`field.value ~* ${draftNameMatch}`,
    });
  }
  for (const handle of draftHandles) {
    const dropped = await tx
      .delete(formDrafts)
      .where(
        and(
          eq(formDrafts.shopId, shopId),
          // `jsonb_typeof` inside the argument: Postgres does not promise `and` order, and a non-object would
          // throw inside the one erasure transaction.
          sql`exists (
            select 1 from jsonb_each_text(
              case when jsonb_typeof(${formDrafts.fields}) = 'object'
                then ${formDrafts.fields} else '{}'::jsonb end
            ) as field(name, value)
            where ${handle.match}
          )`,
        ),
      )
      .returning({ id: formDrafts.id });
    logFuzzyMatch(ctx, handle.predicate, dropped.length);
  }
  return [];
}
