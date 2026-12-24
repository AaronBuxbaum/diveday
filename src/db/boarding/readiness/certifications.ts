import { and, eq } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import type { CertificationAgency, DiveSpecialty } from "@/db/schema";
import { cards, includingRemoved, peopleWithRemoved } from "@/db/schema";
import { isStaff } from "@/lib/accounts/authz";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { CARD_RULES, type CardKind, type CardOfKind } from "./card-rules";

/** What a card certifies: the column its kind carries, and no other (`cards_kind_shape`). */
export type CardSubject =
  | { kind: "level"; level: CertificationLevel }
  | { kind: "specialty"; specialty: DiveSpecialty }
  | { kind: "nitrox" };

/** Named one by one, so nothing else on a caller's object reaches the row. */
export function subjectColumns(input: CardSubject) {
  return {
    kind: input.kind,
    level: input.kind === "level" ? input.level : null,
    specialty: input.kind === "specialty" ? input.specialty : null,
  };
}

type NewCard = CardSubject & {
  shopId: string;
  personId: string;
  agency: CertificationAgency;
  identifier: string;
  /**
   * **The diver typed this about themselves.** Set only by the diver-facing
   * entry forms on `/ready/[token]`; a staff capture leaves it unset, because a
   * staffer is looking at the card.
   *
   * Without this stamp a number typed on a phone would inherit the one-tap
   * "Mark certified" a colleague's transcription gets, laundering an invented
   * card into `verified`, which readiness, the fill gate and every depth
   * ceiling read.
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
 * Evidence is captured pending; a separate, explicit review makes it usable by
 * a gate. Refuses (returns null) rather than throwing when a live card of the
 * same kind already holds the same shop/agency/identifier in any case — the
 * case-insensitive partial unique index would reject it anyway (CR-009).
 */
export async function createCard<K extends CardKind>(
  db: AppDb,
  input: NewCard & { kind: K },
): Promise<CardOfKind[K] | null> {
  const rule = CARD_RULES[input.kind];
  const capture = async (executor: DbExecutor) => {
    const person = executor
      .select({ id: peopleWithRemoved.id })
      .from(includingRemoved(peopleWithRemoved))
      .where(
        and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
      )
      .limit(1);
    const [found] = await (rule.createLocksPerson ? person.for("no key update") : person); // mutation-ok: the person lock shows only on Postgres (buddy-teams-junior.postgres.test.ts)
    if (!found) return null;
    const [row] = await executor
      .insert(cards)
      .values({
        ...subjectColumns(input),
        shopId: input.shopId,
        personId: input.personId,
        agency: input.agency,
        identifier: input.identifier.trim(),
        selfDeclaredAt: input.selfDeclaredAt,
      })
      .returning();
    return row ? rule.asCard(row) : null; // mutation-ok: an insert returns its row or throws
  };
  try {
    return await (rule.createLocksPerson ? db.transaction(capture) : capture(db)); // mutation-ok: the person lock shows only on Postgres (buddy-teams-junior.postgres.test.ts)
  } catch (error) {
    if (violatesUniqueIndex(error, rule.liveNumberIndex)) return null;
    throw error;
  }
}
