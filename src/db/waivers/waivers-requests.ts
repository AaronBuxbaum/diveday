/**
 * Waivers: opening a release to sign, for a seat or a person. The record
 * carries no link and no clock: a seat's release is signed on its holder's
 * thread link or a counter link, and a release with no seat on a counter link
 * or a release link (`src/lib/accounts/capabilities.ts`). Imported through
 * the `./waivers` barrel.
 */

import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { mintCapability } from "@/db/accounts/capabilities";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import {
  bookings,
  capabilities,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { issueWaiverRecord, supersedeLiveWaivers } from "@/db/waivers/waiver-records";
import { can } from "@/lib/accounts/authz";
import { isHeldToMedical } from "@/lib/bookings/participant-types";
import { type GuardianSigner, guardianSignatureMissing } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import {
  bookingRecordLapsed,
  effectiveWaiverForBooking,
  isCleanCompletion,
  isCompletedWaiverCurrent,
  isUnclearedReferral,
  waiverClockInstant,
  waiverStanding,
} from "@/lib/waivers/waivers";
import { WAIVER_STATE_COLUMNS } from "./waiver-record-columns";
import { seatMinorDeclared } from "./waiver-signing";
import { listSignedWaiversByPerson } from "./waivers-audit";
import { threadWaiverKey, type WaiverKey, waiverLinkDoor } from "./waivers-completion";
import { getCurrentWaiverTemplate, shopTimezone } from "./waivers-templates";

export type IssueWaiverRefusal = {
  ok: false;
  reason:
    | "booking_not_found"
    | "booking_unavailable"
    | "person_not_found"
    | "template_not_found"
    | "already_completed"
    | "not_authorized"
    /**
     * The booking is a held seat (`identity_unconfirmed_at`): whoever holds
     * the link may not be the matched person, so none is issued until the
     * desk confirms who it is (mirroring `bookingSigner`).
     */
    | "identity_unconfirmed";
};

/** A release opened for signing. */
export type OpenedRelease = { ok: true; recordId: string };

export type IssueWaiverOutcome =
  | {
      ok: true;
      recordId: string;
      /**
       * A server-side key that signs this release, never a URL: the seat's
       * thread key, or for a release with no seat a release link's key.
       */
      key: WaiverKey;
    }
  | IssueWaiverRefusal;

type IssueWaiverInput = {
  shopId: string;
  bookingId?: string;
  personId?: string;
  expectedPersonId?: string;
  expectedTripId?: string;
  actorPersonId?: string | null;
  now?: Date;
};

type OpenReleaseInput = Omit<IssueWaiverInput, "actorPersonId"> & { actorPersonId: string | null };

/**
 * **Open a release and hand back a key that signs it**, for the fact layer (`src/db/facts`) and
 * the tests: the diver's side of a release, without a link anyone was sent. A seat's key is its
 * thread key; a release with no seat gets a fresh release link (`release_link`), whose key it
 * returns, so the signature spends it as an emailed link's would. No token comes back, and no
 * staff surface calls it: a staffer's link is the counter link (`issueAndDeliverPersonWaiver`).
 */
export async function issueWaiverRequest(
  db: DbExecutor,
  input: IssueWaiverInput,
): Promise<IssueWaiverOutcome> {
  // mutation-ok: an actor id is a uuid or absent, never empty, so ?? and || agree
  const opened = await openRelease(db, { ...input, actorPersonId: input.actorPersonId ?? null });
  if (!opened.ok) return opened;
  if (input.bookingId) {
    const key = await threadWaiverKey(db, { shopId: input.shopId, bookingId: input.bookingId });
    if (key?.recordId !== opened.recordId) return { ok: false, reason: "booking_not_found" };
    return { ...opened, key };
  }
  const link = await mintCapability(db, {
    purpose: "release_link",
    shopId: input.shopId,
    subjectId: opened.recordId,
    now: input.now,
  });
  const door = await waiverLinkDoor(db, link.token, { now: input.now });
  if (door?.door !== "release") return { ok: false, reason: "person_not_found" };
  return { ...opened, key: door.key };
}

export type OpenThreadWaiverOutcome = { ok: true; recordId: string } | IssueWaiverRefusal;

/**
 * **Open the seat's release in the diver's own thread**. The caller has verified the readiness
 * capability for `bookingId`, and the release is signed on that same link
 * (`/ready/<token>/waiver`), so no waiver link is handed to anyone. A live record on the current
 * terms is kept, with its draft; anything else is superseded by a fresh one (`openRelease`). The
 * booking confirmation opens it too (`openJoinSignStep`): the mail's Sign step is that link's
 * `/ready/<token>/waiver`, never a waiver link.
 */
export async function openWaiverInThread(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    /** The seat's holder and departure the caller observed; a move between reads refuses. */
    expectedPersonId: string;
    expectedTripId: string;
    actorPersonId: string | null;
    now?: Date;
  },
): Promise<OpenThreadWaiverOutcome> {
  const outcome = await openRelease(db, input);
  return outcome.ok ? { ok: true, recordId: outcome.recordId } : outcome;
}

/**
 * **Open a release with no seat**: the record a counter link or
 * a release link will name. The caller mints the link; the record carries
 * none, and no clock of its own.
 */
export async function openPersonRelease(
  db: DbExecutor,
  input: { shopId: string; personId: string; actorPersonId: string | null; now?: Date },
): Promise<OpenedRelease | IssueWaiverRefusal> {
  return openRelease(db, { ...input, expectedPersonId: input.personId });
}

/** H-20261007-after-physician-says-no: whom a physician's "no" stands over, and when each was recorded. */
async function standingRefusals(
  db: DbExecutor,
  shopId: string,
  personIds: string[],
  at: Date,
): Promise<Map<string, Date>> {
  // mutation-ok: a template's material generation starts at 1, so ?? and || agree
  const generation = (await getCurrentWaiverTemplate(db, shopId))?.materialGeneration ?? null;
  const signed = await listSignedWaiversByPerson(db, shopId, personIds);
  const refusals = new Map<string, Date>();
  for (const [personId, personSignedWaivers] of signed) {
    const effective = effectiveWaiverForBooking({
      bookingWaiver: null,
      personSignedWaivers,
      currentTemplateVersion: generation,
      now: at,
    });
    // mutation-ok: only a standing refusal carries a decline stamp, so the check and the stamp agree
    if (waiverStanding(effective) !== "medical_not_cleared") continue;
    if (effective?.medicalClearanceDeclinedAt)
      refusals.set(personId, effective.medicalClearanceDeclinedAt);
  }
  return refusals;
}

async function mayRetireRefusal(db: DbExecutor, shopId: string, actorPersonId: string | null) {
  // mutation-ok: a null actor holds no staff role, so the lookup would answer false as well
  if (actorPersonId === null) return false;
  return can(await loadActiveStaffRoles(db, shopId, actorPersonId), "retireMedicalRefusal");
}

/** H-20261007-after-physician-says-no: a send that would open a release over a standing refusal. */
export async function refusalHoldsSend(
  db: DbExecutor,
  input: {
    shopId: string;
    actorPersonId: string | null;
    personId?: string;
    bookingIds?: readonly string[];
    at?: Date;
  },
): Promise<boolean> {
  const { bookingIds = [], at = nowDate() } = input;
  const seats = await db
    .select({ personId: bookings.personId, bookingId: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, input.shopId), inArray(bookings.id, [...bookingIds])));
  const targets = [
    // mutation-ok: no refusal stands over an absent person, so naming one changes nothing
    ...(input.personId ? [{ personId: input.personId, bookingId: null }] : []),
    ...seats,
  ];
  if (targets.length === 0) return false;
  const refusals = await standingRefusals(
    db,
    input.shopId,
    targets.map((target) => target.personId),
    at,
  );
  const refused = targets.flatMap((target) => {
    const refusedAt = refusals.get(target.personId);
    return refusedAt ? [{ ...target, refusedAt }] : [];
  });
  if (refused.length === 0) return false;
  const given = await db
    .select({ personId: waiverRecords.personId, bookingId: waiverRecords.bookingId })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.status, "pending"),
        isNull(waiverRecords.supersededAt),
        or(
          ...refused.map((target) =>
            and(
              eq(waiverRecords.personId, target.personId),
              target.bookingId
                ? eq(waiverRecords.bookingId, target.bookingId)
                : isNull(waiverRecords.bookingId),
              gt(waiverRecords.createdAt, target.refusedAt),
            ),
          ),
        ),
      ),
    );
  const held = refused.some(
    (target) =>
      !given.some((row) => row.personId === target.personId && row.bookingId === target.bookingId),
  );
  if (held) return !(await mayRetireRefusal(db, input.shopId, input.actorPersonId));
  return false;
}

/**
 * **The one rule for whether there is a release to sign, and on which terms.**
 *
 * - A signature that still stands refuses (`already_completed`).
 * - A pending, unsuperseded record on the shop's current terms is kept, with
 *   its draft: asking twice never costs a diver what they typed. A record
 *   carries no expiry of its own; the link that opens it does.
 * - Anything else is superseded and a fresh record opened on the current
 *   terms, so a signature is never collected against wording the shop has
 *   withdrawn.
 */
async function openRelease(
  db: DbExecutor,
  input: OpenReleaseInput,
): Promise<OpenedRelease | IssueWaiverRefusal> {
  if (!input.bookingId && !input.personId) return { ok: false, reason: "person_not_found" };
  const recordId = randomUUID();

  const issue = async (tx: DbExecutor): Promise<OpenedRelease | IssueWaiverRefusal> => {
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
    const candidate = input.bookingId
      ? await tx
          .select({
            id: bookings.id,
            personId: bookings.personId,
            tripId: bookings.tripId,
            minorDeclaredAt: bookings.minorDeclaredAt,
            tripStatus: tripsWithDeleted.status,
            tripStartsAt: tripsWithDeleted.startsAt,
            tripEndsAt: tripsWithDeleted.endsAt,
            identityUnconfirmedAt: bookings.identityUnconfirmedAt,
            participantType: bookings.participantType,
          })
          .from(bookings)
          .innerJoin(
            includingDeleted(tripsWithDeleted),
            and(
              eq(tripsWithDeleted.id, bookings.tripId),
              eq(tripsWithDeleted.shopId, bookings.shopId),
            ),
          )
          .where(
            and(
              eq(bookings.id, input.bookingId),
              eq(bookings.shopId, input.shopId),
              seatNotCancelled,
            ),
          )
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : null;
    if (input.bookingId && !candidate) return { ok: false, reason: "booking_not_found" };
    const personId = candidate?.personId ?? input.personId;
    if (!personId) return { ok: false, reason: "person_not_found" };
    const [lockedPerson] = await tx
      .select({
        id: peopleWithRemoved.id,
        dateOfBirth: peopleWithRemoved.dateOfBirth,
        anonymizedAt: peopleWithRemoved.anonymizedAt,
        mergedIntoPersonId: peopleWithRemoved.mergedIntoPersonId,
      })
      .from(includingRemoved(peopleWithRemoved))
      .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, input.shopId)))
      // diveday:allow-update-lock: issuance and signing use the same person-before-waiver order.
      .for("update")
      .limit(1);
    if (!lockedPerson || lockedPerson.anonymizedAt || lockedPerson.mergedIntoPersonId)
      return { ok: false, reason: "person_not_found" };
    let booking = candidate;
    if (candidate && input.bookingId) {
      const [lockedBooking] = await lockSeatRows(
        tx
          .select({
            id: bookings.id,
            personId: bookings.personId,
            tripId: bookings.tripId,
            minorDeclaredAt: bookings.minorDeclaredAt,
            tripStatus: tripsWithDeleted.status,
            tripStartsAt: tripsWithDeleted.startsAt,
            tripEndsAt: tripsWithDeleted.endsAt,
            identityUnconfirmedAt: bookings.identityUnconfirmedAt,
            participantType: bookings.participantType,
          })
          .from(bookings)
          .innerJoin(
            includingDeleted(tripsWithDeleted),
            and(
              eq(tripsWithDeleted.id, bookings.tripId),
              eq(tripsWithDeleted.shopId, bookings.shopId),
            ),
          )
          .where(
            and(
              eq(bookings.id, input.bookingId),
              eq(bookings.shopId, input.shopId),
              seatNotCancelled,
            ),
          ),
        { of: bookings },
      );
      if (
        !lockedBooking ||
        lockedBooking.personId !== candidate.personId ||
        lockedBooking.tripId !== candidate.tripId ||
        lockedBooking.personId !== lockedPerson.id ||
        (input.expectedPersonId && lockedBooking.personId !== input.expectedPersonId) ||
        (input.expectedTripId && lockedBooking.tripId !== input.expectedTripId)
      ) {
        return { ok: false, reason: "booking_not_found" };
      }
      booking = lockedBooking;
      if (booking.tripStatus !== "scheduled") {
        return { ok: false, reason: "booking_unavailable" };
      }
      if (booking.identityUnconfirmedAt) return { ok: false, reason: "identity_unconfirmed" };
    }
    let dateOfBirth = lockedPerson.dateOfBirth;
    if (!booking) {
      const [person] = await tx
        .select({ id: people.id, dateOfBirth: people.dateOfBirth })
        .from(people)
        .where(and(eq(people.id, personId), eq(people.shopId, input.shopId)))
        .limit(1);
      if (!person) return { ok: false, reason: "person_not_found" };
      dateOfBirth = person.dateOfBirth;
    }
    // A minor's solo signature is not a standing release (ADR
    // 20260907-guardian-co-signature): the tap that would have said "already
    // signed" instead supersedes it and mints a link that asks for both.
    const signer: GuardianSigner = {
      dateOfBirth,
      // The seat's booker's "Under 18", or any seat of theirs still ahead: the
      // question the signing page and readiness ask (`seatMinorDeclared`).
      minorDeclared: await seatMinorDeclared(
        tx,
        { shopId: input.shopId, personId, bookingId: booking?.id ?? null },
        input.now ?? nowDate(),
      ),
      timezone: await shopTimezone(tx, input.shopId),
    };

    const current = await tx
      .select()
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, input.shopId),
          booking
            ? eq(waiverRecords.bookingId, booking.id)
            : and(eq(waiverRecords.personId, personId), isNull(waiverRecords.bookingId)),
          isNull(waiverRecords.supersededAt),
        ),
      )
      .for("update");
    // An unanswered referral remains evidence after its waiver row is
    // superseded. Include the person's booking referrals only while that seat
    // still belongs to them; a link may have moved with the seat to someone
    // else. The person lock serializes referral signing and physician updates.
    const personReferrals = booking
      ? []
      : await tx
          .select(WAIVER_STATE_COLUMNS)
          .from(waiverRecords)
          .leftJoin(
            bookings,
            and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, input.shopId)),
          )
          .where(
            and(
              eq(waiverRecords.shopId, input.shopId),
              eq(waiverRecords.personId, personId),
              eq(waiverRecords.status, "medical_review"),
              or(isNull(waiverRecords.bookingId), eq(bookings.personId, personId)),
            ),
          )
          .for("update", { of: waiverRecords })
          .then((rows) => rows.filter((clearedRecord) => clearedRecord.medicalClearedAt === null));
    const personReferralIds = new Set(personReferrals.map((referral) => referral.id));
    const standingRecords = booking
      ? current
      : [...current.filter((held) => !personReferralIds.has(held.id)), ...personReferrals];
    // A lock can wait past expiry or a signature: read clock and terms once all are locked.
    const now = input.now ?? nowDate();
    const template = await getCurrentWaiverTemplate(tx, input.shopId);
    if (!template) return { ok: false, reason: "template_not_found" };
    // A signature that has lapsed (its year, its physician's year, or terms the
    // shop has since changed) stands for nothing: the seat reads
    // `waiver_lapsed`, and the fix is this fresh link. A hold or a refusal on
    // a seat in the water still stands; neither is a clean completion. A
    // rider's seat reads a held record as a signature (H-20261009-rider-snorkeler-medical), so it lapses
    // with the signature's own clock. **Measured where the roster measures it**
    // (`waiverClockInstant`): a release that runs out before the
    // trip is blocked there, so this door must take a fresh signature for it,
    // not answer "already completed".
    const clockAt = booking
      ? waiverClockInstant({ now, startsAt: booking.tripStartsAt, endsAt: booking.tripEndsAt })
      : now;
    const signatureTime = (
      signing: Pick<(typeof current)[number], "signedAt" | "completedAt" | "createdAt">,
    ) => (signing.signedAt ?? signing.completedAt ?? signing.createdAt).getTime();
    const cleanPersonReleases = current.filter(
      (release) =>
        isCompletedWaiverCurrent(release, template.materialGeneration, clockAt) &&
        !guardianSignatureMissing(release, signer) &&
        // A release changed after signing stands for nothing:
        // the fix is the fresh signature this link asks for.
        release.integrityValid !== false,
    );
    // H-20261007-after-physician-says-no's amendment allows a newer person-scoped clean release to stand over
    // an open referral. An open referral may belong to this person or one of
    // their current bookings; either makes an older clean person release
    // insufficient, so staff must be able to issue the next person-scoped link.
    // The booking-scoped branch above still refuses a booking whose own release
    // is held; that seat waits for a physician.
    const cleanPersonReleaseStands = cleanPersonReleases.some((clean) =>
      standingRecords.every(
        (standing) =>
          !isUnclearedReferral(standing) || signatureTime(clean) > signatureTime(standing),
      ),
    );
    const refusedAt = (await standingRefusals(tx, input.shopId, [personId], clockAt)).get(personId);
    // H-20261007-after-physician-says-no: a standing refusal outranks every clean signature older than it.
    const outrankedByRefusal = (candidateRecord: (typeof current)[number]) =>
      refusedAt !== undefined &&
      isCleanCompletion(candidateRecord) &&
      // mutation-ok: no clean signature shares the refusal's instant; the no is recorded after it
      signatureTime(candidateRecord) < refusedAt.getTime();
    const alreadyStanding = booking
      ? current.some(
          (signedRecord) =>
            signedRecord.status !== "pending" &&
            !outrankedByRefusal(signedRecord) &&
            !bookingRecordLapsed(
              signedRecord,
              template.materialGeneration,
              clockAt,
              isHeldToMedical(booking.participantType),
            ) &&
            !guardianSignatureMissing(signedRecord, signer) &&
            signedRecord.integrityValid !== false,
        )
      : cleanPersonReleaseStands;
    if (alreadyStanding) {
      return { ok: false, reason: "already_completed" };
    }

    // The release this diver already has open, kept with its draft, while it
    // is still on the shop's current terms.
    const live = current.find(
      (pendingRecord) =>
        pendingRecord.status === "pending" &&
        pendingRecord.supersededAt === null &&
        pendingRecord.templateId === template.id &&
        pendingRecord.templateVersion === template.version &&
        pendingRecord.templateGeneration === template.materialGeneration,
    );
    if (
      refusedAt &&
      !(live && live.createdAt > refusedAt) &&
      !(await mayRetireRefusal(tx, input.shopId, input.actorPersonId))
    ) {
      return { ok: false, reason: "not_authorized" };
    }
    if (live) return { ok: true, recordId: live.id };

    if (current.length > 0) {
      await supersedeLiveWaivers(
        tx,
        booking
          ? { shopId: input.shopId, bookingIds: [booking.id] }
          : { shopId: input.shopId, unattachedOf: personId },
        now,
      );
    }

    const record = await issueWaiverRecord(tx, {
      id: recordId,
      shopId: input.shopId,
      bookingId: booking?.id ?? null,
      personId,
      templateId: template.id,
      templateTitle: template.title,
      templateVersion: template.version,
      templateGeneration: template.materialGeneration,
      templateBody: template.body,
    });
    if (!record) throw new Error("openRelease: insert returned no row");
    return { ok: true, recordId: record.id };
  };
  return isTransactionExecutor(db) ? issue(db) : db.transaction(issue);
}

/**
 * Does this person already hold a live release link to a release with no
 * seat: unspent, unrevoked and unexpired, on a release still waiting for its
 * signature? A counter link does not count: it is the desk's, not a link in
 * the diver's inbox. The rescue flow's guard: the bearer
 * of a dead URL learns only that a live link exists, never its token, address
 * or age, and drives no delivery on it.
 */
export async function hasLivePersonWaiverRequest(
  db: DbExecutor,
  shopId: string,
  personId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const [live] = await db
    .select({ id: capabilities.id })
    .from(capabilities)
    .innerJoin(
      waiverRecords,
      and(
        eq(waiverRecords.id, capabilities.waiverRecordId),
        eq(waiverRecords.shopId, capabilities.shopId),
      ),
    )
    .where(
      and(
        eq(capabilities.purpose, "release_link"),
        eq(capabilities.shopId, shopId),
        isNull(capabilities.usedAt),
        isNull(capabilities.revokedAt),
        gt(capabilities.expiresAt, now),
        eq(waiverRecords.personId, personId),
        isNull(waiverRecords.bookingId),
        eq(waiverRecords.status, "pending"),
        isNull(waiverRecords.supersededAt),
      ),
    )
    .limit(1);
  return Boolean(live);
}
