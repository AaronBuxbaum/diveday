/**
 * Diver erasure — the destructive counterpart to `deleteDiver`'s reversible
 * removal (ADR 20260802-diver-data-erasure).
 *
 * Removal (`src/features/people/divers/store.ts`) sets `people.deleted_at` and nothing else: the
 * name, email, date of birth, emergency contact and every signed medical answer
 * stay on file forever, which is right for archive semantics
 * (ADR 20260719-crud-archive-semantics) and wrong for a diver who asks to be
 * forgotten. This module is the other operation: **anonymize and keep** —
 * destroy the identity and the medical content, preserve the evidence skeleton
 * of every signed release (timestamps, template snapshot, trip linkage, seal)
 * so the shop can still show *that* a release was signed against *which* text
 * on *what day*, and re-seal those releases under integrity version 2 so an
 * erased record reads as erased rather than as tampered.
 *
 * Three properties this file exists to hold:
 *
 *   1. **One way.** There is no un-erase. `people.anonymized_at` is stamped
 *      alongside `deleted_at`, and the `people_anonymized_stays_removed` check
 *      constraint makes an erased row impossible to restore even by a caller
 *      that forgets to look (`restoreDiver` also refuses explicitly).
 *   2. **Owner only, and never yourself.** The gate is re-read live from the
 *      database here, not trusted from the caller, and a staff member is
 *      refused outright: their attribution on activity, roll call, orders and
 *      recorded waivers is operational evidence about the *shop*, and their
 *      login is not a diver record to erase.
 *   3. **Blobs go through the existing ledger.** Card photographs, recap
 *      photos and imported waiver documents have their URL column nulled
 *      locally and a `media_deletion_attempts` row queued
 *      (ADR 20260723-media-validation-and-deletion), so the object itself is
 *      retired by the same durable retry every other blob deletion uses rather
 *      than by a second, parallel mechanism invented here.
 *   4. **The processor is erased too, and what cannot be is recorded.** The
 *      Stripe customer objects the diver's orders point at are deleted through
 *      `DELETE /v1/customers` on the shop's connected account; the name/email
 *      snapshot Stripe keeps on each finalized invoice has no API behind it and
 *      is recorded as an obligation the shop discharges through Stripe's own
 *      data-deletion request (`./processor-erasure`,
 *      ADR 20260803-processor-erasure-obligations). Both go through one ledger,
 *      so an erasure that is not finished at the processor says so out loud.
 *
 *      The Stripe call runs **after** the transaction below commits and can
 *      never fail it. An outage or a revoked Connect token leaves a visible,
 *      retryable `owed` row — it does not undo an erasure a diver asked for.
 *
 * The scrub is one transaction. A partial erasure — identity gone from
 * `people` but medical answers still sitting in `waiver_records` — is the worst
 * outcome available, so it either all lands or none of it does.
 */

import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { canPersonErasePersonalData } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { crewMarks } from "@/db/boarding/roll-call-subject";
import type { AppDb, AppTransaction } from "@/db/client";
import { customerProviderFromEnvironment } from "@/db/money/stripe-providers";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import {
  type DeleteFn,
  queueMediaDeletion,
  retryMediaDeletion,
} from "@/db/platform/media-deletions";
import type { ProcessorErasureObligation } from "@/db/schema/index";
import {
  bookings,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
  mediaDeletionAttempts,
  people,
  personRoles,
  privatePersonPhotoUploads,
  rollCallEvents,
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
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

export type AnonymizeDiverRefusal =
  /** No live person with this id at this shop. */
  | "not_found"
  /** The actor is not a current, active owner of this shop. */
  | "not_authorized"
  /** The actor aimed the erasure at their own record. */
  | "self"
  /**
   * The target holds a staff role. Their name on an activity event, a roll
   * call, an order, or a staff-attested waiver is the shop's own operational
   * record of who did what, and erasing it would blank an accountability trail
   * that is not the diver's data to begin with. Staff offboarding is a
   * different problem with a different answer.
   */
  | "staff_member"
  /**
   * An incident report under a legal hold links the person: a seat on its
   * departure (any status), a name on the report, or a place on its crew
   * (a recorded owner decision). The erasure would clear that
   * departure's evidence (the boarding certification snapshot, seat notes, a
   * former staffer's crew credential), so it waits for the hold to lift.
   */
  | "incident_hold"
  | "requires_delete"
  | "name_mismatch";

export type AnonymizeDiverResult =
  | {
      ok: true;
      /** True when the record was already erased — the call is a no-op replay. */
      alreadyAnonymized: boolean;
      /** Blob objects handed to the media-deletion ledger by this call. */
      queuedMediaDeletions: number;
      owedMediaDeletions: number;
      /** Stripe customer objects this call deleted (or found already deleted). */
      dischargedProcessorErasures: number;
      /**
       * Processor-side records still owed after this call: an invoice snapshot
       * only Stripe's data-deletion request can clear, or a customer delete that
       * failed and is waiting on a retry. Non-zero means the erasure is
       * genuinely incomplete at the processor and the reports panel says so.
       */
      owedProcessorErasures: number;
    }
  | { ok: false; reason: AnonymizeDiverRefusal }
  | { ok: false; reason: "merged"; survivorId: string };

/**
 * **Whether a held incident links this person**: a live report
 * of this shop under a legal hold that any of these tie to them:
 *
 * - a seat of theirs on its departure (cancelled included, since the erasure
 *   scrubs every seat);
 * - its own people: them, one of their seats, or an outsider row whose typed
 *   name the erasure's own outsider sweep would redact (`buddyMemberNameMatch`,
 *   the same predicate, so a held row is never rewritten);
 * - its departure's crew roster or crew roll call;
 * - the report's own staff columns: who started it, filed it, raised or
 *   reached by the missing-diver alarm, found the diver or sent the all clear,
 *   and who wrote an addendum.
 *
 * Every report that links them is locked `FOR SHARE` **before** its hold is
 * read, held or not: `setIncidentLegalHold` locks the report `FOR UPDATE`, so
 * a hold placed while this erasure runs waits for it to commit, and an erasure
 * that starts after a hold commits sees it.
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
  const asJson = JSON.stringify([personId]);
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
          sql`${incidentReports.missingAlertReachedPersonIds} @> ${asJson}::jsonb`,
          sql`${incidentReports.missingAllClearSentPersonIds} @> ${asJson}::jsonb`,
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
          sql`exists (select 1 from ${rollCallEvents}
            where ${rollCallEvents.tripId} = ${incidentReports.tripId}
            and ${rollCallEvents.shopId} = ${shopId}
            and ${crewMarks()}
            and ${rollCallEvents.crewPersonId} = ${personId})`,
        ),
      ),
    )
    .for("share");
  return linked.some((report) => report.legalHoldAt !== null);
}

/**
 * Erase one diver. Idempotent: a second call on an already-erased record
 * reports success without touching anything, so a double-submitted form or a
 * retried job can never half-apply a second pass.
 *
 * Two phases, in this order and never the other:
 *
 *   1. **One transaction** scrubs every local table and writes the processor
 *      obligations. All of it lands or none of it does.
 *   2. **After that transaction commits**, the Stripe customer deletes are
 *      attempted. Nothing in phase 2 can fail phase 1 — a failed delete leaves
 *      an `owed` row for the retry, and the erasure the diver asked for stands
 *      either way.
 *
 * `customerProvider` is injectable for tests; it defaults to the environment's,
 * which is the disabled provider when no Stripe key is configured (and that
 * records "stripe not configured" on the row rather than pretending success).
 */
export async function anonymizeDiver(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    actorPersonId: string;
    /** A public erase confirmation must still match the locked target. */
    confirmation?: { name: string; requireDeleted: true };
  },
  options: { customerProvider?: CustomerProvider; mediaDeleteFn?: DeleteFn } = {},
): Promise<AnonymizeDiverResult> {
  const now = nowDate();
  const outcome = await db.transaction(async (tx) => {
    // Serialize with merge before looking up the target; a stale source must
    // never be erased successfully after its data moved to another person.
    await lockBoardingCertificationEvidence(tx, input.shopId, "rewrite");
    // Authorization comes before the target read and does not lock rows.
    if (!(await canPersonErasePersonalData(tx, input.shopId, input.actorPersonId))) {
      return { ok: false, reason: "not_authorized" } as const;
    }
    if (input.actorPersonId === input.personId) return { ok: false, reason: "self" } as const;

    // Match sign-in completion's account -> person lock order. The target is
    // then re-read under its row lock, so restore or rename cannot invalidate
    // the public action's earlier confirmation.
    await boundLockWaits(tx);
    await tx
      .select({ id: userAccounts.id })
      .from(userAccounts)
      .innerJoin(people, eq(people.id, userAccounts.personId))
      // diveday:allow-deleted-people: erasure owns live and removed records, authorized above.
      .where(and(eq(userAccounts.personId, input.personId), eq(people.shopId, input.shopId)))
      .for("update", { of: userAccounts });
    const [person] = await tx
      .select()
      .from(people)
      // diveday:allow-deleted-people: erasure acts on a removed record; it is the usual subject.
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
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
      return {
        ok: true,
        alreadyAnonymized: true,
        queuedMediaDeletions: 0,
        raisedMediaDeletionIds: pendingMedia.map((row) => row.id),
        raisedProcessorErasures: [] as ProcessorErasureObligation[],
        bookkeeperCleared: false,
      } as const;
    }
    // After the already-erased answer: a retry finds the name redacted, and the
    // typed-name confirmation of the first call cannot match it.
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
      email: person.email,
      phone: person.phone,
      deletedAt: person.deletedAt ?? now,
      now,
    });

    // Invalidate every offline snapshot issued before this committed erasure.
    // Note sync compares its authenticated snapshot epoch while holding the
    // same shop fence, so an old queued note cannot arrive after the sweep.
    const [epoch] = await tx
      .update(shops)
      .set({ offlineErasureEpoch: sql`${shops.offlineErasureEpoch} + 1` })
      .where(eq(shops.id, input.shopId))
      .returning({ value: shops.offlineErasureEpoch });
    if (!epoch) throw new Error("anonymizeDiver: shop erasure epoch update returned no row");

    return { ok: true, alreadyAnonymized: false, ...result } as const;
  });

  if (!outcome.ok) return outcome;

  // Phase 2. The transaction above has committed; the diver is erased locally
  // whatever happens from here. Every failure is recorded on its own row and
  // reported as "still owed" — none of it throws, because there is nothing left
  // to roll back and a throw would only make a completed erasure look failed.
  let owedMediaDeletions = 0;
  for (const id of outcome.raisedMediaDeletionIds) {
    try {
      if (!(await retryMediaDeletion(db, input.shopId, id, options.mediaDeleteFn)))
        owedMediaDeletions++;
    } catch {
      // The durable row remains pending if recording the provider outcome fails.
      owedMediaDeletions++;
    }
  }
  // A purge that ran before an ambiguous PUT finished is not proof the object
  // is gone. Keep those private upload obligations visible on erasure retries.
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
  const { discharged, stillOwed } = await attemptProcessorErasures(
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
  // The shop's month-end files stop with the address, so its owners hear it
  // and why, without the address. Never throws.
  if (outcome.bookkeeperCleared) {
    await tellOwnersAboutBookkeeper(db, {
      shopId: input.shopId,
      what: { event: "cleared", by: "erasure" },
      at: now,
      actorPersonId: input.actorPersonId,
    });
  }
  return {
    ok: true,
    alreadyAnonymized: outcome.alreadyAnonymized,
    queuedMediaDeletions: outcome.queuedMediaDeletions,
    owedMediaDeletions,
    dischargedProcessorErasures: discharged,
    owedProcessorErasures: stillOwed,
  };
}

/**
 * Every sweep of the erasure, in the order it runs. Each takes the transaction
 * and the diver's context and hands back the Stripe objects it found standing
 * for them, which `scrub` raises as one ledger write at the end.
 */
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

  // Read before the waiver sweep nulls `guardian_email`: the queue and bounce
  // sweeps further down need the addresses it is about to destroy.
  const guardianRows = await tx
    .selectDistinct({ address: sql<string>`lower(${waiverRecords.guardianEmail})` })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        isNotNull(waiverRecords.guardianEmail),
      ),
    );
  // An address still held for somebody else here (a sibling's release, or a
  // parent who is on the shop's lists themselves) is not erased with this
  // diver: it is still that person's contact, and so are its records.
  const candidates = guardianRows.map((row) => row.address);
  const stillHeld =
    candidates.length === 0
      ? []
      : [
          ...(await tx
            .selectDistinct({ address: sql<string>`lower(${waiverRecords.guardianEmail})` })
            .from(waiverRecords)
            .where(
              and(
                eq(waiverRecords.shopId, shopId),
                ne(waiverRecords.personId, personId),
                inArray(sql`lower(${waiverRecords.guardianEmail})`, candidates),
              ),
            )),
          ...(await tx
            .selectDistinct({ address: sql<string>`lower(${people.email})` })
            .from(people)
            .where(
              and(
                eq(people.shopId, shopId),
                ne(people.id, personId),
                isNull(people.deletedAt),
                inArray(sql`lower(${people.email})`, candidates),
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
  // Replaced files are no longer on the domain row, but their recovery versions still belong to this diver.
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

  // Every Stripe object this scrub finds standing for the erased diver, raised
  // as one ledger row apiece at the end of the transaction. Three tables feed
  // it — `orders`, `tips` and `booking_checkouts` — in sweeps far apart, so
  // each sweep returns its share and they are raised together: one write, one
  // dedupe, and the obligations land inside the same transaction as the
  // redactions that made them owed (ADR
  // 20260803-processor-erasure-obligations).
  // The WhatsApp message ids that embed the diver's number are rewritten
  // before any sweep, while the inbox still holds the number they are found
  // by.
  await forgetWhatsAppMessageIds(tx, section);
  const processorTargets: ProcessorErasureTargetInput[] = [];
  for (const sweep of SCRUB_SECTIONS) processorTargets.push(...(await sweep(tx, section)));

  // Raised last, so every sweep above has had its say, and still *inside* this
  // transaction — an obligation that only commits if some later step also
  // succeeds is exactly the "we forgot we owed this" failure the ledger exists
  // to prevent. The Stripe calls themselves happen after the commit, in
  // `anonymizeDiver`: a third-party round trip in here would let an outage roll
  // back an erasure the diver asked for. Entries with a blank handle are
  // dropped and `(target, external_id)` duplicates fold to one row inside
  // `recordProcessorErasureObligations`, which is how a party checkout reached
  // by both sweeps raises a single obligation.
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
