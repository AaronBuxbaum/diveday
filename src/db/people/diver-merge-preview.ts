import { and, asc, count, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  rentalFitProfiles,
  waiverRecords,
} from "@/db/schema";
import { type DiverDuplicateReason, diverDuplicateReasons } from "@/lib/people/diver-duplicates";
import { entriesOf, keysOf, recordFrom } from "@/lib/platform/typed-record";
import {
  assessMerge,
  type DiverMergeMedicalFlags,
  type DiverMergeRefusal,
  type DiverMergeSharedDeparture,
  type DiverMergeWarning,
  diverMergeAcknowledgement,
  medicalFlags,
  type PersonRow,
} from "./diver-merge-assess";
import { type DIVER_HISTORY_TABLES, quotedTable } from "./diver-merge-repoint";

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
  if (differs(source.email, survivor.email)) {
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

/** Why a record was offered as a duplicate; differing birth dates are never offered on name alone (`diverDuplicateReasons`). */
export type DiverMergeCandidateReason = DiverDuplicateReason;

export type DiverMergeCandidate = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  reasons: DiverMergeCandidateReason[];
};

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
