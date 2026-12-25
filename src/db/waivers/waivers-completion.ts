/** Waivers, the bearer's side: token, draft, guardian co-signature, emergency contact, completion. Import via `./waivers`. */

import { and, eq } from "drizzle-orm";
import { spendCapability } from "@/db/accounts/capabilities";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  bookings,
  capabilities,
  type DraftGuardian,
  includingRemoved,
  type MedicalAnswers,
  peopleWithRemoved,
  waiverRecords,
} from "@/db/schema";
import {
  markWaiverStarted,
  recordKeyOf,
  sealWaiverRecord,
  signPendingWaiver,
} from "@/db/waivers/waiver-records";
import { readEmergencyContact } from "@/lib/messages/contact";
import {
  type GuardianRelationship,
  guardianSignatureRequired,
  isGuardianRelationship,
  signingDate,
} from "@/lib/people/guardian";
import { personNamesMatch } from "@/lib/people/person-name";
import { readDraftMedicalAlert, readMedicalAlert } from "@/lib/safety/medical-alert";
import { nowDate } from "@/lib/time/clock";
import { validateMedicalAnswers } from "@/lib/waivers/medical";
import { localTypedConsentProvider } from "@/lib/waivers/signatures";
import {
  computeWaiverIntegrityHash,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { buildShopAnswers, draftShopAnswersFrom } from "@/lib/waivers/waiver-questions";
import { needsMedicalReview } from "@/lib/waivers/waivers";
import {
  currentRecordForToken,
  deskSawGuardian,
  draftDoorOf,
  getWaiverForToken,
  isCounterKey,
  refuseSignedElsewhere,
  releaseKeyLeadTyped,
  signedViaFor,
  type WaiverKey,
} from "./waiver-doors";
import { clearWaiverDrafts, recordDoorDraft } from "./waiver-drafts";
import {
  type EmergencyContactInput,
  recordPersonEmergencyContact,
} from "./waiver-emergency-contacts";
import { seatMinorDeclared } from "./waiver-signing";
import { getWaiverTemplateQuestions, shopTimezone } from "./waivers-templates";

type SaveWaiverDraftInput = {
  signerName?: string;
  acknowledged: boolean;
  medicalAnswers: MedicalAnswers;
  /** The guardian section as typed, for a parent who comes back to the link. */
  guardian?: DraftGuardian;
  /** Shop answers by question id; kept only when valid for the record's template version. Omitted leaves the draft. */
  shopAnswers?: Readonly<Record<string, string>>;
  /** The crew medical alert as typed; omitted leaves the draft. */
  medicalAlert?: string;
  emergencyContact?: EmergencyContactInput;
  now?: Date;
};

export async function recordWaiverDraft(
  db: AppDb,
  token: WaiverKey,
  input: SaveWaiverDraftInput,
): Promise<boolean> {
  const initial = await currentRecordForToken(db, token, input.now);
  if (!initial) return false;
  return db.transaction(async (tx) => {
    if (await lockWaiverForWriting(tx, initial)) return false;
    return saveWaiverDraftLocked(tx, token, input);
  });
}

async function saveWaiverDraftLocked(
  db: DbExecutor,
  token: WaiverKey,
  input: SaveWaiverDraftInput,
): Promise<boolean> {
  const state = await getWaiverForToken(db, token, input.now);
  if (state.state !== "available") return false;
  const now = input.now ?? nowDate();
  const shopAnswers = input.shopAnswers;
  const draftShopAnswers =
    shopAnswers === undefined
      ? undefined
      : draftShopAnswersFrom(
          await getWaiverTemplateQuestions(db, state.record.shopId, state.record.templateId),
          (id) => shopAnswers[id],
        );
  // Template-question reads can wait on I/O; the bearer must still be live
  // at the write even though its row stayed locked throughout.
  if ((await getWaiverForToken(db, token, input.now ?? nowDate())).state !== "available")
    return false;
  const saved = await markWaiverStarted(db, recordKeyOf(state.record), now);
  if (saved)
    await recordDoorDraft(db, draftDoorOf(token), {
      signerName: input.signerName?.trim() || null,
      acknowledged: input.acknowledged,
      medicalAnswers: input.medicalAnswers,
      guardian: input.guardian,
      shopAnswers: draftShopAnswers,
      medicalAlert:
        input.medicalAlert === undefined ? undefined : readDraftMedicalAlert(input.medicalAlert),
      now,
    });
  if (saved && input.emergencyContact) {
    if (state.record.bookingId)
      await saveEmergencyContact(db, state.record.bookingId, input.emergencyContact);
    else
      await recordPersonEmergencyContact(db, {
        shopId: state.record.shopId,
        personId: state.record.personId,
        ...input.emergencyContact,
      });
  }
  return Boolean(saved);
}

export type CompleteWaiverOutcome =
  | { ok: true; status: "completed" | "medical_review"; idempotent: boolean }
  | {
      ok: false;
      /** A required shop answer is blank or malformed; shop questions never gate (dive-domain review B1). */
      reason: "invalid_shop_answers";
      /** The first refused question in the shop's order, for the page to ring. */
      questionId: string;
    }
  | {
      ok: false;
      reason:
        | "unavailable"
        | "invalid_signature"
        | "name_mismatch"
        | "invalid_medical"
        /** Too long or holds a control character; the alert never gates. */
        | "invalid_medical_alert"
        /** The diver is a minor on the signing day and no guardian section came with the signature. */
        | "guardian_required"
        /** A minor signing on a door the desk never vouched a guardian for. */
        | "guardian_at_counter"
        /** A guardian section came, and it is not a signature: no consent, no relationship, no email, or the diver's own name. */
        | "guardian_invalid"
        /** The booking is a held seat: nothing is signed onto the matched record until the desk confirms. */
        | "identity_unconfirmed"
        /** A counter link's release was already signed; answers not saved (attacker review S1). */
        | "already_signed"
        /** Signed through another door first; answers not saved, trail notes `waiver_answers_after_signing`. */
        | "signed_elsewhere";
    };

/** Local part, `@`, domain with a dot. */
const GUARDIAN_EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type GuardianInput = {
  name: string;
  relationship: string;
  email: string;
  agreed: boolean;
};

/** The guardian evidence to write, or why not; a co-signer with the diver's own name is refused. */
function guardianEvidence(
  guardian: GuardianInput,
  diverFullName: string,
  now: Date,
):
  | {
      ok: true;
      name: string;
      relationship: GuardianRelationship;
      /** Null when the family gave none — the column is nullable. */
      email: string | null;
      method: string;
      consentedAt: Date;
      signedAt: Date;
    }
  | { ok: false } {
  const evidence = localTypedConsentProvider.capture({
    signerName: guardian.name,
    agreed: guardian.agreed,
    signedAt: now,
  });
  if (!evidence) return { ok: false };
  if (!isGuardianRelationship(guardian.relationship)) return { ok: false };
  const email = guardian.email.trim().toLowerCase();
  // Optional, but a malformed address is refused, never stored silently as null.
  if (email !== "" && !GUARDIAN_EMAIL_SHAPE.test(email)) return { ok: false };
  // The online path has no namesake exception: unlike paper, nobody watched two people sign.
  if (personNamesMatch(evidence.signerName, diverFullName)) return { ok: false };
  return {
    ok: true,
    name: evidence.signerName,
    relationship: guardian.relationship,
    email: email === "" ? null : email,
    method: evidence.method,
    consentedAt: evidence.consentedAt,
    signedAt: evidence.signedAt,
  };
}

function completedStatus(
  status: typeof waiverRecords.$inferSelect.status,
): "completed" | "medical_review" {
  return status === "medical_review" ? "medical_review" : "completed";
}

type CompleteWaiverInput = {
  signerName: string;
  agreed: boolean;
  medicalAnswers: MedicalAnswers;
  emergencyContact?: EmergencyContactInput;
  /** The guardian's half; required for a minor on the signing day, ignored for an adult. */
  guardian?: GuardianInput;
  /** Shop answers by id; questions come from the record's own template version (dive-domain review B1). */
  shopAnswers?: Readonly<Record<string, string>>;
  /** The crew medical alert as typed; stored trimmed, blank as null; nothing reads what it says. */
  medicalAlert?: string;
  now?: Date;
};

async function lockWaiverForWriting(
  tx: DbExecutor,
  initial: typeof waiverRecords.$inferSelect,
): Promise<"unavailable" | "identity_unconfirmed" | null> {
  // Erasure and person merge take the matching exclusive lock before rows.
  await lockBoardingCertificationEvidence(tx, initial.shopId, "boarding");
  // Person before booking, the same lock order as link issuers and provider sends.
  const [person] = await tx
    .select({
      id: peopleWithRemoved.id,
      anonymizedAt: peopleWithRemoved.anonymizedAt,
      mergedIntoPersonId: peopleWithRemoved.mergedIntoPersonId,
    })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, initial.personId), eq(peopleWithRemoved.shopId, initial.shopId)),
    )
    // diveday:allow-update-lock: the signer and guardian facts must not change while the signature is recorded.
    .for("update")
    .limit(1);
  if (!person || person.anonymizedAt || person.mergedIntoPersonId) return "unavailable";
  if (initial.bookingId) {
    const [seat] = await lockSeatRows(
      tx
        .select({
          personId: bookings.personId,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.id, initial.bookingId), eq(bookings.shopId, initial.shopId))),
    );
    if (!seat || seat.personId !== initial.personId) return "unavailable";
    if (seat.identityUnconfirmedAt) return "identity_unconfirmed";
  }
  const [record] = await tx
    .select()
    .from(waiverRecords)
    .where(and(eq(waiverRecords.id, initial.id), eq(waiverRecords.shopId, initial.shopId)))
    .for("update")
    .limit(1);
  if (
    !record ||
    record.supersededAt ||
    record.personId !== initial.personId ||
    record.bookingId !== initial.bookingId
  )
    return "unavailable";
  return null;
}

export async function completeWaiver(
  db: AppDb,
  token: WaiverKey,
  input: CompleteWaiverInput,
): Promise<CompleteWaiverOutcome> {
  const initial = await currentRecordForToken(db, token, input.now);
  if (!initial) return closedOutcome(db, token, input.now);
  const outcome = await db.transaction(async (tx): Promise<CompleteWaiverOutcome> => {
    const refusal = await lockWaiverForWriting(tx, initial);
    if (refusal) return { ok: false, reason: refusal };
    // The underlying and outer expiry are both checked by the locked reader.
    return completeWaiverLocked(tx, token, input);
  });
  if (outcome.ok && !outcome.idempotent)
    await publishManifestEventsForPerson(db, initial.shopId, initial.personId);
  return outcome;
}

async function completeWaiverLocked(
  db: DbExecutor,
  token: WaiverKey,
  input: CompleteWaiverInput,
): Promise<CompleteWaiverOutcome> {
  const now = input.now ?? nowDate();
  const evidence = localTypedConsentProvider.capture({
    signerName: input.signerName,
    agreed: input.agreed,
    signedAt: now,
  });
  if (!evidence) return { ok: false, reason: "invalid_signature" };

  const state = await getWaiverForToken(db, token, now);
  if (state.state === "unavailable") return closedOutcome(db, token, now);
  if (state.state === "completed") return signedOutcome(db, token, state.record.status, now);

  // The typed name is the signature: `personNamesMatch` tolerates case, accents, order and an initial,
  // and refuses a changed name token. Refused before the record is touched, so the link stays signable.
  const [signer] = await db
    .select({ fullName: peopleWithRemoved.fullName, dateOfBirth: peopleWithRemoved.dateOfBirth })
    .from(includingRemoved(peopleWithRemoved))
    .where(eq(peopleWithRemoved.id, state.record.personId))
    .limit(1);
  if (!signer || !personNamesMatch(evidence.signerName, signer.fullName)) {
    return { ok: false, reason: "name_mismatch" };
  }

  // A minor needs a guardian co-signature (ADR 20260907-guardian-co-signature), judged on the shop's day from the
  // birth date on file, never the form. Refused before the record is touched.
  const timezone = await shopTimezone(db, state.record.shopId);
  const minor = guardianSignatureRequired(
    signer.dateOfBirth,
    signingDate(now, timezone),
    // The booker's "Under 18" on this release's seat, read where the page
    // reads it, so the two can never disagree about asking.
    await seatMinorDeclared(db, state.record, now),
  );
  let guardian: ReturnType<typeof guardianEvidence> | null = null;
  // A minor on a counter door needs the desk's word that a guardian is here, given for this code.
  if (minor && isCounterKey(token) && !(await deskSawGuardian(db, token, state.record.personId)))
    return { ok: false, reason: "guardian_at_counter" };
  // A mailed link to a minor whose contact a party lead typed cannot prove a guardian.
  if (minor && (await releaseKeyLeadTyped(db, token, state.record.personId)))
    return { ok: false, reason: "guardian_at_counter" };
  if (minor) {
    if (!input.guardian) return { ok: false, reason: "guardian_required" };
    guardian = guardianEvidence(input.guardian, signer.fullName, now);
    if (!guardian.ok) return { ok: false, reason: "guardian_invalid" };
  }

  // Every applicable question must be answered. `requireCurrent`: a retired version stays readable but never
  // takes a new signature.
  const medicalValidation = validateMedicalAnswers(input.medicalAnswers, {
    requireComplete: true,
    requireCurrent: true,
  });
  if (!medicalValidation.ok) {
    return { ok: false, reason: "invalid_medical" };
  }
  // Shop questions come from the version the link was issued under; refused before the record is touched.
  // No answer reaches the status or the medical review.
  const questions = await getWaiverTemplateQuestions(
    db,
    state.record.shopId,
    state.record.templateId,
  );
  const submittedShopAnswers = input.shopAnswers ?? {};
  const shopAnswers = buildShopAnswers(questions, (id) =>
    Object.hasOwn(submittedShopAnswers, id) ? submittedShopAnswers[id] : null,
  );
  if (!shopAnswers.ok) {
    return { ok: false, reason: "invalid_shop_answers", questionId: shopAnswers.questionId };
  }
  // The medical alert is refused only for its shape; `needsMedicalReview` never reads it.
  const medicalAlert = readMedicalAlert(input.medicalAlert);
  if (!medicalAlert.ok) return { ok: false, reason: "invalid_medical_alert" };
  const medicalReviewRequired = needsMedicalReview(input.medicalAnswers);
  const status = medicalReviewRequired ? ("medical_review" as const) : ("completed" as const);
  // The questionnaire and template reads above can wait past either the
  // wrapper's or the underlying link's expiry. Recheck at the write boundary.
  const atWrite = await getWaiverForToken(db, token, input.now ?? nowDate());
  if (atWrite.state === "unavailable") return closedOutcome(db, token, input.now ?? nowDate());
  if (atWrite.state === "completed")
    return signedOutcome(db, token, atWrite.record.status, input.now ?? nowDate());
  // The link is spent in this transaction; a refusal below rolls the spend back.
  if (token.kind !== "thread") {
    const spent = await spendCapability(db, {
      purpose: token.purpose,
      token: token.token,
      now: input.now ?? nowDate(),
      alsoRequire: and(
        eq(capabilities.shopId, token.shopId),
        eq(capabilities.waiverRecordId, token.recordId),
      ),
    });
    if (!spent) return { ok: false, reason: "unavailable" };
  }
  const saved = await signPendingWaiver(db, recordKeyOf(state.record), {
    status,
    signedName: evidence.signerName,
    signatureMethod: evidence.method,
    consentedAt: evidence.consentedAt,
    signedAt: evidence.signedAt,
    medicalAnswers: input.medicalAnswers,
    medicalReviewRequired,
    // In the same pending-guarded update as the signature, so the seal
    // below covers it. Null exactly when the version asked nothing.
    shopAnswers: shopAnswers.snapshot,
    // Sealed with the signature only when there is one (`signedMetadata`).
    medicalAlert: medicalAlert.value,
    // Which kind of door signed, sealed with the signature.
    signedVia: signedViaFor(token),
    completedAt: now,
    // The guardian's half, on a minor's release only.
    ...(guardian?.ok
      ? {
          guardianName: guardian.name,
          guardianRelationship: guardian.relationship,
          guardianEmail: guardian.email,
          guardianSignatureMethod: guardian.method,
          guardianConsentedAt: guardian.consentedAt,
          guardianSignedAt: guardian.signedAt,
        }
      : {}),
  });
  if (saved) {
    // Drafts go with the signature: a draft of a signed release is a second copy of medical data.
    await clearWaiverDrafts(db, state.record.shopId, [saved.id]);
    const sealed = {
      ...saved,
      integrityHash: computeWaiverIntegrityHash(saved),
      integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
    };
    await sealWaiverRecord(db, recordKeyOf(saved), sealed, now);
    if (input.emergencyContact) {
      if (state.record.bookingId) {
        await saveEmergencyContact(db, state.record.bookingId, input.emergencyContact);
      } else {
        await recordPersonEmergencyContact(db, {
          shopId: state.record.shopId,
          personId: state.record.personId,
          name: input.emergencyContact.name,
          phone: input.emergencyContact.phone,
        });
      }
    }
    return { ok: true, status: completedStatus(saved.status), idempotent: false };
  }

  // Another submit won the race. Do not overwrite its evidence; report that
  // stable result instead, which makes duplicate browser submits harmless.
  const current = await currentRecordForToken(db, token);
  if (current?.status === "completed" || current?.status === "medical_review")
    return signedOutcome(db, token, current.status, now);
  return closedOutcome(db, token, now);
}

/** A submit that found its release signed: `already_signed` via counter (attacker review S1), `signed_elsewhere` via another door, else the same door's repeat. */
async function signedOutcome(
  db: DbExecutor,
  token: WaiverKey,
  status: typeof waiverRecords.$inferSelect.status,
  now: Date,
): Promise<CompleteWaiverOutcome> {
  if (isCounterKey(token)) return { ok: false, reason: "already_signed" };
  if (await refuseSignedElsewhere(db, token, now)) return { ok: false, reason: "signed_elsewhere" };
  return { ok: true, status: completedStatus(status), idempotent: true };
}

/** A submit whose key reaches nothing: `signed_elsewhere` when another door signed first. */
async function closedOutcome(
  db: DbExecutor,
  token: WaiverKey,
  now: Date = nowDate(),
): Promise<CompleteWaiverOutcome> {
  return (await refuseSignedElsewhere(db, token, now))
    ? { ok: false, reason: "signed_elsewhere" }
    : { ok: false, reason: "unavailable" };
}

/** Write the emergency contact as a pair or not at all (`readEmergencyContact`); blanks never wipe. Reached via the booking. */
async function saveEmergencyContact(
  db: DbExecutor,
  bookingId: string,
  contact: EmergencyContactInput,
): Promise<void> {
  const submitted = readEmergencyContact(contact);
  if (submitted.kind !== "pair") return;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [booking] = await db
    .select({ personId: bookings.personId, identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  // A held seat's link may be in someone else's hands: never write onto the
  // diver record it was matched to until staff confirm who it is.
  if (!booking || booking.identityUnconfirmedAt) return;
  await db.update(peopleWithRemoved).set(patch).where(eq(peopleWithRemoved.id, booking.personId));
}
