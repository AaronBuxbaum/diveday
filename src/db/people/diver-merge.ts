import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import { retireRecapLinks } from "@/db/after-the-dive/recap-links";
import {
  lockBoardingCertificationEvidence,
  rewriteBoardingSnapshotReviewer,
} from "@/db/boarding/boarding-certification-snapshot";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { recordActivityRow } from "@/db/platform/operations";
import { type UniqueIndexName, violatesUniqueIndex } from "@/db/platform/query-helpers";
import { includingRemoved, notificationSendQueue, peopleWithRemoved } from "@/db/schema";
import { refileCourseFormRecords } from "@/db/training/course-forms";
import { forgetTrainingPlanPeople } from "@/db/training/training-plan-privacy";
import { reconcileRecoveryActivityIdentity } from "@/db/trips/recovery-activities-merge";
import { refileWaiverRecords, setAsideImportedOverHold } from "@/db/waivers/waiver-refile";
import { nowDate } from "@/lib/time/clock";
import { contactReplaced, revokeLinksSentToOldContact } from "./contact-change";
import {
  assessMerge,
  type DiverMergeRefusal,
  diverMergeAcknowledgement,
  type PersonRow,
} from "./diver-merge-assess";
import type { DiverMergeField } from "./diver-merge-preview";
import {
  makeRoomForSingletons,
  mergeInterests,
  repointDiverHistory,
  retireMergedPhoto,
  revokeTransferredSeatLinks,
} from "./diver-merge-repoint";

type DiverMergeSideChoice = "survivor" | "source";

export type DiverMergeChoices = Partial<Record<DiverMergeField, DiverMergeSideChoice>>;

export type DiverMergeResult =
  | { ok: true; survivorId: string }
  | {
      ok: false;
      reason: DiverMergeRefusal;
      /** The first departure a `booking_conflict` collided on, so the notice can name it. */
      conflictTripId?: string;
    };

type NoCertificationStamp = {
  noCertificationDeclaredAt: Date | null;
  noCertificationClearedAt: Date | null;
  noCertificationClearedByPersonId: string | null;
};

/** Whichever record declared more recently, with that record's own clear. */
function noCertificationStamp(
  survivor: NoCertificationStamp,
  source: NoCertificationStamp,
): NoCertificationStamp {
  const pick =
    survivor.noCertificationDeclaredAt && source.noCertificationDeclaredAt
      ? survivor.noCertificationDeclaredAt >= source.noCertificationDeclaredAt
        ? survivor
        : source
      : survivor.noCertificationDeclaredAt
        ? survivor
        : source;
  return {
    noCertificationDeclaredAt: pick.noCertificationDeclaredAt,
    noCertificationClearedAt: pick.noCertificationClearedAt,
    noCertificationClearedByPersonId: pick.noCertificationClearedByPersonId,
  };
}

type DrysuitExperienceSeen = {
  drysuitExperienceSeenAt: Date | null;
  drysuitExperienceSeenByPersonId: string | null;
  drysuitExperienceSeenNote: string | null;
};

/** Whichever record has the earlier "seen diving dry", with that record's author. */
function drysuitExperienceSeen(
  survivor: DrysuitExperienceSeen,
  source: DrysuitExperienceSeen,
): DrysuitExperienceSeen {
  const pick =
    survivor.drysuitExperienceSeenAt &&
    (!source.drysuitExperienceSeenAt ||
      survivor.drysuitExperienceSeenAt <= source.drysuitExperienceSeenAt)
      ? survivor
      : source;
  return {
    drysuitExperienceSeenAt: pick.drysuitExperienceSeenAt,
    drysuitExperienceSeenByPersonId: pick.drysuitExperienceSeenAt
      ? pick.drysuitExperienceSeenByPersonId
      : null,
    drysuitExperienceSeenNote: pick.drysuitExperienceSeenAt ? pick.drysuitExperienceSeenNote : null,
  };
}

function latestCalendarDate(left: string | null, right: string | null): string | null {
  if (!left) return right;
  if (!right) return left;
  return left >= right ? left : right;
}

function oldestDate(left: Date | null, right: Date | null): Date | null {
  if (!left) return right;
  if (!right) return left;
  return left <= right ? left : right;
}

/** The staffer's pick where they chose one, else the kept record's value, else the other's. */
function chosen<T>(
  choice: DiverMergeSideChoice | undefined,
  survivorValue: T | null,
  sourceValue: T | null,
): T | null {
  if (choice === "source" && sourceValue !== null) return sourceValue;
  return survivorValue ?? sourceValue;
}

export const MERGE_COLLISION_INDEXES: readonly UniqueIndexName[] = [
  "bookings_trip_person_unique",
  "capabilities_live_person_purpose_idx",
  "computer_dives_fingerprint_unique",
  "computer_import_request_unique",
  "course_session_progress_step_unique",
  "imported_payment_history_shop_person_dedupe_unique",
  "interests_anytime_shop_person_unique",
  "interests_departure_person_unique",
  "people_shop_email_unique",
  "prior_gear_assignments_shop_dedupe_unique",
  "prior_visits_shop_person_dedupe_unique",
  "recovery_activity_participants_person_unique",
  "rental_fit_profiles_shop_person_unique",
];

/** Why the warnings the staffer accepted do not cover the ones standing now, or null. */
function unacceptedWarnings(
  assessment: Extract<Awaited<ReturnType<typeof assessMerge>>, { ok: true }>,
  acknowledged: string | undefined,
): Extract<DiverMergeResult, { ok: false }> | null {
  if (assessment.warnings.length === 0) return null;
  if (!acknowledged) return { ok: false, reason: "different_people_unacknowledged" };
  return acknowledged === diverMergeAcknowledgement(assessment.warnings, assessment.releaseNames)
    ? null
    : { ok: false, reason: "assessment_changed" };
}

/** The kept record's own fields once the staffer's choices are applied to the two. */
function mergedPersonFields(survivor: PersonRow, source: PersonRow, choices: DiverMergeChoices) {
  const mergedSpokenLanguages = [
    ...new Set([...survivor.spokenLanguages, ...source.spokenLanguages]),
  ];
  const fullName =
    choices.fullName === "source" && source.fullName.trim() ? source.fullName : survivor.fullName;
  const dateOfBirth = chosen(choices.dateOfBirth, survivor.dateOfBirth, source.dateOfBirth);
  const survivorHasContact = Boolean(
    survivor.emergencyContactName || survivor.emergencyContactPhone,
  );
  const sourceHasContact = Boolean(source.emergencyContactName || source.emergencyContactPhone);
  // One pair, never a name from one record beside the other's number.
  const contactFrom =
    (choices.emergencyContact === "source" && sourceHasContact) || !survivorHasContact
      ? source
      : survivor;

  const mergedContact = {
    email: chosen(choices.email, survivor.email, source.email),
    phone: chosen(choices.phone, survivor.phone, source.phone),
  };
  return {
    fullName,
    ...mergedContact,
    emergencyContactName: contactFrom.emergencyContactName,
    emergencyContactPhone: contactFrom.emergencyContactPhone,
    dateOfBirth,
    // A merged record is no single booking's: `seatsWithTheirOwnPerson` stays shut.
    createdByBookingId: null,
    // A staffer's "18 or older" (H-20261007-held-seat-split-into) travels with its author, only while no date answers it.
    ...(dateOfBirth
      ? { adultAttestedAt: null, adultAttestedByPersonId: null }
      : survivor.adultAttestedAt
        ? {
            adultAttestedAt: survivor.adultAttestedAt,
            adultAttestedByPersonId: survivor.adultAttestedByPersonId,
          }
        : {
            adultAttestedAt: source.adultAttestedAt,
            adultAttestedByPersonId: source.adultAttestedByPersonId,
          }),
    diveInsurance: survivor.diveInsurance ?? source.diveInsurance,
    locale: survivor.locale ?? source.locale,
    spokenLanguages: mergedSpokenLanguages,
    // The no-card declaration and its clear move as a pair, or a survivor's live stamp could pair with an older clear.
    ...noCertificationStamp(survivor, source),
    // A staffer's "seen diving dry" travels with its author and
    // note: the earliest record wins, survivor on a tie.
    ...drysuitExperienceSeen(survivor, source),
    // The later recorded last dive: both are true, and the later one
    // is the one that says when they last dived.
    lastDiveOn: latestCalendarDate(survivor.lastDiveOn, source.lastDiveOn),
    // The report travels with the dive day it dated; survivor on a tie.
    ...((source.lastDiveOn ?? "") > (survivor.lastDiveOn ?? "")
      ? { lastDiveReportedOn: source.lastDiveReportedOn }
      : {}),
    courtesyEmailOptOutAt: oldestDate(survivor.courtesyEmailOptOutAt, source.courtesyEmailOptOutAt),
  };
}

type MergeScope = { shopId: string; fromPersonId: string; toPersonId: string };

/** Refile everything the source record owns under the kept one; the ids of the releases that moved. */
async function moveDiverRecords(
  tx: AppTransaction,
  scope: MergeScope,
  move: { actorPersonId: string; sourceSizesChosen: boolean; seatsLeftBehind: string[] },
): Promise<Set<string>> {
  const { shopId, fromPersonId, toPersonId } = scope;
  // Make room for moved singletons; the kept record's wins unless the staffer chose the other's sizes. Sequential.
  await makeRoomForSingletons(tx, {
    ...scope,
    sourceSizesChosen: move.sourceSizesChosen,
  });

  // A ticked course step is one row per person, course and step: where both
  // records ticked the same step, the kept record's tick stands.
  await tx.execute(
    sql`delete from "course_session_progress" where "shop_id" = ${shopId} and "person_id" = ${fromPersonId} and ("course_id", "step_title") in (select "course_id", "step_title" from "course_session_progress" where "shop_id" = ${shopId} and "person_id" = ${toPersonId})`,
  );

  // Interests unique per person and departure: the kept record's row stands.
  await mergeInterests(tx, scope);

  // Releases via the sealed refile (`person_id` is sealed); erased releases stay put. Ids come from the locked refile.
  const movedWaiverIds = new Set(
    await refileWaiverRecords(tx, {
      ...scope,
      actorPersonId: move.actorPersonId,
    }),
  );
  // Course forms the same way, for the same reason.
  await refileCourseFormRecords(tx, scope);
  await revokeTransferredSeatLinks(tx, shopId, fromPersonId);
  await tx
    .delete(notificationSendQueue)
    .where(
      and(
        eq(notificationSendQueue.shopId, shopId),
        eq(notificationSendQueue.recipientPersonId, fromPersonId),
      ),
    );
  await reconcileRecoveryActivityIdentity(tx, {
    shopId,
    sourcePersonId: fromPersonId,
    survivorPersonId: toPersonId,
    actorPersonId: move.actorPersonId,
  });
  await repointDiverHistory(tx, {
    ...scope,
    seatsLeftBehind: move.seatsLeftBehind,
  });
  return movedWaiverIds;
}

/** File the merge on the kept record's trail, and any imported release it set aside. */
async function recordMerge(
  tx: AppTransaction,
  merge: {
    shopId: string;
    survivorId: string;
    actorPersonId: string;
    fullName: string;
    mergedName: string;
    mergedAt: Date;
    importSetAside: boolean;
  },
): Promise<void> {
  const { shopId, survivorId, actorPersonId, fullName, mergedName, mergedAt } = merge;
  const [actor] = await tx
    .select({ name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, actorPersonId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  if (merge.importSetAside) {
    // The hold governs again, and the diver's trail says why an imported
    // release no longer stands.
    await recordActivityRow(tx, {
      shopId,
      tripId: null,
      bookingId: null,
      actorPersonId,
      subjectPersonId: survivorId,
      code: "diver_merge_import_set_aside",
      params: { actor: actor?.name ?? "", diver: fullName, merged: mergedName },
      occurredAt: mergedAt,
    });
  }
  await recordActivityRow(tx, {
    shopId,
    tripId: null,
    bookingId: null,
    actorPersonId,
    subjectPersonId: survivorId,
    code: "diver_merged",
    params: { actor: actor?.name ?? "", diver: fullName, merged: mergedName },
    occurredAt: mergedAt,
  });
}

/**
 * Move a diver's history and leave a pointer; locks both in id order, refuses via `assessMerge`, and turns unique
 * collisions into one refusal. Activity events stay with the original person. `choices` settle disagreements;
 * `acknowledged` is {@link diverMergeAcknowledgement}.
 */
export async function mergeDiverRecords(input: {
  db: DbExecutor;
  shopId: string;
  personId: string;
  survivorId: string;
  actorPersonId: string;
  choices?: DiverMergeChoices;
  acknowledged?: string;
}): Promise<DiverMergeResult> {
  const choices = input.choices ?? {};
  try {
    return await input.db.transaction(async (tx): Promise<DiverMergeResult> => {
      if (!(await canPerson(tx, input.shopId, input.actorPersonId, "mergeDiver"))) {
        return { ok: false, reason: "not_authorized" };
      }
      if (input.personId === input.survivorId) {
        return { ok: false, reason: "not_found" };
      }

      await lockBoardingCertificationEvidence(tx, input.shopId, "rewrite");
      const lockedIds = [input.personId, input.survivorId].sort();
      const locked = await tx
        .select()
        .from(includingRemoved(peopleWithRemoved))
        // diveday:allow-update-lock: the merge soft-deletes the source and repoints every key at the survivor; nothing may hold either row meanwhile.
        .where(
          and(eq(peopleWithRemoved.shopId, input.shopId), inArray(peopleWithRemoved.id, lockedIds)),
        )
        .orderBy(asc(peopleWithRemoved.id))
        .for("update");
      const byId = new Map(locked.map((person) => [person.id, person]));
      const source = byId.get(input.personId);
      const survivor = byId.get(input.survivorId);
      if (
        !source ||
        !survivor ||
        source.shopId !== input.shopId ||
        survivor.shopId !== input.shopId
      ) {
        return { ok: false, reason: "not_found" };
      }

      const assessment = await assessMerge(tx, input.shopId, source, survivor);
      if (!assessment.ok) {
        const conflictTripId = assessment.sharedDepartures[0]?.tripId;
        return conflictTripId
          ? { ok: false, reason: assessment.reason, conflictTripId }
          : { ok: false, reason: assessment.reason };
      }
      const unaccepted = unacceptedWarnings(assessment, input.acknowledged);
      if (unaccepted) return unaccepted;

      await rewriteBoardingSnapshotReviewer(tx, input.shopId, [source.id], survivor.id);
      // A new identity must not inherit an unconfirmed instructor plan.
      await forgetTrainingPlanPeople(tx, input.shopId, [source.id]);
      const mergedAt = nowDate();
      // A photo on the removed record cannot silently become the survivor's.
      await retireMergedPhoto(tx, input.shopId, source.id, source.diverPhotoPath);
      // The source first, so its email leaves the partial unique index before the kept record takes it.
      await tx
        .update(peopleWithRemoved)
        .set({
          deletedAt: mergedAt,
          mergedIntoPersonId: survivor.id,
          mergedAt,
          mergedByPersonId: input.actorPersonId,
          diverPhotoPath: null,
          diverPhotoSuppressed: true,
        })
        .where(eq(peopleWithRemoved.id, source.id));

      const merged = mergedPersonFields(survivor, source, choices);
      await tx.update(peopleWithRemoved).set(merged).where(eq(peopleWithRemoved.id, survivor.id));

      const movedWaiverIds = await moveDiverRecords(
        tx,
        { shopId: input.shopId, fromPersonId: source.id, toPersonId: survivor.id },
        {
          actorPersonId: input.actorPersonId,
          sourceSizesChosen: choices.rentalFit === "source",
          seatsLeftBehind: assessment.seatsLeftBehind,
        },
      );

      // After the seats have moved, so the evidence reads each referral as the
      // roster will: a hold is only as old as the seat it was given on.
      const setAside = await setAsideImportedOverHold(tx, {
        shopId: input.shopId,
        personId: survivor.id,
        movedRecordIds: movedWaiverIds,
        now: mergedAt,
      });

      await recordMerge(tx, {
        shopId: input.shopId,
        survivorId: survivor.id,
        actorPersonId: input.actorPersonId,
        fullName: merged.fullName,
        mergedName: source.fullName,
        mergedAt,
        importSetAside: setAside.length > 0,
      });

      // Links sent to an address the merged record no longer holds, the
      // survivor's or the source's (now the survivor's), go with it.
      if (contactReplaced(survivor, merged) || contactReplaced(source, merged)) {
        await revokeLinksSentToOldContact(tx, {
          shopId: input.shopId,
          personId: survivor.id,
          now: mergedAt,
        });
        // The finished seats the merge leaves on the merged-away record carry
        // recap links too, mailed to its old contact.
        await retireRecapLinks(tx, { shopId: input.shopId, personId: source.id });
      }

      return { ok: true, survivorId: survivor.id };
    });
  } catch (error) {
    // A unique collision rolls back the whole merge and becomes a refusal.
    if (violatesUniqueIndex(error, ...MERGE_COLLISION_INDEXES)) {
      return { ok: false, reason: "record_conflict" };
    }
    throw error;
  }
}
