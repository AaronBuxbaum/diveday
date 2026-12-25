/**
 * Diver erasure (ADR 20260802-diver-data-erasure): anonymize and keep. Destroys identity and medical
 * content, keeps the evidence skeleton of every signed release, and re-seals it under integrity version 2
 * so it reads as erased rather than tampered.
 * 1. One way: `people_anonymized_stays_removed` makes an erased row impossible to restore.
 * 2. Owner only, re-read live here, never yourself, and never a staff member.
 * 3. Blobs go through the media-deletion ledger (ADR 20260723-media-validation-and-deletion).
 * 4. The processor is erased too, and what cannot be is recorded (ADR 20260803-processor-erasure-obligations).
 *    Stripe calls run after commit and can never fail the erasure.
 * The scrub is one transaction: a partial erasure is the worst outcome.
 */

import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import type { AppDb, AppTransaction } from "@/db/client";
import { customerProviderFromEnvironment } from "@/db/money/stripe-providers";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import {
  type DeleteFn,
  queueMediaDeletion,
  retryMediaDeletion,
} from "@/db/platform/media-deletions";
import { asText } from "@/db/platform/sql-values";
import { crewMarks } from "@/db/schema";
import type { ProcessorErasureObligation } from "@/db/schema/index";
import {
  bookings,
  incidentAlertRecipients,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
  includingRemoved,
  mediaDeletionAttempts,
  people,
  peopleWithRemoved,
  personRoles,
  privatePersonPhotoUploads,
  shops,
  tripAssignments,
  userAccounts,
  waiverRecords,
} from "@/db/schema/index";
import { voidWalletPassesForPerson } from "@/features/boarding/wallet-pass";
import { tellOwnersAboutBookkeeper } from "@/features/money/bookkeeper";
import {
  scrubActivityEvents,
  scrubBuddyTrail,
  scrubPrivateWord,
  scrubReviews,
} from "@/features/records/anonymize/activity";
import { scrubBookingRows, scrubInterests } from "@/features/records/anonymize/bookings";
import type {
  ScrubContext,
  ScrubResult,
  ScrubSectionContext,
} from "@/features/records/anonymize/context";
import {
  scrubCertificationEvidence,
  scrubCourseFormRecords,
  scrubUnfinishedForms,
  scrubWaiverRecords,
} from "@/features/records/anonymize/forms";
import {
  scrubBench,
  scrubClaudeCallContent,
  scrubGearRegister,
  scrubImportedHistory,
  scrubTrainingPlans,
} from "@/features/records/anonymize/history";
import {
  forgetWhatsAppMessageIds,
  scrubInbox,
  scrubIncidentReports,
  scrubPiiBlob,
} from "@/features/records/anonymize/messages";
import { scrubCheckoutAddresses, scrubOrders } from "@/features/records/anonymize/money";
import { buddyMemberNameMatch } from "@/features/records/anonymize/names";
import {
  mergedIntoChain,
  scrubDiverLogin,
  scrubPersonOnlyRows,
  scrubPersonRecord,
  scrubStandingCredentials,
} from "@/features/records/anonymize/person";
import {
  attemptProcessorErasures,
  type ProcessorErasureTargetInput,
  recordProcessorErasureObligations,
} from "@/features/records/processor-erasure";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import type { CustomerProvider } from "@/lib/money/payments/customers";
import { toEmailOrNull } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

type AnonymizeDiverRefusal =
  | "not_found"
  | "not_authorized"
  | "self"
  /** Their name on activity, roll call or orders is the shop's accountability trail, not diver data. */
  | "staff_member"
  /** A legal hold's report links the person (a recorded owner decision); erasing would clear its departure's evidence. */
  | "incident_hold"
  | "requires_delete"
  | "name_mismatch";

export type AnonymizeDiverResult =
  | {
      ok: true;
      alreadyAnonymized: boolean;
      queuedMediaDeletions: number;
      owedMediaDeletions: number;
      /**
       * Owed after this call: an invoice snapshot only Stripe's data-deletion request clears, or a failed
       * customer delete awaiting retry.
       */
      owedProcessorErasures: number;
    }
  | { ok: false; reason: AnonymizeDiverRefusal }
  | { ok: false; reason: "merged"; survivorId: string };

/**
 * Whether a held incident links this person: by a seat (cancelled included), the report's people (the
 * outsider sweep's own predicate), the departure's crew, or the report's staff columns. Every linking report
 * is locked `FOR SHARE` before its hold is read, so a hold placed concurrently waits for this to commit.
 */
async function linkedToHeldIncident(
  tx: AppTransaction,
  shopId: string,
  personId: string,
  fullName: string,
): Promise<boolean> {
  const theirSeats = tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, personId)));
  const outsiderPattern = buddyMemberNameMatch(fullName);
  const linked = await tx
    .select({ id: incidentReports.id, legalHoldAt: incidentReports.legalHoldAt })
    .from(incidentReports)
    .where(
      and(
        eq(incidentReports.shopId, shopId),
        isNull(incidentReports.deletedAt),
        or(
          eq(incidentReports.createdByPersonId, personId),
          eq(incidentReports.filedByPersonId, personId),
          eq(incidentReports.missingAlertRaisedByPersonId, personId),
          eq(incidentReports.missingFoundByPersonId, personId),
          sql`exists (select 1 from ${incidentAlertRecipients}
            where ${incidentAlertRecipients.reportId} = ${incidentReports.id}
            and ${incidentAlertRecipients.personId} = ${personId}
            and (${incidentAlertRecipients.alarmReachedAt} is not null
              or ${incidentAlertRecipients.allClearSentAt} is not null
              or ${incidentAlertRecipients.alarmTextClaimedAt} is not null))`,
          sql`exists (select 1 from ${incidentReportAddenda}
            where ${incidentReportAddenda.reportId} = ${incidentReports.id}
            and ${incidentReportAddenda.authorPersonId} = ${personId})`,
          sql`exists (select 1 from ${bookings} where ${bookings.tripId} = ${incidentReports.tripId}
            and ${bookings.shopId} = ${shopId} and ${bookings.personId} = ${personId})`,
          sql`exists (select 1 from ${incidentReportPeople}
            where ${incidentReportPeople.reportId} = ${incidentReports.id}
            and (${incidentReportPeople.personId} = ${personId}
              or ${incidentReportPeople.bookingId} in (${theirSeats})
              ${outsiderPattern ? sql`or ${incidentReportPeople.outsiderName} ~* ${outsiderPattern}` : sql``}))`,
          sql`exists (select 1 from ${tripAssignments}
            where ${tripAssignments.tripId} = ${incidentReports.tripId}
            and ${tripAssignments.personId} = ${personId})`,
          sql`exists (select 1 from ${crewMarks}
            where ${crewMarks.tripId} = ${incidentReports.tripId}
            and ${crewMarks.shopId} = ${shopId}
            and ${crewMarks.crewPersonId} = ${personId})`,
        ),
      ),
    )
    .for("share");
  return linked.some((report) => report.legalHoldAt !== null);
}

type ErasureSweep = {
  input: { shopId: string; personId: string; actorPersonId: string };
  outcome: {
    raisedMediaDeletionIds: string[];
    raisedProcessorErasures: ProcessorErasureObligation[];
    bookkeeperCleared: boolean;
  };
  options: { customerProvider?: CustomerProvider; mediaDeleteFn?: DeleteFn };
  now: Date;
};

/** Phase 2: the diver is erased locally whatever happens. Nothing throws; failures are recorded as still owed. */
async function sweepAfterErasure(db: AppDb, { input, outcome, options, now }: ErasureSweep) {
  let owedMediaDeletions = 0;
  for (const id of outcome.raisedMediaDeletionIds) {
    try {
      if (!(await retryMediaDeletion(db, input.shopId, id, options.mediaDeleteFn)))
        owedMediaDeletions++;
    } catch {
      owedMediaDeletions++;
    }
  }
  // A purge that ran before an ambiguous PUT finished is no proof the object is gone.
  const photoOwners = await db.transaction(async (tx) => [
    input.personId,
    ...(await mergedIntoChain(tx, input.shopId, input.personId)),
  ]);
  const uncertainPrivatePhotos = await db
    .select({ url: privatePersonPhotoUploads.url })
    .from(privatePersonPhotoUploads)
    .where(
      and(
        eq(privatePersonPhotoUploads.shopId, input.shopId),
        inArray(privatePersonPhotoUploads.personId, photoOwners),
        eq(privatePersonPhotoUploads.state, "retired"),
        eq(privatePersonPhotoUploads.cleanAfterPut, false),
      ),
    );
  owedMediaDeletions += uncertainPrivatePhotos.length;
  const { stillOwed } = await attemptProcessorErasures(
    db,
    outcome.raisedProcessorErasures,
    options.customerProvider ?? customerProviderFromEnvironment(),
  );
  if (stillOwed > 0) {
    log("anonymize.processor_erasure_owed", "warn", {
      shopId: input.shopId,
      personId: input.personId,
      owed: stillOwed,
    });
  }
  // Owners hear that the month-end files stopped, without the address. Never throws.
  if (outcome.bookkeeperCleared) {
    await tellOwnersAboutBookkeeper(db, {
      shopId: input.shopId,
      what: { event: "cleared", by: "erasure" },
      at: now,
      actorPersonId: input.actorPersonId,
    });
  }
  return { owedMediaDeletions, owedProcessorErasures: stillOwed };
}

/**
 * Erase one diver. Idempotent. Phase 1, one transaction: every local table and the processor obligations.
 * Phase 2, after commit: Stripe customer deletes; a failure leaves an `owed` row and never undoes phase 1.
 */
export async function anonymizeDiver(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    actorPersonId: string;
    confirmation?: { name: string; requireDeleted: true };
  },
  options: { customerProvider?: CustomerProvider; mediaDeleteFn?: DeleteFn } = {},
): Promise<AnonymizeDiverResult> {
  const now = nowDate();
  const outcome = await db.transaction(async (tx) => {
    // Serialize with merge: a stale source must never be erased after its data moved.
    await lockBoardingCertificationEvidence(tx, input.shopId, "rewrite");
    if (!(await canPerson(tx, input.shopId, input.actorPersonId, "erasePersonalData"))) {
      return { ok: false, reason: "not_authorized" } as const;
    }
    if (input.actorPersonId === input.personId) return { ok: false, reason: "self" } as const;

    // Sign-in's account -> person lock order; the target is re-read under its row lock.
    await boundLockWaits(tx);
    await tx
      .select({ id: userAccounts.id })
      .from(userAccounts)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, userAccounts.personId),
      )
      .where(
        and(eq(userAccounts.personId, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
      )
      .for("update", { of: userAccounts });
    const [person] = await tx
      .select()
      .from(includingRemoved(peopleWithRemoved))
      .where(
        and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
      )
      .limit(1)
      // diveday:allow-update-lock: restore and rename must not invalidate an erasure confirmation after it is checked.
      .for("update");
    if (!person) return { ok: false, reason: "not_found" } as const;
    if (person.mergedIntoPersonId) {
      return { ok: false, reason: "merged", survivorId: person.mergedIntoPersonId } as const;
    }
    if (person.anonymizedAt) {
      const pendingMedia = await tx
        .select({ id: mediaDeletionAttempts.id })
        .from(mediaDeletionAttempts)
        .where(
          and(
            eq(mediaDeletionAttempts.shopId, input.shopId),
            eq(mediaDeletionAttempts.personId, input.personId),
            eq(mediaDeletionAttempts.purgeVersions, true),
            ne(mediaDeletionAttempts.status, "succeeded"),
          ),
        );
      const raisedProcessorErasures: ProcessorErasureObligation[] = [];
      return {
        ok: true,
        alreadyAnonymized: true,
        queuedMediaDeletions: 0,
        raisedMediaDeletionIds: pendingMedia.map((row) => row.id),
        raisedProcessorErasures,
        bookkeeperCleared: false,
      } as const;
    }
    // After the already-erased answer: a retry finds the name redacted.
    if (input.confirmation && !person.deletedAt)
      return { ok: false, reason: "requires_delete" } as const;
    if (
      input.confirmation &&
      input.confirmation.name.trim().toLowerCase() !== person.fullName.trim().toLowerCase()
    ) {
      return { ok: false, reason: "name_mismatch" } as const;
    }
    const roleRows = await tx
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(eq(personRoles.personId, input.personId));
    if (roleRows.some((row) => STAFF_ROLES.includes(row.role))) {
      return { ok: false, reason: "staff_member" } as const;
    }
    if (await linkedToHeldIncident(tx, input.shopId, input.personId, person.fullName)) {
      return { ok: false, reason: "incident_hold" } as const;
    }

    const result = await scrub(tx, {
      shopId: input.shopId,
      personId: input.personId,
      actorPersonId: input.actorPersonId,
      fullName: person.fullName,
      email: toEmailOrNull(person.email),
      phone: person.phone,
      deletedAt: person.deletedAt ?? now,
      now,
    });

    // Invalidate every offline snapshot issued before this erasure, under the shop fence note sync also holds.
    const [epoch] = await tx
      .update(shops)
      .set({ offlineErasureEpoch: sql`${shops.offlineErasureEpoch} + 1` })
      .where(eq(shops.id, input.shopId))
      .returning({ value: shops.offlineErasureEpoch });
    if (!epoch) throw new Error("anonymizeDiver: shop erasure epoch update returned no row");

    return { ok: true, alreadyAnonymized: false, ...result } as const;
  });

  if (!outcome.ok) return outcome;

  const owed = await sweepAfterErasure(db, { input, outcome, options, now });
  return {
    ok: true,
    alreadyAnonymized: outcome.alreadyAnonymized,
    queuedMediaDeletions: outcome.queuedMediaDeletions,
    ...owed,
  };
}

/** Every sweep, in run order; each returns the Stripe objects it found for one ledger write at the end. */
const SCRUB_SECTIONS = [
  scrubPersonRecord,
  scrubWaiverRecords,
  scrubCourseFormRecords,
  scrubCertificationEvidence,
  scrubPersonOnlyRows,
  scrubStandingCredentials,
  scrubDiverLogin,
  scrubBookingRows,
  scrubActivityEvents,
  scrubBuddyTrail,
  scrubReviews,
  scrubPrivateWord,
  scrubImportedHistory,
  scrubGearRegister,
  scrubBench,
  scrubOrders,
  scrubCheckoutAddresses,
  scrubPiiBlob,
  scrubUnfinishedForms,
  scrubInterests,
  scrubInbox,
  scrubIncidentReports,
  scrubClaudeCallContent,
  scrubTrainingPlans,
] as const;

async function scrub(tx: AppTransaction, ctx: ScrubContext): Promise<ScrubResult> {
  const { shopId, personId } = ctx;
  await voidWalletPassesForPerson(tx, { shopId, personId });

  const bookingRows = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, personId)));
  const bookingIds = bookingRows.map((row) => row.id);

  // Before the waiver sweep nulls `guardian_email`.
  const guardianRows = await tx
    .selectDistinct({ address: sql`lower(${waiverRecords.guardianEmail})`.mapWith(asText) })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        isNotNull(waiverRecords.guardianEmail),
      ),
    );
  // An address still held for somebody else here stays their contact.
  const candidates = guardianRows.map((row) => row.address);
  const stillHeld =
    candidates.length === 0
      ? []
      : [
          ...(await tx
            .selectDistinct({ address: sql`lower(${waiverRecords.guardianEmail})`.mapWith(asText) })
            .from(waiverRecords)
            .where(
              and(
                eq(waiverRecords.shopId, shopId),
                ne(waiverRecords.personId, personId),
                inArray(sql`lower(${waiverRecords.guardianEmail})`, candidates),
              ),
            )),
          ...(await tx
            .selectDistinct({ address: people.email })
            .from(people)
            .where(
              and(
                eq(people.shopId, shopId),
                ne(people.id, personId),
                inArray(people.email, candidates),
              ),
            )),
        ].map((row) => row.address);
  const guardianEmails = candidates.filter((address) => !stillHeld.includes(address));

  let queued = 0;
  const raisedMediaDeletionIds: string[] = [];
  const retire: ScrubSectionContext["retire"] = async (kind, url) => {
    if (!url) return;
    const attempt = await queueMediaDeletion(tx, {
      shopId,
      personId,
      kind,
      url,
      purgeVersions: true,
    });
    if (attempt) {
      queued += 1;
      raisedMediaDeletionIds.push(attempt.id);
    }
  };
  // Recovery versions of replaced files still belong to this diver.
  const priorMedia = await tx
    .update(mediaDeletionAttempts)
    .set({ purgeVersions: true, status: "pending", resolvedAt: null, lastError: null })
    .where(
      and(
        eq(mediaDeletionAttempts.shopId, shopId),
        eq(mediaDeletionAttempts.personId, personId),
        eq(mediaDeletionAttempts.purgeVersions, false),
      ),
    )
    .returning({ id: mediaDeletionAttempts.id });
  raisedMediaDeletionIds.push(...priorMedia.map((row) => row.id));
  queued += priorMedia.length;
  const found = { bookkeeperCleared: false };
  const section: ScrubSectionContext = {
    ...ctx,
    bookingIds,
    mergedShellIds: await mergedIntoChain(tx, shopId, personId),
    owned: bookingIds.length > 0,
    retire,
    found,
    guardianEmails,
  };

  // Stripe objects from three tables, raised together inside this transaction
  // (ADR 20260803-processor-erasure-obligations). WhatsApp ids are rewritten before any sweep, while the
  // inbox still holds the number they are found by.
  await forgetWhatsAppMessageIds(tx, section);
  const processorTargets: ProcessorErasureTargetInput[] = [];
  for (const sweep of SCRUB_SECTIONS) processorTargets.push(...(await sweep(tx, section)));

  // Raised last and still inside the transaction, so an obligation never depends on a later step. Blank
  // handles drop and `(target, external_id)` duplicates fold in `recordProcessorErasureObligations`.
  const raisedProcessorErasures = await recordProcessorErasureObligations(tx, {
    shopId,
    personId,
    targets: processorTargets,
  });

  return {
    queuedMediaDeletions: queued,
    raisedMediaDeletionIds,
    raisedProcessorErasures,
    bookkeeperCleared: found.bookkeeperCleared,
  };
}
