// file-length-ok: over the limit when the rule was set
import { createHash } from "node:crypto";
import { and, asc, count, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import { retireRecapLinks } from "@/db/after-the-dive/recap-links";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import {
  lockBoardingCertificationEvidence,
  rewriteBoardingSnapshotReviewer,
} from "@/db/boarding/boarding-certification-snapshot";
import type { AppDb, DbExecutor } from "@/db/client";
import { refusedPersonOnlyTables, refusedPersonTables } from "@/db/people/person-columns";
import { recordActivityRow } from "@/db/platform/operations";
import { type UniqueIndexName, violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  bookings,
  cards,
  includingDeleted,
  includingRemoved,
  notificationSendQueue,
  peopleWithRemoved,
  personRoles,
  rentalFitProfiles,
  trips,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { refileCourseFormRecords } from "@/db/training/course-forms";
import { forgetTrainingPlanPeople } from "@/db/training/training-plan-privacy";
import { reconcileRecoveryActivityIdentity } from "@/db/trips/recovery-activities-merge";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { refileWaiverRecords, setAsideImportedOverHold } from "@/db/waivers/waiver-refile";
import {
  type DiverDuplicateReason,
  diverDuplicateReasons,
  matchRestsOnNameAlone,
} from "@/lib/people/diver-duplicates";
import { normalizePersonName, personNamesMatch } from "@/lib/people/person-name";
import { entriesOf, keysOf, recordFrom } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { isStandingRefusal, isUnresolvedMedicalHold } from "@/lib/waivers/waivers";
import { contactReplaced, revokeLinksSentToOldContact } from "./contact-change";
import {
  type DIVER_HISTORY_TABLES,
  makeRoomForSingletons,
  mergeInterests,
  mergePurposes,
  personRowArm,
  quotedTable,
  repointDiverHistory,
  retireMergedPhoto,
  revokeTransferredSeatLinks,
} from "./diver-merge-repoint";

/** Why a record was offered as a duplicate; differing birth dates are never offered on name alone (`diverDuplicateReasons`). */
export type DiverMergeCandidateReason = DiverDuplicateReason;

export type DiverMergeCandidate = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  reasons: DiverMergeCandidateReason[];
};

export type DiverMergeRefusal =
  | "not_found"
  | "not_authorized"
  | "anonymized"
  | "already_merged"
  | "already_removed"
  | "staff_record"
  | "booking_conflict"
  | "departure_underway"
  | "record_conflict"
  | "different_people_unacknowledged"
  | "assessment_changed";

/** Fields a staffer picks a winner for; emergency contact and rental fit move as wholes. */
export const DIVER_MERGE_FIELDS = [
  "fullName",
  "dateOfBirth",
  "email",
  "phone",
  "emergencyContact",
  "rentalFit",
] as const;
export type DiverMergeField = (typeof DIVER_MERGE_FIELDS)[number];
type DiverMergeSideChoice = "survivor" | "source";
export type DiverMergeChoices = Partial<Record<DiverMergeField, DiverMergeSideChoice>>;

/**
 * Why a merge might join two people's legal records; any one requires an acknowledgement naming exactly the set read
 * ({@link diverMergeAcknowledgement}), else `assessment_changed`. Differing or one-sided birth dates, cards or
 * releases on both, releases under other names, or an open medical hold or declined clearance a clean release
 * would cover (`effectiveWaiverForBooking`).
 */
export type DiverMergeWarning =
  | "different_birth_dates"
  | "birth_date_unknown_on_one_record"
  | "both_hold_cards_or_releases"
  | "releases_under_different_names"
  | "open_medical_hold"
  | "declined_clearance";

export type DiverMergeResult =
  | { ok: true; survivorId: string }
  | {
      ok: false;
      reason: DiverMergeRefusal;
      /** The first departure a `booking_conflict` collided on, so the notice can name it. */
      conflictTripId?: string;
    };

/** These rows identify a staff account or crew assignment, not a diver history. */
const STAFF_HISTORY_TABLES = refusedPersonTables();
const STAFF_PERSON_ONLY_TABLES = refusedPersonOnlyTables();

/** Whether any record is a staff record, in one round trip; staff credentials refuse a merge (`CAPABILITY_POLICY`). */
async function holdsStaffRecord(db: DbExecutor, shopId: string, personIds: readonly string[]) {
  const arms = [
    ...STAFF_HISTORY_TABLES.map((refused) =>
      personRowArm(refused.table, refused.column, personIds, shopId),
    ),
    personRowArm("recovery_activities", "coordinator_person_id", personIds, shopId),
    ...STAFF_PERSON_ONLY_TABLES.map((tableName) =>
      personRowArm(tableName, "person_id", personIds, null),
    ),
    sql`(select 1 from "capabilities" where "shop_id" = ${shopId} and "person_id" in (${sql.join(
      personIds.map((id) => sql`${id}`),
      sql`, `,
    )}) and "purpose" in (${mergePurposes("refuse")}))`,
  ];
  const result = await db.execute<Record<string, unknown>>(
    sql`select 1 from (${sql.join(arms, sql` union all `)}) as staff_record limit 1`,
  );
  return result.rows.length > 0;
}

const duplicateSignals = {
  id: peopleWithRemoved.id,
  fullName: peopleWithRemoved.fullName,
  email: peopleWithRemoved.email,
  phone: peopleWithRemoved.phone,
  dateOfBirth: peopleWithRemoved.dateOfBirth,
};

/** Active, unmerged, unerased diver records in one shop: the only ones a merge may touch. */
export function activeDiverWhere(shopId: string) {
  return and(
    eq(peopleWithRemoved.shopId, shopId),
    eq(personRoles.role, "diver"),
    isNull(peopleWithRemoved.deletedAt),
    isNull(peopleWithRemoved.anonymizedAt),
    isNull(peopleWithRemoved.mergedIntoPersonId),
  );
}

/** Active diver records that look alike (`diverDuplicateReasons`), within one shop, live and unmerged only. */
export async function listDiverMergeCandidates(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<DiverMergeCandidate[]> {
  const [source] = await db
    .select(duplicateSignals)
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.id, personId), activeDiverWhere(shopId)))
    .limit(1);
  if (!source) return [];

  const candidates = await db
    .select(duplicateSignals)
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(ne(peopleWithRemoved.id, personId), activeDiverWhere(shopId)))
    .orderBy(asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id));

  const found = candidates.flatMap((person) => {
    const reasons = diverDuplicateReasons(source, person);
    return reasons.length === 0
      ? []
      : [
          {
            id: person.id,
            fullName: person.fullName,
            email: person.email,
            phone: person.phone,
            reasons,
          },
        ];
  });
  // Strongest first, so a capped panel shows the likeliest pairs: a stable
  // sort keeps name order among equals.
  return found.sort((a, b) => candidateStrength(b.reasons) - candidateStrength(a.reasons));
}

/** How much a set of reasons says, for ordering candidates: contact beats name. */
const REASON_WEIGHT: Record<DiverDuplicateReason, number> = {
  same_email: 4,
  same_phone: 4,
  same_name_and_birth_date: 2,
  same_name: 1,
};

function candidateStrength(reasons: readonly DiverDuplicateReason[]): number {
  return reasons.reduce((total, reason) => total + REASON_WEIGHT[reason], 0);
}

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

type PersonRow = typeof peopleWithRemoved.$inferSelect;

/** A departure both records hold a seat on, cancelled or not. */
type DiverMergeSharedDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  /** The kept seat is cancelled and the other live: nothing to resolve. */
  keptSeatOver: boolean;
};

type MergeAssessment =
  | { ok: false; reason: DiverMergeRefusal; sharedDepartures: DiverMergeSharedDeparture[] }
  | {
      ok: true;
      /** Cancelled seats that stay on the merged-away record: the `(trip_id, person_id)` key has no room. */
      seatsLeftBehind: string[];
      warnings: DiverMergeWarning[];
      /** The distinct names in play when a release is on file: signed names and both records' names. */
      releaseNames: string[];
    };

/** What a record's releases say about its medical answers, per side of the preview. */
type DiverMergeMedicalFlags = {
  /** A medical answer still waiting on a physician (`isUnresolvedMedicalHold`). */
  openMedicalHold: boolean;
  /** A physician declined to clear it, and nothing newer has (`isStandingRefusal`). */
  declinedClearance: boolean;
};

async function medicalFlags(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<DiverMergeMedicalFlags> {
  const parked = await db
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.status, "medical_review"),
        isNull(waiverRecords.anonymizedAt),
      ),
    );
  return {
    openMedicalHold: parked.some(isUnresolvedMedicalHold),
    declinedClearance: parked.some(isStandingRefusal),
  };
}

/** A live card of any kind, or a signed unerased release, on this record. */
async function holdsCardOrRelease(db: DbExecutor, shopId: string, personId: string) {
  const [card] = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.personId, personId), isNull(cards.deletedAt)))
    .limit(1);
  if (card) return true;
  const [release] = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        isNotNull(waiverRecords.signedAt),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .limit(1);
  return Boolean(release);
}

/** The acknowledgement for the warnings read; the transaction recomputes and refuses on any difference. */
function diverMergeAcknowledgement(
  warnings: readonly DiverMergeWarning[],
  releaseNames: readonly string[],
): string {
  const canonical = JSON.stringify([
    [...warnings].sort(),
    releaseNames.map((name) => normalizePersonName(name)).sort(),
  ]);
  return createHash("sha256").update(canonical).digest("base64url").slice(0, 32);
}

/** Whether two records may become one, asked for the preview and again with both rows locked. */
async function assessMerge(
  db: DbExecutor,
  shopId: string,
  source: PersonRow,
  survivor: PersonRow,
): Promise<MergeAssessment> {
  const refuse = (reason: DiverMergeRefusal, sharedDepartures: DiverMergeSharedDeparture[] = []) =>
    ({ ok: false, reason, sharedDepartures }) as const;
  if (source.anonymizedAt || survivor.anonymizedAt) return refuse("anonymized");
  if (source.mergedIntoPersonId || survivor.mergedIntoPersonId) return refuse("already_merged");
  if (source.deletedAt || survivor.deletedAt) return refuse("already_removed");

  const ids = [source.id, survivor.id];
  const roles = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .where(inArray(personRoles.personId, ids));
  if (
    !roles.some((row) => row.personId === source.id && row.role === "diver") ||
    !roles.some((row) => row.personId === survivor.id && row.role === "diver") ||
    roles.some((row) => row.role !== "diver")
  ) {
    return refuse("staff_record");
  }

  // Two live seats on one departure usually mean two people: staff resolve it first. A cancelled seat stays
  // on the merged-away record; a live merged-away seat beside a cancelled kept one refuses. Only `cancelled` counts.
  const bookingRows = await db
    .select({
      id: bookings.id,
      personId: bookings.personId,
      tripId: bookings.tripId,
      status: bookings.status,
    })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.personId, ids)));
  const seatIsOver = (row: (typeof bookingRows)[number]) => row.status === "cancelled";
  const seatsByTrip = new Map<
    string,
    { source?: (typeof bookingRows)[number]; survivor?: (typeof bookingRows)[number] }
  >();
  for (const row of bookingRows) {
    const pair = seatsByTrip.get(row.tripId) ?? {};
    if (row.personId === source.id) pair.source = row;
    else pair.survivor = row;
    seatsByTrip.set(row.tripId, pair);
  }
  const seatsLeftBehind: string[] = [];
  const conflicts = new Map<string, boolean>();
  for (const [tripId, pair] of seatsByTrip) {
    if (!pair.source || !pair.survivor) continue;
    if (seatIsOver(pair.source)) seatsLeftBehind.push(pair.source.id);
    else conflicts.set(tripId, seatIsOver(pair.survivor));
  }
  if (conflicts.size > 0) {
    const departures = await db
      .select({
        tripId: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        startsAt: tripsWithDeleted.startsAt,
      })
      .from(includingDeleted(tripsWithDeleted))
      .where(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          inArray(tripsWithDeleted.id, [...conflicts.keys()]),
        ),
      )
      .orderBy(
        asc(tripsWithDeleted.startsAt),
        asc(tripsWithDeleted.title),
        asc(tripsWithDeleted.id),
      );
    const sharedDepartures = departures.map((departure) => ({
      ...departure,
      keptSeatOver: conflicts.get(departure.tripId) === true,
    }));
    return refuse("booking_conflict", sharedDepartures);
  }

  // A departure at sea (boarded, not `hasReturned`) refuses: roll call reads its seats by record.
  const now = nowDate();
  const live = await db
    .select({ startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.personId, ids),
        seatNotCancelled,
        eq(trips.status, "scheduled"),
        or(lte(trips.startsAt, now), seatCheckedIn),
      ),
    );
  if (live.some((trip) => !hasReturned(trip.endsAt, now))) return refuse("departure_underway");

  if (await holdsStaffRecord(db, shopId, ids)) return refuse("staff_record");

  const warnings: DiverMergeWarning[] = [];
  if (source.dateOfBirth && survivor.dateOfBirth && source.dateOfBirth !== survivor.dateOfBirth) {
    warnings.push("different_birth_dates");
  }
  if (Boolean(source.dateOfBirth) !== Boolean(survivor.dateOfBirth)) {
    if (matchRestsOnNameAlone(source, survivor)) warnings.push("birth_date_unknown_on_one_record");
  }
  if (
    (await holdsCardOrRelease(db, shopId, source.id)) &&
    (await holdsCardOrRelease(db, shopId, survivor.id))
  ) {
    warnings.push("both_hold_cards_or_releases");
  }
  const sourceMedical = await medicalFlags(db, shopId, source.id);
  const survivorMedical = await medicalFlags(db, shopId, survivor.id);
  if (sourceMedical.openMedicalHold || survivorMedical.openMedicalHold) {
    warnings.push("open_medical_hold");
  }
  if (sourceMedical.declinedClearance || survivorMedical.declinedClearance) {
    warnings.push("declined_clearance");
  }
  const signed = await db
    .select({ signedName: waiverRecords.signedName })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        inArray(waiverRecords.personId, ids),
        isNotNull(waiverRecords.signedAt),
        isNull(waiverRecords.anonymizedAt),
      ),
    );
  // Release names to check, only when a signed release exists.
  const releaseNames: string[] = [];
  const note = (raw: string | null | undefined) => {
    const name = raw?.trim();
    if (name && !releaseNames.some((known) => personNamesMatch(known, name))) {
      releaseNames.push(name);
    }
  };
  if (signed.length > 0) {
    for (const { signedName } of signed) note(signedName);
    note(survivor.fullName);
    note(source.fullName);
  }
  if (releaseNames.length > 1) warnings.push("releases_under_different_names");
  return { ok: true, seatsLeftBehind, warnings, releaseNames };
}

/** The sizes half of a rental fit profile: what the preview compares and shows. */
type DiverMergeRentalFit = {
  bcdSize: string | null;
  wetsuitSize: string | null;
  drysuitSize: string | null;
  bootSize: string | null;
  finSize: string | null;
  weightPreference: string | null;
};

const rentalFitColumns = {
  personId: rentalFitProfiles.personId,
  bcdSize: rentalFitProfiles.bcdSize,
  wetsuitSize: rentalFitProfiles.wetsuitSize,
  drysuitSize: rentalFitProfiles.drysuitSize,
  bootSize: rentalFitProfiles.bootSize,
  finSize: rentalFitProfiles.finSize,
  weightPreference: rentalFitProfiles.weightPreference,
};

function sameRentalFit(a: DiverMergeRentalFit, b: DiverMergeRentalFit): boolean {
  return (
    a.bcdSize === b.bcdSize &&
    a.wetsuitSize === b.wetsuitSize &&
    a.drysuitSize === b.drysuitSize &&
    a.bootSize === b.bootSize &&
    a.finSize === b.finSize &&
    a.weightPreference === b.weightPreference
  );
}

/** What each side holds, by group; every moved table is in exactly one group (`diver-merge.test.ts`). */
export const DIVER_MERGE_COUNT_GROUPS = {
  bookings: ["bookings"],
  // A signed course form is the same kind of paper as the release (ADR
  // 20261008-course-forms), so the preview counts it with them.
  releases: ["waiver_records", "course_form_records"],
  cards: ["cards"],
  orders: [
    "orders",
    "dive_package_entitlements",
    "package_gifts",
    "imported_payment_history",
    "trip_credit_entries",
  ],
  notes: ["internal_notes"],
  messages: ["inbound_messages", "staff_replies", "customer_gear_notices"],
  reviews: ["trip_reviews", "recap_pulses"],
  gear: [
    "gear_reservations",
    "prior_gear_assignments",
    "rental_fit_profiles",
    "customer_gear_items",
    "work_orders",
    "lost_items",
  ],
  history: [
    "prior_visits",
    "certification_junior_reviews",
    "computer_dive_profiles",
    "computer_dives",
    "computer_import_batches",
    "course_session_progress",
  ],
  media: ["media_deletion_attempts", "private_person_photo_uploads"],
  lists: ["interests", "capabilities", "trip_blowout_divers", "recovery_activity_participants"],
} as const satisfies Record<string, readonly (typeof DIVER_HISTORY_TABLES)[number][]>;
export type DiverMergeCountGroup = keyof typeof DIVER_MERGE_COUNT_GROUPS;

export type DiverMergeSide = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  dateOfBirth: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  rentalFit: DiverMergeRentalFit | null;
  counts: Record<DiverMergeCountGroup, number>;
  /** Signed releases carrying medical answers: never dropped, always moved. */
  medicalAnswers: number;
  medical: DiverMergeMedicalFlags;
  /** When the record was made: what tells two records under one name apart. */
  createdAt: Date;
};

export type DiverMergePreview = {
  /** The record merged away (the route's diver). */
  source: DiverMergeSide;
  /** The record kept. */
  survivor: DiverMergeSide;
  /** Fields where both records hold a value and the values differ. */
  conflicts: DiverMergeField[];
  /** Why the merge cannot run, or null. A refusal the transaction would reach too. */
  refusal: DiverMergeRefusal | null;
  /** Departures both records hold a seat on; non-empty only with `booking_conflict`. */
  sharedDepartures: DiverMergeSharedDeparture[];
  warnings: DiverMergeWarning[];
  releaseNames: string[];
  /** What the acknowledgement checkbox posts: {@link diverMergeAcknowledgement} of the above. */
  acknowledgement: string;
};

async function countRows(
  db: DbExecutor,
  tableName: string,
  shopId: string,
  personId: string,
): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.raw(quotedTable(tableName))} where "shop_id" = ${shopId} and "person_id" = ${personId}`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function mergeSide(
  db: DbExecutor,
  shopId: string,
  person: PersonRow,
): Promise<DiverMergeSide> {
  const counts = recordFrom(keysOf(DIVER_MERGE_COUNT_GROUPS), () => 0);
  // Sequential: one checked-out client never fans out (`scripts/check-db-concurrency.mjs`).
  for (const [group, tables] of entriesOf(DIVER_MERGE_COUNT_GROUPS)) {
    let total = 0;
    for (const tableName of tables) total += await countRows(db, tableName, shopId, person.id);
    counts[group] = total;
  }
  const [fit] = await db
    .select(rentalFitColumns)
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, person.id)))
    .limit(1);
  const [medical] = await db
    .select({ n: count() })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, person.id),
        isNotNull(waiverRecords.medicalAnswers),
        isNotNull(waiverRecords.signedAt),
      ),
    );
  return {
    id: person.id,
    fullName: person.fullName,
    email: person.email,
    phone: person.phone,
    dateOfBirth: person.dateOfBirth,
    emergencyContactName: person.emergencyContactName,
    emergencyContactPhone: person.emergencyContactPhone,
    rentalFit: fit
      ? {
          bcdSize: fit.bcdSize,
          wetsuitSize: fit.wetsuitSize,
          drysuitSize: fit.drysuitSize,
          bootSize: fit.bootSize,
          finSize: fit.finSize,
          weightPreference: fit.weightPreference,
        }
      : null,
    counts,
    medicalAnswers: medical?.n ?? 0,
    medical: await medicalFlags(db, shopId, person.id),
    createdAt: person.createdAt,
  };
}

function differs<T>(a: T | null, b: T | null, same: (a: T, b: T) => boolean = Object.is): boolean {
  return a !== null && b !== null && !same(a, b);
}

/** The fields a staffer has to choose between: both sides hold a value and they differ. */
function conflictingFields(source: DiverMergeSide, survivor: DiverMergeSide): DiverMergeField[] {
  const contact = (side: DiverMergeSide) =>
    side.emergencyContactName || side.emergencyContactPhone
      ? `${side.emergencyContactName ?? ""}\u0000${side.emergencyContactPhone ?? ""}`
      : null;
  const conflicts: DiverMergeField[] = [];
  if (source.fullName.trim() !== survivor.fullName.trim()) conflicts.push("fullName");
  if (differs(source.dateOfBirth, survivor.dateOfBirth)) conflicts.push("dateOfBirth");
  if (
    differs(
      source.email?.trim().toLowerCase() ?? null,
      survivor.email?.trim().toLowerCase() ?? null,
    )
  ) {
    conflicts.push("email");
  }
  if (differs(source.phone?.trim() ?? null, survivor.phone?.trim() ?? null))
    conflicts.push("phone");
  if (differs(contact(source), contact(survivor))) conflicts.push("emergencyContact");
  if (differs(source.rentalFit, survivor.rentalFit, sameRentalFit)) conflicts.push("rentalFit");
  return conflicts;
}

/** The preview for merging `personId` into `survivorId`; null (a 404) for a foreign pair or a staff record. */
export async function getDiverMergePreview(
  db: AppDb,
  { shopId, personId, survivorId }: { shopId: string; personId: string; survivorId: string },
): Promise<DiverMergePreview | null> {
  if (personId === survivorId) return null;
  const rows = await db
    .select()
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(peopleWithRemoved.id, [personId, survivorId]),
      ),
    );
  const source = rows.find((row) => row.id === personId);
  const survivor = rows.find((row) => row.id === survivorId);
  if (!source || !survivor) return null;

  const assessment = await assessMerge(db, shopId, source, survivor);
  if (!assessment.ok && assessment.reason === "staff_record") return null;
  const sourceSide = await mergeSide(db, shopId, source);
  const survivorSide = await mergeSide(db, shopId, survivor);
  // "What moves" counts what moves: a seat left behind stays where it is.
  if (assessment.ok) sourceSide.counts.bookings -= assessment.seatsLeftBehind.length;
  return {
    source: sourceSide,
    survivor: survivorSide,
    conflicts: conflictingFields(sourceSide, survivorSide),
    refusal: assessment.ok ? null : assessment.reason,
    sharedDepartures: assessment.ok ? [] : assessment.sharedDepartures,
    warnings: assessment.ok ? assessment.warnings : [],
    releaseNames: assessment.ok ? assessment.releaseNames : [],
    acknowledgement: assessment.ok
      ? diverMergeAcknowledgement(assessment.warnings, assessment.releaseNames)
      : "",
  };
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

/**
 * The unique indexes a move from one person to another can collide on: each one over a moved
 * table's `person_id`, and the kept record taking an address. `diver-merge.collisions.test.ts`
 * reads them back from the schema.
 */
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

/**
 * Move a diver's history and leave a pointer; locks both in id order, refuses via `assessMerge`, and turns unique
 * collisions into one refusal. Activity events stay with the original person. `choices` settle disagreements;
 * `acknowledged` is {@link diverMergeAcknowledgement}.
 */
// length-ok: over the limit when the rule was set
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
      if (assessment.warnings.length > 0) {
        if (!input.acknowledged) return { ok: false, reason: "different_people_unacknowledged" };
        if (
          input.acknowledged !==
          diverMergeAcknowledgement(assessment.warnings, assessment.releaseNames)
        ) {
          return { ok: false, reason: "assessment_changed" };
        }
      }

      await rewriteBoardingSnapshotReviewer(tx, input.shopId, [source.id], survivor.id);
      // A new identity must not inherit an unconfirmed instructor plan.
      await forgetTrainingPlanPeople(tx, input.shopId, [source.id]);
      const mergedAt = nowDate();
      // A photo on the removed record cannot silently become the survivor's.
      await retireMergedPhoto(tx, input.shopId, source.id, source.diverPhotoPath);
      const mergedSpokenLanguages = [
        ...new Set([...survivor.spokenLanguages, ...source.spokenLanguages]),
      ];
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

      const fullName =
        choices.fullName === "source" && source.fullName.trim()
          ? source.fullName
          : survivor.fullName;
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
      await tx
        .update(peopleWithRemoved)
        .set({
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
          courtesyEmailOptOutAt: oldestDate(
            survivor.courtesyEmailOptOutAt,
            source.courtesyEmailOptOutAt,
          ),
        })
        .where(eq(peopleWithRemoved.id, survivor.id));

      // Make room for moved singletons; the kept record's wins unless the staffer chose the other's sizes. Sequential.
      await makeRoomForSingletons(tx, {
        shopId: input.shopId,
        fromPersonId: source.id,
        toPersonId: survivor.id,
        sourceSizesChosen: choices.rentalFit === "source",
      });

      // A ticked course step is one row per person, course and step: where both
      // records ticked the same step, the kept record's tick stands.
      await tx.execute(
        sql`delete from "course_session_progress" where "shop_id" = ${input.shopId} and "person_id" = ${source.id} and ("course_id", "step_title") in (select "course_id", "step_title" from "course_session_progress" where "shop_id" = ${input.shopId} and "person_id" = ${survivor.id})`,
      );

      // Interests unique per person and departure: the kept record's row stands.
      await mergeInterests(tx, {
        shopId: input.shopId,
        fromPersonId: source.id,
        toPersonId: survivor.id,
      });

      // Releases via the sealed refile (`person_id` is sealed); erased releases stay put. Ids come from the locked refile.
      const movedWaiverIds = new Set(
        await refileWaiverRecords(tx, {
          shopId: input.shopId,
          fromPersonId: source.id,
          toPersonId: survivor.id,
          actorPersonId: input.actorPersonId,
        }),
      );
      // Course forms the same way, for the same reason.
      await refileCourseFormRecords(tx, {
        shopId: input.shopId,
        fromPersonId: source.id,
        toPersonId: survivor.id,
      });
      await revokeTransferredSeatLinks(tx, input.shopId, source.id);
      await tx
        .delete(notificationSendQueue)
        .where(
          and(
            eq(notificationSendQueue.shopId, input.shopId),
            eq(notificationSendQueue.recipientPersonId, source.id),
          ),
        );
      await reconcileRecoveryActivityIdentity(tx, {
        shopId: input.shopId,
        sourcePersonId: source.id,
        survivorPersonId: survivor.id,
        actorPersonId: input.actorPersonId,
      });
      await repointDiverHistory(tx, {
        shopId: input.shopId,
        fromPersonId: source.id,
        toPersonId: survivor.id,
        seatsLeftBehind: assessment.seatsLeftBehind,
      });

      // After the seats have moved, so the evidence reads each referral as the
      // roster will: a hold is only as old as the seat it was given on.
      const setAside = await setAsideImportedOverHold(tx, {
        shopId: input.shopId,
        personId: survivor.id,
        movedRecordIds: movedWaiverIds,
        now: mergedAt,
      });

      const [actor] = await tx
        .select({ name: peopleWithRemoved.fullName })
        .from(includingRemoved(peopleWithRemoved))
        .where(
          and(
            eq(peopleWithRemoved.id, input.actorPersonId),
            eq(peopleWithRemoved.shopId, input.shopId),
          ),
        )
        .limit(1);
      if (setAside.length > 0) {
        // The hold governs again, and the diver's trail says why an imported
        // release no longer stands.
        await recordActivityRow(tx, {
          shopId: input.shopId,
          tripId: null,
          bookingId: null,
          actorPersonId: input.actorPersonId,
          subjectPersonId: survivor.id,
          code: "diver_merge_import_set_aside",
          params: { actor: actor?.name ?? "", diver: fullName, merged: source.fullName },
          occurredAt: mergedAt,
        });
      }
      await recordActivityRow(tx, {
        shopId: input.shopId,
        tripId: null,
        bookingId: null,
        actorPersonId: input.actorPersonId,
        subjectPersonId: survivor.id,
        code: "diver_merged",
        params: { actor: actor?.name ?? "", diver: fullName, merged: source.fullName },
        occurredAt: mergedAt,
      });

      // Links sent to an address the merged record no longer holds, the
      // survivor's or the source's (now the survivor's), go with it.
      if (contactReplaced(survivor, mergedContact) || contactReplaced(source, mergedContact)) {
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
