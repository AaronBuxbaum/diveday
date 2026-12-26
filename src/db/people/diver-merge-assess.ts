import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import type { DbExecutor } from "@/db/client";
import { refusedPersonOnlyTables, refusedPersonTables } from "@/db/people/person-columns";
import {
  bookings,
  cards,
  includingDeleted,
  type peopleWithRemoved,
  personRoles,
  trips,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { matchRestsOnNameAlone } from "@/lib/people/diver-duplicates";
import { normalizePersonName, personNamesMatch } from "@/lib/people/person-name";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { isStandingRefusal, isUnresolvedMedicalHold } from "@/lib/waivers/waivers";
import { mergePurposes, personRowArm } from "./diver-merge-repoint";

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

export type PersonRow = typeof peopleWithRemoved.$inferSelect;

/** A departure both records hold a seat on, cancelled or not. */
export type DiverMergeSharedDeparture = {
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
export type DiverMergeMedicalFlags = {
  /** A medical answer still waiting on a physician (`isUnresolvedMedicalHold`). */
  openMedicalHold: boolean;
  /** A physician declined to clear it, and nothing newer has (`isStandingRefusal`). */
  declinedClearance: boolean;
};

export async function medicalFlags(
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
export function diverMergeAcknowledgement(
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
export async function assessMerge(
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
  const roleRows = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .where(inArray(personRoles.personId, ids));
  if (
    !roleRows.some((row) => row.personId === source.id && row.role === "diver") ||
    !roleRows.some((row) => row.personId === survivor.id && row.role === "diver") ||
    roleRows.some((row) => row.role !== "diver")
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
