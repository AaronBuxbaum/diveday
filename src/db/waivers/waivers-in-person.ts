/** Waivers: a release signed at the counter, attested by staff. Import via `./waivers`. */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  recordKeyOf,
  recordSignedWaiver,
  retireDeclinedMedicalReview,
  sealWaiverRecord,
  supersedeLiveWaivers,
} from "@/db/waivers/waiver-records";
import { isHeldToMedical } from "@/lib/bookings/participant-types";
import {
  type GuardianRelationship,
  type GuardianSigner,
  guardianSignatureMissing,
  guardianSignatureRequired,
  isGuardianRelationship,
  signingDate,
} from "@/lib/people/guardian";
import { personNamesMatch } from "@/lib/people/person-name";
import { nowDate } from "@/lib/time/clock";
import { inPersonAttestationProvider, namesakeAttestationProvider } from "@/lib/waivers/signatures";
import {
  computeWaiverIntegrityHash,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import {
  awaitsPhysician,
  bookingRecordLapsed,
  isCleanCompletion,
  isCompletedWaiverCurrent,
  isStandingRefusal,
  isUnresolvedMedicalHold,
  signatureTime,
  waiverClockInstant,
} from "@/lib/waivers/waivers";
import { getCurrentWaiverTemplate, shopTimezone } from "./waivers-templates";

export type InPersonWaiverOutcome =
  | { ok: true; recordId: string; alreadySigned: false }
  | { ok: true; recordId: string; alreadySigned: true; awaitsPhysician: boolean }
  | {
      ok: false;
      reason:
        | "booking_not_found"
        | "booking_unavailable"
        | "person_not_found"
        | "template_not_found"
        | "staff_not_found"
        | "medical_attestation_required"
        | "invalid_signature"
        /** The diver is a minor on the signing day and no guardian was named on the paper. */
        | "guardian_required"
        /** An unusable guardian signature or relationship; retyping fixes it. */
        | "guardian_invalid"
        /** The guardian has the diver's own name: the one cause an honest submission produces (a namesake family). */
        | "guardian_name_matches_diver"
        /**
         * The seat is held over who the diver is (H-20260724-one-person-per-email): an attested release would land on the
         * matched person irrevocably. Refused here, not left to surfaces; confirm identity first.
         */
        | "identity_unconfirmed";
    };

/**
 * The staffer whose name goes on a paper release, or null unless live staff of this shop now (deleted and disabled
 * excluded via `loadActiveStaffRoles` in `src/db/accounts/authz.ts`). The stamp may have to stand up in court.
 */
export async function activeStaffAttestorId(
  tx: DbExecutor,
  shopId: string,
  personId: string,
): Promise<string | null> {
  return requireActiveStaffId(tx, shopId, personId);
}

/** The diver a paper release will be filed for, resolved from either subject. */
type WaiverSigner = {
  ok: true;
  /** Null for a person-scoped record — there is no seat to stamp on it. */
  bookingId: string | null;
  personId: string;
  fullName: string;
  /** For the guardian rule (`src/lib/people/guardian.ts`); null when the shop never asked. */
  dateOfBirth: string | null;
  /** The booker said "Under 18"; with no seat, any upcoming seat of the person that says so. */
  minorDeclared: boolean;
  /** The seat's trip and kind, so a lapse is read where the roster reads it; null with no seat. */
  seat?: { startsAt: Date; endsAt: Date; heldToMedical: boolean };
};

async function bookingSigner(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date,
): Promise<WaiverSigner | Extract<InPersonWaiverOutcome, { ok: false }>> {
  const [booking] = await tx
    .select({
      id: bookings.id,
      personId: bookings.personId,
      fullName: peopleWithRemoved.fullName,
      dateOfBirth: peopleWithRemoved.dateOfBirth,
      minorDeclaredAt: bookings.minorDeclaredAt,
      tripStatus: tripsWithDeleted.status,
      tripStartsAt: tripsWithDeleted.startsAt,
      tripEndsAt: tripsWithDeleted.endsAt,
      participantType: bookings.participantType,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
    .limit(1);
  if (!booking) return { ok: false, reason: "booking_not_found" };
  if (booking.tripStatus !== "scheduled") return { ok: false, reason: "booking_unavailable" };
  // A held seat takes no attestation; `personSigner` names its diver directly, so needs no check.
  if (booking.identityUnconfirmedAt) return { ok: false, reason: "identity_unconfirmed" };
  return {
    ok: true,
    bookingId: booking.id,
    personId: booking.personId,
    fullName: booking.fullName,
    dateOfBirth: booking.dateOfBirth,
    // Its own booker's word, or any other seat of theirs still ahead, as readiness reads it.
    minorDeclared:
      booking.minorDeclaredAt !== null ||
      (await peopleMinorDeclared(tx, { shopId, personIds: [booking.personId], now })).has(
        booking.personId,
      ),
    seat: {
      startsAt: booking.tripStartsAt,
      endsAt: booking.tripEndsAt,
      heldToMedical: isHeldToMedical(booking.participantType),
    },
  };
}

/** The diver with no seat: a live record of this shop, no `diver` role required. */
async function personSigner(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  now: Date,
): Promise<WaiverSigner | Extract<InPersonWaiverOutcome, { ok: false }>> {
  const [person] = await tx
    .select({ id: people.id, fullName: people.fullName, dateOfBirth: people.dateOfBirth })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId), isNull(people.anonymizedAt)))
    .limit(1);
  if (!person) return { ok: false, reason: "person_not_found" };
  const declared = await peopleMinorDeclared(tx, { shopId, personIds: [person.id], now });
  return {
    ok: true,
    bookingId: null,
    personId: person.id,
    fullName: person.fullName,
    dateOfBirth: person.dateOfBirth,
    minorDeclared: declared.has(person.id),
    seat: undefined,
  };
}

type StandingRecordQuery = {
  shopId: string;
  bookingId: string | null;
  personId: string;
  templateGeneration: number;
  /** For the guardian rule: a minor's solo record is not "already done" (ADR 20260907-guardian-co-signature). */
  signer: GuardianSigner;
  now: Date;
  /** The seat's trip, so a release lapsing before it is replaced (`waiverClockInstant`). */
  seat?: { startsAt: Date; endsAt: Date; heldToMedical: boolean };
};

/** The idempotency check: a seat's existing answer, or a person's still-standing record (a lapsed one is being replaced). */
async function standingWaiverRecord(tx: DbExecutor, input: StandingRecordQuery) {
  const found = await seatOrPersonRecord(tx, input);
  if (!found || !isCleanCompletion(found)) return found;
  return (await newerRefusalOf(tx, input, signatureTime(found))) || found;
}

async function newerRefusalOf(tx: DbExecutor, input: StandingRecordQuery, since: number) {
  const signed = await tx
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.personId, input.personId),
        inArray(waiverRecords.status, ["completed", "medical_review"]),
      ),
    );
  const newestClean = Math.max(
    Number.NEGATIVE_INFINITY,
    ...signed
      .filter(
        (record) =>
          isCleanCompletion(record) &&
          isCompletedWaiverCurrent(record, input.templateGeneration, input.now),
      )
      .map(signatureTime),
  );
  return signed.find(
    (record) =>
      isStandingRefusal(record) &&
      signatureTime(record) >= since &&
      signatureTime(record) >= newestClean,
  );
}

async function seatOrPersonRecord(tx: DbExecutor, input: StandingRecordQuery) {
  if (input.bookingId) {
    const current = await tx
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.bookingId, input.bookingId), isNull(waiverRecords.supersededAt)));
    const clockAt = input.seat ? waiverClockInstant({ now: input.now, ...input.seat }) : input.now;
    return current.find(
      (record) =>
        (record.status === "completed" || record.status === "medical_review") &&
        !bookingRecordLapsed(
          record,
          input.templateGeneration,
          clockAt,
          input.seat?.heldToMedical ?? true,
        ) &&
        !guardianSignatureMissing(record, input.signer),
    );
  }
  const held = await tx
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.personId, input.personId),
        isNull(waiverRecords.supersededAt),
      ),
    );
  return held.find(
    (record) =>
      isUnresolvedMedicalHold(record) ||
      (isCompletedWaiverCurrent(record, input.templateGeneration, input.now) &&
        !guardianSignatureMissing(record, input.signer)),
  );
}

/**
 * Who a paper release is for: `{ bookingId }` (roster, check-in; stamps the seat, retires its pending link) or
 * `{ personId }` (the diver record; ADR 20260811-person-scoped-paper-waivers). One record clears every booking.
 */
export type InPersonWaiverSubject = { bookingId: string } | { personId: string };

/**
 * Staff record a paper release (ADR 20260718) as an immutable `in_person_attested` record. Clean releases only:
 * `medicalAttested` is required, flagged medical goes through the link. Live staff only; a booking subject must be a
 * live seat on a scheduled trip. Idempotent per subject (a person's lapsed release is replaced).
 */
export async function recordInPersonWaiver(
  db: AppDb,
  input: {
    shopId: string;
    subject: InPersonWaiverSubject;
    recordedByPersonId: string;
    medicalAttested: boolean;
    /** The minor's guardian countersignature, attested like the diver's (ADR 20260907-guardian-co-signature). */
    guardian?: {
      name: string;
      relationship: string;
      /**
       * The staffer's word that co-signer and diver share a name and both signed; honoured only when the names match,
       * recorded with the staffer inside the seal. The online path has no such field.
       */
      namesakeAttested?: boolean;
    };
    now?: Date;
  },
): Promise<InPersonWaiverOutcome> {
  const now = input.now ?? nowDate();
  if (!input.medicalAttested) return { ok: false, reason: "medical_attestation_required" };
  const bookingSubject = "bookingId" in input.subject ? input.subject.bookingId : null;
  // Set only when this call wrote a new release, so the manifest events go out
  // after the commit and not for an idempotent no-op.
  let signedPersonId: string | null = null;
  const outcome = await db.transaction(async (tx): Promise<InPersonWaiverOutcome> => {
    const attestedBy = await activeStaffAttestorId(tx, input.shopId, input.recordedByPersonId);
    if (!attestedBy) return { ok: false, reason: "staff_not_found" };

    const signer = bookingSubject
      ? await bookingSigner(tx, input.shopId, bookingSubject, now)
      : await personSigner(tx, input.shopId, (input.subject as { personId: string }).personId, now);
    if (!signer.ok) return signer;

    const timezone = await shopTimezone(tx, input.shopId);
    const guardianSigner: GuardianSigner = {
      dateOfBirth: signer.dateOfBirth,
      minorDeclared: signer.minorDeclared,
      timezone,
    };
    const minor = guardianSignatureRequired(
      signer.dateOfBirth,
      signingDate(now, timezone),
      signer.minorDeclared,
    );
    // Refused before anything is read or written, like the medical attestation
    // above: a paper release a minor signed alone is not a release the shop can
    // record as complete, and the crew's roster would say so the moment it was.
    let guardian: ReturnType<typeof inPersonAttestationProvider.capture> = null;
    let guardianRelationship: GuardianRelationship | null = null;
    if (minor) {
      if (!input.guardian) return { ok: false, reason: "guardian_required" };
      guardian = inPersonAttestationProvider.capture({
        signerName: input.guardian.name,
        agreed: true,
        signedAt: now,
      });
      if (!guardian || !isGuardianRelationship(input.guardian.relationship)) {
        return { ok: false, reason: "guardian_invalid" };
      }
      // Refused by default (a minor signing as their own guardian). The paper path alone passes with the namesake
      // tick, re-captured under `namesakeAttestationProvider`; never online (see `guardianEvidence`).
      if (personNamesMatch(guardian.signerName, signer.fullName)) {
        if (input.guardian.namesakeAttested !== true) {
          return { ok: false, reason: "guardian_name_matches_diver" };
        }
        guardian = namesakeAttestationProvider.capture({
          signerName: input.guardian.name,
          agreed: true,
          signedAt: now,
        });
        if (!guardian) return { ok: false, reason: "guardian_invalid" };
      }
      // A tick on a form whose two names differ asserts nothing, so it records
      // nothing: the assertion is only meaningful for the case it names, and a
      // flag silently honoured anywhere else would turn it into a habit.
      guardianRelationship = input.guardian.relationship;
    }

    const template = await getCurrentWaiverTemplate(tx, input.shopId);
    if (!template) return { ok: false, reason: "template_not_found" };

    const standing = await standingWaiverRecord(tx, {
      shopId: input.shopId,
      bookingId: signer.bookingId,
      personId: signer.personId,
      templateGeneration: template.materialGeneration,
      signer: guardianSigner,
      now,
      seat: signer.seat,
    });
    if (standing && !isStandingRefusal(standing)) {
      return {
        ok: true,
        recordId: standing.id,
        alreadySigned: true,
        awaitsPhysician: awaitsPhysician(standing),
      };
    }
    const evidence = inPersonAttestationProvider.capture({
      signerName: signer.fullName,
      agreed: true,
      signedAt: now,
    });
    if (!evidence) return { ok: false, reason: "invalid_signature" };

    await retireDeclinedMedicalReview(tx, {
      shopId: input.shopId,
      now,
      ...(signer.bookingId ? { bookingId: signer.bookingId } : { personId: signer.personId }),
    });
    // Retire this booking's pending link and any lapsed release; other bookings' links are left alone.
    if (signer.bookingId) {
      await supersedeLiveWaivers(tx, { shopId: input.shopId, bookingIds: [signer.bookingId] }, now);
    }

    const record = await recordSignedWaiver(tx, input.shopId, {
      bookingId: signer.bookingId,
      personId: signer.personId,
      templateId: template.id,
      templateTitle: template.title,
      templateVersion: template.version,
      templateGeneration: template.materialGeneration,
      templateBody: template.body,
      status: "completed",
      signedName: evidence.signerName,
      signatureMethod: evidence.method,
      recordedByPersonId: attestedBy,
      consentedAt: evidence.consentedAt,
      signedAt: evidence.signedAt,
      // Sealed below with the rest.
      signedVia: "desk",
      completedAt: now,
      ...(guardian && guardianRelationship
        ? {
            guardianName: guardian.signerName,
            guardianRelationship,
            // No address on a paper form: the staffer names who signed,
            // and reaching them is the diver's own contact's job.
            guardianEmail: null,
            guardianSignatureMethod: guardian.method,
            guardianConsentedAt: guardian.consentedAt,
            guardianSignedAt: guardian.signedAt,
          }
        : {}),
    });
    if (!record) throw new Error("recordInPersonWaiver: insert returned no row");
    const sealed = {
      ...record,
      integrityHash: computeWaiverIntegrityHash(record),
      integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
    };
    await sealWaiverRecord(tx, recordKeyOf(record), sealed, now);
    signedPersonId = record.personId;
    return { ok: true, recordId: record.id, alreadySigned: false };
  });
  if (signedPersonId) await publishManifestEventsForPerson(db, input.shopId, signedPersonId);
  return outcome;
}
