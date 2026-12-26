/** Waivers: the medical questionnaire's consequences (physician evaluation, holds, retiring a refusal). Import via `./waivers`. */

import { and, desc, eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import type { AppDb, DbExecutor } from "@/db/client";
import { queueMediaDeletion } from "@/db/platform/media-deletions";
import { recordDiverActivity } from "@/db/platform/operations";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  activityEvents,
  bookings,
  includingRemoved,
  people,
  peopleWithRemoved,
  shops,
  trips,
  type WaiverRecord,
  waiverRecords,
} from "@/db/schema";
import { seatHeld, seatNotCancelled } from "@/db/trips/trips-queries";
import {
  answerMedicalReferral,
  recordDiverMedicalForm,
  recordKeyOf,
  releaseDiverMedicalFormFrom,
  retireDeclinedMedicalReview,
  supersedeLiveWaivers,
  withdrawDiverMedicalForm,
} from "@/db/waivers/waiver-records";
import { can } from "@/lib/accounts/authz";
import { guardianSignatureRequired } from "@/lib/people/guardian";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { isUuid } from "@/lib/platform/uuid";
import { calendarDateInTimezone, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { answeredMedicalForm, calculateMedicalResult, referralItems } from "@/lib/waivers/medical";
import {
  awaitsPhysician,
  doctorPageWithinTrip,
  WAIVER_SIGNATURE_VALIDITY_MS,
} from "@/lib/waivers/waivers";
import { activeStaffAttestorId } from "./waivers-in-person";
import { heldReferrals, recordsOnPassedSeats } from "./waivers-medical-holds";
import type {
  DoctorReferral,
  DoctorReferralAnswers,
  MedicalEvaluationOutcome,
  MedicalEvaluationResult,
  ReadContact,
  RejectDiverMedicalFormResult,
  RetireMedicalRefusalResult,
} from "./waivers-medical-types";

/** When a referral was signed; `waiver_records_diver_signature_whole` gives every one a date. */
function signatureInstant(record: WaiverRecord): Date {
  return mustExist(record.signedAt, "a referral's signature date");
}

/** The earliest earlier referral a letter could cover, or null; `docs/engineering/code-notes/db-waivers-waivers-medical.md`. */
function earliestCoveringReferral(
  held: readonly WaiverRecord[],
  open: WaiverRecord,
  passed: ReadonlySet<string>,
): WaiverRecord | null {
  const wanted = physicianFlaggedPrompts(open);
  if (wanted === null) return null;
  const openAt = signatureInstant(open).getTime();
  const covering = held
    .filter(
      (record) =>
        record.id !== open.id &&
        !passed.has(record.id) &&
        record.medicalClearedAt === null &&
        record.medicalClearanceDeclinedAt === null &&
        signatureInstant(record).getTime() <= openAt,
    )
    .filter((record) => {
      const seen = physicianFlaggedPrompts(record);
      return seen !== null && [...wanted].every((prompt) => seen.has(prompt));
    })
    .sort((a, b) => signatureInstant(a).getTime() - signatureInstant(b).getTime());
  return covering[0] ?? null;
}

/** The newest unanswered referral, live before superseded, so an answer never lands beside a seat still blocked. */
function openReferral(held: readonly WaiverRecord[]): WaiverRecord | undefined {
  const unanswered = held.filter(
    (record) => record.medicalClearedAt === null && record.medicalClearanceDeclinedAt === null,
  );
  return (
    unanswered.find((record) => record.supersededAt === null) ??
    unanswered.find((record) => record.supersededAt !== null)
  );
}

/** The earlier referral a back-dated letter could cover, for the recording form; read-only. */
export async function earlierReferralForOpenHold(
  db: DbExecutor,
  shopId: string,
  personId: string,
  timeZone: string,
): Promise<{ referralId: string; on: string } | null> {
  const held = await heldReferrals(db, shopId, personId);
  const open = openReferral(held);
  if (!open) return null;
  const earlier = earliestCoveringReferral(
    held,
    open,
    await recordsOnPassedSeats(db, shopId, personId),
  );
  return earlier
    ? { referralId: earlier.id, on: calendarDateInTimezone(signatureInstant(earlier), timeZone) }
    : null;
}

/** The prompts a complete questionnaire flagged for a physician, or null when it flagged none. */
function physicianFlaggedPrompts(record: WaiverRecord): Set<string> | null {
  if (!record.medicalAnswers) return null;
  const result = calculateMedicalResult(record.medicalAnswers);
  if (result.status !== "physician_review" || result.flaggedPrompts.length === 0) return null;
  return new Set(result.flaggedPrompts);
}

type MedicalEvaluationInput = {
  shopId: string;
  /** The shop's timezone, used for its calendar-date policy. */
  timeZone: string;
  personId: string;
  recordedByPersonId: string;
  /** Which way the physician answered. Never inferred — the staffer says which. */
  outcome: MedicalEvaluationOutcome;
  /** The day the physician evaluated the diver, as printed on the form. */
  evaluatedOn: string;
  /** The clinician who signed it. Required unless the evaluation itself is attached. */
  physicianName?: string | null;
  /** The physician's evaluation, already re-stored through `storeMedicalClearanceDocument`. */
  documentUrl?: string | null;
  /** The staffer's word that the physician evaluated the current condition; required when the letter predates the referral. */
  earlierLetterConfirmed?: boolean;
  /** The diver-sent form chosen as the evaluation, when no file is attached; must be on this diver's unanswered hold here. */
  diverFormRecordId?: string | null;
  now?: Date;
};

function entryRefusal(
  input: MedicalEvaluationInput,
  now: Date,
): Extract<MedicalEvaluationResult, { ok: false }> | null {
  if (!isValidCalendarDate(input.evaluatedOn)) {
    return { ok: false, reason: "evaluation_date_required" };
  }
  if (!input.documentUrl && !input.physicianName?.trim() && !input.diverFormRecordId) {
    return { ok: false, reason: "evidence_required" };
  }
  // The shop's own day, not the host's: a form dated today follows the same
  // calendar the shop's date picker uses.
  if (input.evaluatedOn > calendarDateInTimezone(now, input.timeZone)) {
    return { ok: false, reason: "evaluation_in_future" };
  }
  return null;
}

/** An answer that already stands: the same answer twice is a double submit; the opposite answer is refused both ways. */
function standingAnswer(
  input: MedicalEvaluationInput,
  recordId: string,
  clearedAt: Date | null | undefined,
): MedicalEvaluationResult {
  const standing: MedicalEvaluationOutcome = clearedAt ? "cleared" : "not_cleared";
  return standing === input.outcome
    ? { ok: true, recordId, outcome: standing, alreadyRecorded: true }
    : { ok: false, reason: "answer_already_recorded" };
}

/**
 * The earlier referral a letter older than this record may stand on, or "predates" when none covers it: an open
 * earlier referral must have flagged everything this one does, the letter must fall within its year, and the staffer
 * must confirm the current condition was evaluated.
 */
async function referralTheLetterCovers(
  tx: DbExecutor,
  input: MedicalEvaluationInput,
  held: WaiverRecord[],
  open: WaiverRecord,
  now: Date,
): Promise<WaiverRecord | "predates"> {
  const covering = earliestCoveringReferral(
    held,
    open,
    await recordsOnPassedSeats(tx, input.shopId, input.personId),
  );
  const withinItsYear =
    Date.parse(`${input.evaluatedOn}T00:00:00.000Z`) + WAIVER_SIGNATURE_VALIDITY_MS > now.getTime();
  if (
    covering === null ||
    input.evaluatedOn < calendarDateInTimezone(signatureInstant(covering), input.timeZone) ||
    !withinItsYear ||
    input.earlierLetterConfirmed !== true
  ) {
    return "predates";
  }
  return covering;
}

async function settleDiverForm(
  tx: DbExecutor,
  input: MedicalEvaluationInput,
  settle: {
    openId: string;
    openForm: string | null;
    usedForm: ReturnType<typeof diverFormToUse>;
    evidenceUrl: string | null;
    recordedBy: string;
  },
): Promise<void> {
  const { openId, openForm, usedForm, evidenceUrl, recordedBy } = settle;
  // A form used from another of the diver's holds moves: one column, one
  // file. A form on this row the staffer did not use is not evidence of
  // anything now, so it is queued for deletion rather than kept.
  if (usedForm && usedForm.recordId !== openId) {
    const moved = await releaseDiverMedicalFormFrom(
      tx,
      { shopId: input.shopId, waiverRecordId: usedForm.recordId },
      usedForm.url,
    );
    if (!moved) throw new Error("recordMedicalEvaluation: the diver's form moved");
  }
  if (openForm && openForm !== evidenceUrl) {
    await queueMediaDeletion(tx, {
      shopId: input.shopId,
      personId: input.personId,
      kind: "waiver_document",
      url: openForm,
    });
  }
  // Either way the diver's form went, the trail says who decided: accepted
  // as the evaluation, or received and not used (domain review 2 and 3).
  const formOutcome = usedForm
    ? { code: "medical_diver_form_accepted" as const, record: usedForm.recordId }
    : openForm
      ? { code: "medical_diver_form_not_used" as const, record: openId }
      : null;
  if (
    formOutcome &&
    !(await recordDiverActivity(tx, {
      shopId: input.shopId,
      personId: input.personId,
      actorPersonId: recordedBy,
      code: formOutcome.code,
      waiverRecordId: formOutcome.record,
    }))
  ) {
    throw new Error("recordMedicalEvaluation: the diver's form outcome was not recorded");
  }
}

async function recordEarlierLetter(
  tx: DbExecutor,
  input: MedicalEvaluationInput,
  letter: {
    covering: WaiverRecord;
    disclosedOn: string;
    recordId: string;
    recordedBy: string;
    now: Date;
  },
): Promise<number> {
  const { covering, disclosedOn, recordId, recordedBy, now } = letter;
  const names = await tx
    .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, input.shopId),
        or(eq(peopleWithRemoved.id, recordedBy), eq(peopleWithRemoved.id, input.personId)),
      ),
    );
  const nameOf = (id: string) =>
    mustExist(
      names.find((row) => row.id === id),
      "a name for the diver's trail",
    ).name;
  await tx.insert(activityEvents).values({
    shopId: input.shopId,
    tripId: null,
    bookingId: null,
    actorPersonId: recordedBy,
    subjectPersonId: input.personId,
    code: "medical_answered_by_earlier_letter",
    params: {
      actor: nameOf(recordedBy),
      diver: nameOf(input.personId),
      evaluated: input.evaluatedOn,
      referred: calendarDateInTimezone(signatureInstant(covering), input.timeZone),
      signed: disclosedOn,
      referral: covering.id,
      record: recordId,
      outcome: input.outcome,
    },
    occurredAt: now,
  });
  // The letter answered the open record only. A live seat still held by the
  // covering referral stays blocked until the desk records the letter there
  // too; counted here so the surface can say so plainly.
  const seatsStillHeld = await tx
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .innerJoin(bookings, eq(bookings.id, waiverRecords.bookingId))
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.personId, input.personId),
        eq(waiverRecords.status, "medical_review"),
        isNull(waiverRecords.supersededAt),
        isNull(waiverRecords.anonymizedAt),
        isNull(waiverRecords.medicalClearedAt),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
        eq(bookings.personId, waiverRecords.personId),
        seatNotCancelled,
      ),
    );
  return seatsStillHeld.length;
}

async function answerOpenReferral(
  tx: DbExecutor,
  input: MedicalEvaluationInput,
  now: Date,
): Promise<MedicalEvaluationResult> {
  const physicianName = input.physicianName?.trim() || null;
  const documentUrl = input.documentUrl ?? null;
  const diverFormRecordId = documentUrl ? null : (input.diverFormRecordId ?? null);
  const recordedBy = await activeStaffAttestorId(tx, input.shopId, input.recordedByPersonId);
  if (!recordedBy) return { ok: false, reason: "staff_not_found" };

  const held = await heldReferrals(tx, input.shopId, input.personId);

  // "Answered" is either stamp: a refusal resolves the question as
  // conclusively as a clearance does, and only an unanswered record is open
  // to be written.
  const answered = held.find(
    (record) => record.medicalClearedAt !== null || record.medicalClearanceDeclinedAt !== null,
  );
  const open = openReferral(held);
  if (!open) {
    if (!answered) return { ok: false, reason: "no_medical_hold" };
    return standingAnswer(input, answered.id, answered.medicalClearedAt);
  }

  // The evaluation must post-date the answers it clears. Both are calendar
  // dates at the shop: the disclosure instant becomes the day the staff saw
  // when the diver signed, and the doctor's form is dated the same way.
  const disclosedOn = calendarDateInTimezone(signatureInstant(open), input.timeZone);
  const covering =
    input.evaluatedOn < disclosedOn
      ? await referralTheLetterCovers(tx, input, held, open, now)
      : null;
  if (covering === "predates") return { ok: false, reason: "evaluation_predates_disclosure" };

  // The answered row is locked first, so a concurrent diver form is used, deleted, or refused (`waiver_records_diver_medical_form_held`).
  const locked = firstRow(
    await tx
      .select({
        form: waiverRecords.diverMedicalFormUrl,
        clearedAt: waiverRecords.medicalClearedAt,
        declinedAt: waiverRecords.medicalClearanceDeclinedAt,
      })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, open.id))
      .for("update"),
    "the unanswered medical hold",
  );
  const openForm = locked.form;
  const usedForm = diverFormRecordId
    ? diverFormToUse(held, open.id, openForm, diverFormRecordId)
    : null;
  const evidenceUrl = documentUrl ?? usedForm?.url ?? null;
  if (!evidenceUrl && !physicianName) return { ok: false, reason: "evidence_required" };
  const answeredFirst = locked.clearedAt !== null || locked.declinedAt !== null;
  if (diverFormRecordId && !usedForm && !answeredFirst) {
    return { ok: false, reason: "diver_form_gone" };
  }
  // A diver's file becomes evidence only when the staffer read it: typed the
  // physician from it, and opened it since it arrived.
  if (usedForm) {
    if (!physicianName) return { ok: false, reason: "diver_form_physician_required" };
    if (!(await staffOpenedDiverForm(tx, input.shopId, input.personId, recordedBy, usedForm))) {
      return { ok: false, reason: "diver_form_not_opened" };
    }
  }

  const cleared = input.outcome === "cleared";
  const answer = {
    medicalClearedAt: cleared ? now : null,
    medicalClearedByPersonId: cleared ? recordedBy : null,
    medicalClearanceDeclinedAt: cleared ? null : now,
    medicalClearanceDeclinedByPersonId: cleared ? null : recordedBy,
    medicalClearanceEvaluatedOn: input.evaluatedOn,
    medicalClearancePhysicianName: physicianName,
    medicalClearanceDocumentFromDiver: usedForm !== null,
    medicalClearanceDocumentUrl: evidenceUrl,
    diverMedicalFormUrl: null,
  };
  const written = await answerMedicalReferral(tx, recordKeyOf(open), answer);
  // Lost the race: somebody else answered in the same breath. Re-read rather
  // than assume it was the same answer — reporting a refusal as a recorded
  // clearance is the one mistake this whole path exists to prevent.
  if (!written) {
    const [current] = await tx
      .select({ clearedAt: waiverRecords.medicalClearedAt })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, open.id))
      .limit(1);
    return standingAnswer(input, open.id, current?.clearedAt);
  }
  if (!cleared) {
    await supersedeLiveWaivers(tx, { shopId: input.shopId, pendingOf: input.personId }, now);
  }
  await settleDiverForm(tx, input, {
    openId: open.id,
    openForm,
    usedForm,
    evidenceUrl,
    recordedBy,
  });
  if (!covering) {
    return { ok: true, recordId: written.id, outcome: input.outcome, alreadyRecorded: false };
  }
  const seatsStillHeld = await recordEarlierLetter(tx, input, {
    covering,
    disclosedOn,
    recordId: written.id,
    recordedBy,
    now,
  });
  return {
    ok: true,
    recordId: written.id,
    outcome: input.outcome,
    alreadyRecorded: false,
    earlierLetter: { referralId: covering.id, seatsStillHeld },
  };
}

/** Staff record a physician's answer; `docs/engineering/code-notes/db-waivers-waivers-medical.md`, "recordMedicalEvaluation". */
export async function recordMedicalEvaluation(
  db: AppDb,
  input: MedicalEvaluationInput,
): Promise<MedicalEvaluationResult> {
  const now = input.now ?? nowDate();
  const refused = entryRefusal(input, now);
  if (refused) return refused;
  const result = await db.transaction((tx) => answerOpenReferral(tx, input, now));
  // A physician's answer clears or holds every seat this diver has: open and
  // primed manifests re-read, after the commit.
  if (result.ok && !result.alreadyRecorded) {
    await publishManifestEventsForPerson(db, input.shopId, input.personId);
  }
  return result;
}

/** Give a seat whose physician said no a fresh release; `docs/engineering/code-notes/db-waivers-waivers-medical.md`. */
export async function retireMedicalRefusal(
  db: AppDb,
  input: { shopId: string; bookingId: string; actorPersonId: string; now?: Date },
): Promise<RetireMedicalRefusalResult> {
  const now = input.now ?? nowDate();
  const result = await db.transaction(async (tx): Promise<RetireMedicalRefusalResult> => {
    const roles = await loadActiveStaffRoles(tx, input.shopId, input.actorPersonId);
    if (!can(roles, "retireMedicalRefusal")) return { ok: false, reason: "not_authorized" };
    const [retired] = await retireDeclinedMedicalReview(tx, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      now,
    });
    if (!retired) return { ok: false, reason: "no_refusal" };
    return { ok: true, personId: retired.personId };
  });
  if (result.ok) await publishManifestEventsForPerson(db, input.shopId, result.personId);
  return result;
}

/** The stored physician evaluation's URL (never bytes) for one record, shop-scoped, with the diver id for the trail. */
export async function getMedicalClearanceDocument(
  db: DbExecutor,
  shopId: string,
  recordId: string,
): Promise<{ url: string; personId: string } | null> {
  // A malformed id is a uniform 404, not a 22P02 500 (`src/lib/platform/uuid.ts`).
  if (!isUuid(recordId)) return null;
  const [row] = await db
    // The person as well as the file: opening a diver's medical document is an
    // act their own record has to be able to show.
    .select({ url: waiverRecords.medicalClearanceDocumentUrl, personId: waiverRecords.personId })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.id, recordId),
        eq(waiverRecords.shopId, shopId),
        // Either answer: a refusal's letter is evidence too.
        or(
          isNotNull(waiverRecords.medicalClearedAt),
          isNotNull(waiverRecords.medicalClearanceDeclinedAt),
        ),
        // An erased diver's document is destroyed, and the row keeps the
        // stamp. Reading through it would be reaching for bytes that are gone.
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .limit(1);
  return row?.url ? { url: row.url, personId: row.personId } : null;
}

/** The chosen diver form, if still on the answered row or one of the diver's unanswered holds here. */
function diverFormToUse(
  held: readonly WaiverRecord[],
  openId: string,
  openForm: string | null,
  recordId: string,
): { recordId: string; url: string } | null {
  if (recordId === openId) return openForm ? { recordId, url: openForm } : null;
  const source = held.find(
    (record) =>
      record.id === recordId &&
      record.medicalClearedAt === null &&
      record.medicalClearanceDeclinedAt === null,
  );
  return source?.diverMedicalFormUrl ? { recordId, url: source.diverMedicalFormUrl } : null;
}

/** Whether this staffer opened this diver form since it arrived (`diver_medical_form_opened`). */
async function staffOpenedDiverForm(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  actorPersonId: string,
  form: { recordId: string },
): Promise<boolean> {
  const [read] = await tx
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .innerJoin(
      waiverRecords,
      and(eq(waiverRecords.id, form.recordId), eq(waiverRecords.shopId, activityEvents.shopId)),
    )
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        eq(activityEvents.code, "diver_medical_form_opened"),
        eq(activityEvents.actorPersonId, actorPersonId),
        eq(activityEvents.subjectPersonId, personId),
        sql`${activityEvents.params}->>'record' = ${form.recordId}`,
        gte(activityEvents.occurredAt, waiverRecords.diverMedicalFormSentAt),
      ),
    )
    .limit(1);
  return Boolean(read);
}

/** "Can't use this form": delete the form sent at `sentAt`, never one sent since, and trail it. Live staff only. */
export async function rejectDiverMedicalForm(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    recordId: string;
    sentAt: Date;
    actorPersonId: string;
  },
): Promise<RejectDiverMedicalFormResult> {
  return db.transaction(async (tx): Promise<RejectDiverMedicalFormResult> => {
    const actor = await activeStaffAttestorId(tx, input.shopId, input.actorPersonId);
    if (!actor) return { ok: false, reason: "not_authorized" };
    if (!isUuid(input.recordId)) return { ok: false, reason: "no_form" };
    const [held] = await tx
      .select({ url: waiverRecords.diverMedicalFormUrl })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.id, input.recordId),
          eq(waiverRecords.shopId, input.shopId),
          eq(waiverRecords.personId, input.personId),
          eq(waiverRecords.status, "medical_review"),
          isNull(waiverRecords.medicalClearedAt),
          isNull(waiverRecords.medicalClearanceDeclinedAt),
          isNull(waiverRecords.anonymizedAt),
          isNotNull(waiverRecords.diverMedicalFormUrl),
          eq(waiverRecords.diverMedicalFormSentAt, input.sentAt),
        ),
      )
      .for("update")
      .limit(1);
    if (!held?.url) return { ok: false, reason: "no_form" };
    await withdrawDiverMedicalForm(tx, { shopId: input.shopId, waiverRecordId: input.recordId });
    await queueMediaDeletion(tx, {
      shopId: input.shopId,
      personId: input.personId,
      kind: "waiver_document",
      url: held.url,
    });
    if (
      !(await recordDiverActivity(tx, {
        shopId: input.shopId,
        personId: input.personId,
        actorPersonId: actor,
        code: "medical_diver_form_not_used",
        waiverRecordId: input.recordId,
      }))
    ) {
      throw new Error("rejectDiverMedicalForm: the trail line was not written");
    }
    return { ok: true };
  });
}

/** The diver-sent form for staff (ADR 20261024-diver-sent-doctors-form): a URL, shop-scoped, never via an erased record. */
export async function getDiverMedicalForm(
  db: DbExecutor,
  shopId: string,
  recordId: string,
): Promise<{ url: string; personId: string } | null> {
  if (!isUuid(recordId)) return null;
  const [row] = await db
    .select({ url: waiverRecords.diverMedicalFormUrl, personId: waiverRecords.personId })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.id, recordId),
        eq(waiverRecords.shopId, shopId),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .limit(1);
  return row?.url ? { url: row.url, personId: row.personId } : null;
}

/** The newest diver form on any of the diver's unanswered holds here. */
export async function getDiverMedicalFormForHold(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<{ recordId: string; sentAt: Date } | null> {
  const [row] = await db
    .select({ recordId: waiverRecords.id, sentAt: waiverRecords.diverMedicalFormSentAt })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.status, "medical_review"),
        isNotNull(waiverRecords.diverMedicalFormUrl),
        isNull(waiverRecords.medicalClearedAt),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .orderBy(...unshownOrder(desc(waiverRecords.diverMedicalFormSentAt), desc(waiverRecords.id)))
    .limit(1);
  return row?.sentAt ? { recordId: row.recordId, sentAt: row.sentAt } : null;
}

type HeldRecord = typeof waiverRecords.$inferSelect;

/** The person behind a held release while its departure has not ended plus grace, or no doctor's page (security review r5-3, F3). */
async function heldPersonForDoctor(db: DbExecutor, record: HeldRecord, now: Date) {
  if (!awaitsPhysician(record) || !record.bookingId) return null;
  const [seat] = await db
    .select({
      tripEndsAt: trips.endsAt,
      minorDeclaredAt: bookings.minorDeclaredAt,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(bookings.id, record.bookingId),
        eq(bookings.shopId, record.shopId),
        seatHeld,
        eq(trips.status, "scheduled"),
      ),
    )
    .limit(1);
  if (!seat || !doctorPageWithinTrip(seat.tripEndsAt, now)) return null;
  const [person] = await db
    .select({
      fullName: people.fullName,
      dateOfBirth: people.dateOfBirth,
      locale: people.locale,
    })
    .from(people)
    .where(and(eq(people.id, record.personId), eq(people.shopId, record.shopId)))
    .limit(1);
  if (!person) return null;
  const today = calendarDateInTimezone(now, seat.timezone);
  return {
    ...person,
    minor: guardianSignatureRequired(person.dateOfBirth, today, seat.minorDeclaredAt !== null),
  };
}

/** The contact on file for a release's diver, read when the request resolved it. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function contactOnFile(
  db: DbExecutor,
  record: Pick<HeldRecord, "shopId" | "personId">,
): Promise<ReadContact | null> {
  const [person] = await db
    .select({ email: people.email, phone: people.phone })
    .from(people)
    .where(and(eq(people.id, record.personId), eq(people.shopId, record.shopId)))
    .limit(1);
  return person ?? null;
}

/** Whether the contact is still the one the request read (security review S1); the person row is share-locked. */
async function contactStillOnFile(
  db: DbExecutor,
  record: HeldRecord,
  read: ReadContact,
): Promise<boolean> {
  const [person] = await db
    .select({ email: peopleWithRemoved.email, phone: peopleWithRemoved.phone })
    .from(peopleWithRemoved)
    .where(
      and(
        eq(peopleWithRemoved.id, record.personId),
        eq(peopleWithRemoved.shopId, record.shopId),
        isNull(peopleWithRemoved.deletedAt),
      ),
    )
    .for("share")
    .limit(1);
  return person?.email === read.email && person?.phone === read.phone;
}

/** Whether the held waiver page offers the doctor's page at all. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function doctorPageOpen(
  db: DbExecutor,
  record: HeldRecord,
  now: Date = nowDate(),
): Promise<boolean> {
  return (await heldPersonForDoctor(db, record, now)) !== null;
}

/** The doctor's page's one read, from the diver's own link; null redirects. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function getDoctorReferral(
  db: DbExecutor,
  record: HeldRecord,
  now: Date = nowDate(),
): Promise<DoctorReferral | null> {
  const person = await heldPersonForDoctor(db, record, now);
  if (!person) return null;
  const hasItems = referralItems(record.medicalAnswers).length > 0;
  const unfinished =
    record.medicalAnswers !== null &&
    calculateMedicalResult(record.medicalAnswers).status === "incomplete";
  return {
    fullName: person.fullName,
    answers:
      hasItems && person.dateOfBirth ? "locked" : unfinished && !hasItems ? "unfinished" : "whole",
    formSent: record.diverMedicalFormSentAt !== null,
    locale: person.locale,
    minor: person.minor,
  };
}

/** `open`, `sent` or `closed`, asked before storing anything so a refusal leaves no orphan document. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function diverMedicalFormOpen(
  db: DbExecutor,
  record: HeldRecord,
  now: Date = nowDate(),
): Promise<"open" | "sent" | "closed"> {
  if (!(await heldPersonForDoctor(db, record, now))) return "closed";
  return record.diverMedicalFormSentAt === null ? "open" : "sent";
}

/**
 * Attach the diver-sent signed form once per release (ADR 20261024-diver-sent-doctors-form), only while it awaits a
 * physician (repeated in the statement). Anything but `sent` leaves the file for the caller to delete.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function attachDiverMedicalForm(
  db: DbExecutor,
  record: HeldRecord,
  url: string,
  /** The diver's contact as the request read it (`contactOnFile`). */
  readContact: ReadContact | null,
  now: Date = nowDate(),
): Promise<"sent" | "already" | "closed"> {
  if (!(await heldPersonForDoctor(db, record, now))) return "closed";
  // Still the contact the caller read the record through (security review
  // S1): a correction while the file was being stored revoked that link and
  // reopened the slot, and the old address must not fill it.
  if (!readContact) return "closed";
  const form = { url, sentAt: now };
  const written = await recordDiverMedicalForm(db, recordKeyOf(record), form, readContact);
  if (written) return "sent";
  if (!(await contactStillOnFile(db, record, readContact))) return "closed";
  const [current] = await db
    .select({
      sentAt: waiverRecords.diverMedicalFormSentAt,
      clearedAt: waiverRecords.medicalClearedAt,
      declinedAt: waiverRecords.medicalClearanceDeclinedAt,
      anonymizedAt: waiverRecords.anonymizedAt,
    })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.id, record.id), eq(waiverRecords.shopId, record.shopId)))
    .limit(1);
  // "Already" only for a hold still waiting with a form on it; an answered or
  // erased one is closed, whatever it holds.
  return current?.sentAt && !current.clearedAt && !current.declinedAt && !current.anonymizedAt
    ? "already"
    : "closed";
}

/**
 * The referral's answers behind the diver's date of birth (security review r5-3, F1, FIX-1): null when the page
 * would not open, `whole` with nothing to unlock, `mismatch` for a wrong date. The caller's rate limit paces guesses.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function revealDoctorReferral(
  db: DbExecutor,
  record: HeldRecord,
  enteredBirthdate: string,
  /** The diver's contact as the request read it (`contactOnFile`). */
  readContact: ReadContact | null,
  now: Date = nowDate(),
): Promise<DoctorReferralAnswers | "mismatch" | "whole" | null> {
  const person = await heldPersonForDoctor(db, record, now);
  if (!person) return null;
  // Still the contact the caller read the record through (security review
  // S1): a correction since then revoked that link, and the old address reads
  // nothing.
  if (!readContact || !(await contactStillOnFile(db, record, readContact))) return null;
  const items = referralItems(record.medicalAnswers);
  if (items.length === 0 || !person.dateOfBirth) return "whole";
  if (isValidCalendarDate(enteredBirthdate) && enteredBirthdate === person.dateOfBirth) {
    return { items, form: answeredMedicalForm(record.medicalAnswers) };
  }
  return "mismatch";
}
