import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, waiverRecords } from "@/db/schema";

/**
 * Whether this diver has a medical hold **no physician has answered yet**, at
 * this shop.
 *
 * A cheap read the surface runs **before** it stores a physician's evaluation.
 * Without it, uploading first and refusing second left the most sensitive file
 * the product holds sitting in the bucket with no row pointing at it — reachable
 * by neither the media-deletion ledger nor `anonymizeDiver`, which walks rows.
 * The honest-mistake path was the bad one: a staffer opens
 * the wrong diver's record, uploads a real evaluation, and is told there is
 * nothing to clear.
 *
 * **Not the same question as `isUnresolvedMedicalHold`.** That one asks *may this diver board* — a refusal
 * leaves it `true`, because the block stands. This one asks *is there an answer
 * outstanding*, and a refusal makes it `false`: the answer arrived. Reading
 * either for the other's question inverts a safety property in one direction or
 * re-opens a settled refusal in the other, so they are deliberately two
 * functions with two names rather than one shared predicate.
 */
export async function hasUnansweredMedicalHold(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.status, "medical_review"),
        // Superseded or not: a referral keeps holding after its seat takes a
        // fresh link (`isUnclearedReferral`), so it stays answerable.
        isNull(waiverRecords.anonymizedAt),
        isNull(waiverRecords.medicalClearedAt),
        isNull(waiverRecords.medicalClearanceDeclinedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Records of this diver's whose seat has since passed to somebody else (a split
 * or a claim): the booking now belongs to another person, so the answers on it
 * were never this diver's. The same exclusion `listSignedWaiversByPerson` makes.
 */
export async function recordsOnPassedSeats(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ id: waiverRecords.id })
    .from(waiverRecords)
    .innerJoin(bookings, eq(bookings.id, waiverRecords.bookingId))
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.status, "medical_review"),
        ne(bookings.personId, waiverRecords.personId),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The diver's medical-review records at this shop, newest first: the pool a physician's answer is read against. */
export async function heldReferrals(db: DbExecutor, shopId: string, personId: string) {
  return db
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        eq(waiverRecords.personId, personId),
        eq(waiverRecords.status, "medical_review"),
        // A superseded referral is answerable too. Superseding moves a hold
        // off a seat and answers nothing (`isUnclearedReferral`): it still
        // holds every seat the diver has, so a physician must still be able
        // to end it, or the desk is told "nothing to clear" about a hold it
        // can see (glossary: Medical hold).
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .orderBy(
      desc(waiverRecords.completedAt),
      asc(waiverRecords.templateTitle),
      asc(waiverRecords.id),
    );
}
