import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import type { CertificationAgency } from "@/db/schema";
import { cards } from "@/db/schema";
import type { CardUnreviewRefusal, CertificationLevel } from "@/lib/boarding/readiness";
import { cardUndoRefusal, unreviewedCardState } from "@/lib/boarding/readiness";
import { nowDate } from "@/lib/time/clock";
import { publishManifestEventsForPerson } from "../manifest-events";
import { CARD_RULES, type CardKind, type CardOfKind, type SightingOf } from "./card-rules";
import { activeCertificationReviewerId } from "./certifications";

export type CertificationReviewRefusal =
  | "not_found"
  /** The row needs the card in a staffer's hand, and none was described. */
  | "card_sighting_required"
  /** The number read off the card is already on another live card at this shop. */
  | "duplicate_card"
  | "staff_not_found";

/**
 * **Certify one card**: the tap that opens a level gate, a depth past 18 m or a gas fill.
 *
 * An imported card confirms on the same bare tap as a captured one
 * (ADR 20260814-one-tap-imported-card-confirm).
 */
export async function reviewCard<K extends CardKind>(
  db: AppDb,
  input: {
    kind: K;
    shopId: string;
    certificationId: string;
    status: "verified";
    reviewNote?: string;
    /** The active staffer who made this certification decision. */
    reviewedByPersonId: string;
    /** Required for, and only meaningful on, a card its kind's `needsSighting` is true of. */
    sighting?: SightingOf<K>;
    /**
     * The review is the agency's own lookup page naming this diver and card
     * (H-20261008-cert-check-extension). Stamps `agencyCheckedAt`; a card that needs a sighting also
     * needs `matchedClaim`, and only where `agencyPageSettlesClaim`.
     */
    agencyChecked?: boolean;
    matchedClaim?: "level" extends K
      ? { agency: CertificationAgency; level: CertificationLevel; number: string | null }
      : never;
  },
): Promise<
  { ok: true; certification: CardOfKind[K] } | { ok: false; reason: CertificationReviewRefusal }
> {
  const rule = CARD_RULES[input.kind];
  const reviewedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.reviewedByPersonId,
  );
  if (!reviewedByPersonId) return { ok: false, reason: "staff_not_found" };
  const target = and(
    eq(cards.kind, input.kind),
    eq(cards.id, input.certificationId),
    eq(cards.shopId, input.shopId),
    // A deleted card never comes back through a review: a replayed form would
    // otherwise restore it to the roster as `verified`.
    isNull(cards.deletedAt),
  );
  // Read first: whether this row needs a sighting is a property of the row, and
  // an update that silently matched nothing is a different failure to report.
  const [existing] = await db
    .select({
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
      issuedByShopAt: cards.issuedByShopAt,
      reviewNote: cards.reviewNote,
      identifier: cards.identifier,
      listedFromCertificationId: cards.listedFromCertificationId,
    })
    .from(cards)
    .where(target)
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };

  const unsighted = rule.needsSighting(existing);
  const matched =
    unsighted && input.agencyChecked && rule.agencyPageSettlesClaim
      ? input.matchedClaim
      : undefined;
  const sighting = unsighted && !input.agencyChecked ? input.sighting : undefined;
  // `cards_identifier_present_unless_unsighted` would reject the write too; this
  // refusal lets the surface say what to do.
  if (unsighted && !matched && !sighting?.identifier.trim()) {
    return { ok: false, reason: "card_sighting_required" };
  }

  try {
    const [row] = await db
      .update(cards)
      .set({
        status: input.status,
        reviewNote:
          reviewNoteFor(input.reviewNote) ?? (rule.confirmKeepsNote ? existing.reviewNote : null), // mutation-ok: the left side is never an empty string
        reviewedAt: nowDate(),
        agencyCheckedAt: input.agencyChecked ? nowDate() : null,
        reviewedByPersonId,
        // Only on the sighting path: a normal review must not be able to rewrite
        // what a captured card already says.
        ...(sighting ? rule.sighted(sighting) : undefined),
        ...(matched?.number?.trim() ? { identifier: matched.number.trim() } : undefined),
      })
      .where(
        and(
          target,
          ...(matched
            ? [
                eq(cards.status, "pending"),
                eq(cards.agency, matched.agency),
                eq(cards.level, matched.level),
              ]
            : []),
        ),
      )
      .returning();
    if (!row) return { ok: false, reason: "not_found" };
    const certification = rule.asCard(row);
    // Open and primed manifests re-read.
    await publishManifestEventsForPerson(db, input.shopId, certification.personId);
    return { ok: true, certification };
  } catch (error) {
    if (rule.refusesTakenNumber && violatesUniqueIndex(error, rule.liveNumberIndex)) {
      return { ok: false, reason: "duplicate_card" };
    }
    throw error;
  }
}

/**
 * **Take back a "Mark certified" tap.** The inverse of {@link reviewCard} for the one-tap path,
 * driving the land-then-undo toast.
 *
 * `unreviewedCardState` (src/lib/boarding/readiness/) owns the decision, including the refusal on
 * a card that needed a sighting, whose review rewrote the row from the card in the staffer's hand
 * and cannot be put back.
 */
export async function unreviewCard(
  db: AppDb,
  input: { kind: CardKind; shopId: string; certificationId: string; reviewedAt: Date },
): Promise<{ ok: true } | { ok: false; reason: CardUnreviewRefusal }> {
  const undone = await reverseCardReview(db, input);
  if (!undone.ok) return undone;
  // Open and primed manifests re-read, so a clearance taken back is not shown
  // on the dock.
  await publishManifestEventsForPerson(db, input.shopId, undone.personId);
  return { ok: true };
}

/**
 * The write behind {@link unreviewCard}, with no manifest event, for a caller inside a transaction
 * (`undoAgencyCheck`): the event goes out after the commit, never before it, or a device could
 * re-read the old evidence.
 */
export async function reverseCardReview(
  db: DbExecutor,
  input: {
    kind: CardKind;
    shopId: string;
    certificationId: string;
    /** The `reviewedAt` the Undo was offered for: a later review is `stale`. */
    reviewedAt: Date;
    /** Only the agency check's own Undo (`undoAgencyCheck`) reverses an agency-checked review. */
    reversingAgencyCheck?: boolean;
  },
): Promise<{ ok: true; personId: string } | { ok: false; reason: CardUnreviewRefusal }> {
  const rule = CARD_RULES[input.kind];
  const target = and(
    eq(cards.kind, input.kind),
    eq(cards.id, input.certificationId),
    eq(cards.shopId, input.shopId),
    isNull(cards.deletedAt),
  );
  const [existing] = await db
    .select({
      personId: cards.personId,
      status: cards.status,
      reviewedAt: cards.reviewedAt,
      agencyCheckedAt: cards.agencyCheckedAt,
      selfDeclaredAt: cards.selfDeclaredAt,
      issuedByShopAt: cards.issuedByShopAt,
      importedAt: cards.importedAt,
      listedFromCertificationId: cards.listedFromCertificationId,
      agency: cards.agency,
      reviewNote: cards.reviewNote,
    })
    .from(cards)
    .where(target)
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };
  // An agency check never certifies a listed card that needed a sighting, so the
  // number on one it certified is the one it was checked by, even at an agency
  // that numbers each card: its Undo puts back exactly what was there.
  const before = unreviewedCardState(
    input.reversingAgencyCheck ? { ...existing, listedFromCertificationId: null } : existing,
    { reversingAgencyCheck: input.reversingAgencyCheck && rule.agencyPageSettlesClaim },
  );
  if (!before.ok) return before;
  const refusal = cardUndoRefusal(existing, input.reviewedAt, {
    reversingAgencyCheck: input.reversingAgencyCheck,
  });
  if (refusal) return { ok: false, reason: refusal };
  const [row] = await db
    .update(cards)
    .set({
      status: before.status,
      // A listed card's note is the agency's words, never the review's.
      reviewNote: existing.listedFromCertificationId ? existing.reviewNote : null,
      reviewedAt: null,
      reviewedByPersonId: null,
      agencyCheckedAt: null,
      // Reached only where `agencyPageSettlesClaim`: any other self-declared
      // card was sighted, and `unreviewedCardState` refused it above.
      ...(existing.selfDeclaredAt ? { identifier: null } : undefined),
    })
    .where(
      and(
        target,
        // The review that was offered, still: a review landing between the read
        // above and this write matches no row.
        eq(cards.reviewedAt, input.reviewedAt),
        ...(rule.undoRechecksAgency && !input.reversingAgencyCheck
          ? [isNull(cards.agencyCheckedAt)]
          : []),
      ),
    )
    .returning({ id: cards.id });
  return row ? { ok: true, personId: existing.personId } : { ok: false, reason: "stale" };
}

/** A staffer's own words about a card review; a note of only spaces is no note. */
function reviewNoteFor(note: string | undefined): string | null {
  return note?.trim() || null;
}
