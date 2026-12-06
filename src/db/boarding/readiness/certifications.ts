import { and, eq } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { softDeleteCard } from "@/db/certifications/card-delete";
import type { AppDb } from "@/db/client";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import type { CertificationAgency, DiveSpecialty } from "@/db/schema";
import { cards, people } from "@/db/schema";
import { isStaff } from "@/lib/accounts/authz";
import { asLevelCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";

export type NewCertification = {
  shopId: string;
  personId: string;
  agency: CertificationAgency;
  level: "open_water" | "advanced_open_water" | "rescue" | "divemaster" | "instructor";
  identifier: string;
  /**
   * **The diver typed this about themselves.** Set only by the diver-facing
   * entry form on `/ready/[token]`; a staff capture leaves it unset, because a
   * staffer is looking at the card.
   *
   * It is not decoration. `reviewCertification` asks for the agency and number
   * off the physical card before it will promote a row `isUnsightedSelfDeclaration`
   * is true of, and without this stamp a number typed on a phone would inherit
   * the one-tap "Mark certified" a colleague's transcription gets — laundering
   * an invented card into `verified`, which is the state readiness, the fill
   * gate and every depth ceiling read.
   */
  selfDeclaredAt?: Date;
};

/**
 * Resolve the person whose name a certification review may carry. A review is
 * evidence that opens a safety gate, so its accountable name must be a live
 * staff member of this same shop — never a stale session, deleted staff row,
 * or arbitrary UUID supplied to a low-level caller.
 */
export async function activeCertificationReviewerId(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<string | null> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return roles && isStaff(roles) ? personId : null;
}

/**
 * Evidence is captured pending; a separate, explicit review makes it usable for
 * readiness. Refuses (returns null) rather than throwing when a live card
 * already holds the same shop/agency/identifier in any case — the
 * case-insensitive partial unique index would reject it anyway (CR-009).
 */
export async function createCertification(db: AppDb, input: NewCertification) {
  try {
    return await db.transaction(async (tx) => {
      const [person] = await tx
        .select({ id: people.id })
        .from(people)
        // diveday:allow-deleted-people: removed records retain cards for restoration.
        .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
        .limit(1)
        .for("no key update");
      if (!person) return null;
      const [certification] = await tx
        .insert(cards)
        .values({ ...input, kind: "level", identifier: input.identifier.trim() })
        .returning()
        .then((rows) => rows.map(asLevelCard));
      return certification ?? null;
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) return null;
    throw error;
  }
}

/**
 * Delete a level card: it drops out of every readiness/roster read but the row
 * is kept for safety history (ADR 20260820-every-delete-is-soft, extending
 * 20260719-crud-archive-semantics). Shop-scoped so one shop can never touch
 * another's evidence; a no-op on a card already deleted.
 */
export async function deleteCertification(
  db: AppDb,
  input: { shopId: string; certificationId: string; deletedByPersonId: string },
) {
  return softDeleteCard(db, { ...input, kind: "level" });
}

export type NewSpecialtyCertification = {
  shopId: string;
  personId: string;
  agency: CertificationAgency;
  specialty: DiveSpecialty;
  identifier: string;
  /**
   * The diver typed this about themselves — see the column's own note in
   * `src/db/schema.ts`. Set only by the entry form on `/ready/[token]`; a staff
   * capture leaves it unset, because a staffer is looking at the card.
   */
  selfDeclaredAt?: Date;
};

/**
 * Same capture→verify contract as a level card: evidence starts pending.
 * Refuses (returns null) on a same-shop/agency/identifier collision in any
 * case, mirroring `createCertification` (CR-009).
 */
export async function createSpecialtyCertification(db: AppDb, input: NewSpecialtyCertification) {
  const [person] = await db
    .select({ id: people.id })
    .from(people)
    // diveday:allow-deleted-people: tenant proof for a card write; a removed record keeps its cards and may be restored.
    .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
    .limit(1);
  if (!person) return null;
  try {
    const [certification] = await db
      .insert(cards)
      .values({ ...input, kind: "specialty", identifier: input.identifier.trim() })
      .returning()
      .then((rows) => rows.map(asSpecialtyCard));
    return certification ?? null;
  } catch (error) {
    if (isUniqueConstraintViolation(error)) return null;
    throw error;
  }
}

/** Delete a specialty card. Shop-scoped, mirroring `deleteCertification`. */
export async function deleteSpecialtyCertification(
  db: AppDb,
  input: { shopId: string; certificationId: string; deletedByPersonId: string },
) {
  return softDeleteCard(db, { ...input, kind: "specialty" });
}
