import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import type { Certification, CertificationAgency, SpecialtyCertification } from "@/db/schema";
import { cards } from "@/db/schema";
import type { CardUnreviewRefusal, CertificationLevel } from "@/lib/boarding/readiness";
import {
  cardUndoRefusal,
  isUnsightedSelfDeclaration,
  needsCardSighting,
  unreviewedCardState,
} from "@/lib/boarding/readiness";
import { asLevelCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";
import { nowDate } from "@/lib/time/clock";
import { publishManifestEventsForPerson } from "../manifest-events";
import { activeCertificationReviewerId } from "./certifications";

/**
 * **What a staffer is looking at**, when the row they are verifying is only a
 * unverified so far.
 *
 * Every other pending card got here because a staffer already held something
 * and typed its number, so one tap ("Mark certified") is the whole review. A
 * self-declared row (`cards.selfDeclaredAt`) has no number at all and
 * would otherwise inherit that one tap — promoting a stranger's typing to
 * `verified`, which is what readiness and the fill gate read.
 *
 * So verifying one asks for the agency and the card number in front of the
 * staffer. That is the same act as capturing a card, and it is the point at
 * which the diver's claim stops being the evidence.
 */
export type CardSighting = { agency: CertificationAgency; identifier: string };

/**
 * A **level** card's sighting also names the rung printed on it.
 *
 * The diver typed a level, and the likeliest reason a claim is wrong is that
 * they overstated it — so a sighting that copied the agency and number off a
 * genuine Open Water card while silently keeping "Instructor" from the claim
 * would launder the one field nobody checked into a `verified` row. Capturing a
 * card has always asked for the level; sighting one now asks the same question,
 * prefilled with the claim so the staffer has to look at it to leave it alone.
 *
 * The nitrox twin keeps the bare {@link CardSighting}: that table has no level.
 */
export type LevelCardSighting = CardSighting & { level: CertificationLevel };

export async function reviewCertification(
  db: AppDb,
  input: {
    shopId: string;
    certificationId: string;
    status: "verified";
    reviewNote?: string;
    /** The active staffer who made this certification decision. */
    reviewedByPersonId: string;
    /** Required for, and only meaningful on, a still-unsighted self-declaration. */
    sighting?: LevelCardSighting;
    /**
     * The review is the agency's own lookup page naming this diver at this
     * level (H-20261008-cert-check-extension), read by `judgeAgencyPage`. Stamps `agencyCheckedAt`; a
     * still-unsighted self-declaration also needs `matchedClaim`.
     */
    agencyChecked?: boolean;
    matchedClaim?: {
      agency: CertificationAgency;
      level: CertificationLevel;
      number: string | null;
    };
  },
): Promise<
  { ok: true; certification: Certification } | { ok: false; reason: CertificationReviewRefusal }
> {
  const reviewedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.reviewedByPersonId,
  );
  if (!reviewedByPersonId) return { ok: false, reason: "staff_not_found" };
  // Read first: whether this row needs a sighting is a property of the row, and
  // an update that silently matched nothing is a different failure to report.
  const [existing] = await db
    .select({
      id: cards.id,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        // A deleted card never comes back through a review, matching both
        // siblings (`reviewSpecialtyCertification`, `reviewNitroxCertification`
        // — a prior `security-reviewer` finding). It matters more now that the
        // self-declaration surface tells staff the right answer to a bad claim
        // is often to delete it: without this, replaying that form's POST would
        // restore the deleted row to the roster as `verified`.
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };

  const claim = isUnsightedSelfDeclaration(existing);
  const matched = claim && input.agencyChecked ? input.matchedClaim : undefined;
  const sighting = claim && !input.agencyChecked ? input.sighting : undefined;
  if (claim && !matched && !sighting?.identifier.trim()) {
    // Also enforced by `cards_identifier_present_unless_unsighted`
    // in the database, which would reject the update outright. This refusal
    // exists so the surface can say *what to do* instead of surfacing a
    // constraint violation.
    //
    // That sentence used to overstate the constraint: it read
    // `identifier is not null`, and `''` satisfies that, so the *blank* half of
    // this check was the application's alone. The constraint now tests
    // `length(btrim(identifier)) > 0` and the two agree.
    return { ok: false, reason: "card_sighting_required" };
  }

  try {
    const [certification] = await db
      .update(cards)
      .set({
        status: input.status,
        reviewNote: reviewNoteFor(input.reviewNote),
        reviewedAt: nowDate(),
        agencyCheckedAt: input.agencyChecked ? nowDate() : null,
        reviewedByPersonId,
        // Only ever written on the sighting path: a normal review must not be
        // able to rewrite the agency, number or level already on a captured
        // card. `level` rides with the other two because all three are read off
        // the same card in the staffer's hand, and promoting the diver's typed
        // rung while transcribing a genuine number is the one way a sighting
        // could certify something nobody looked at.
        ...(sighting
          ? {
              agency: sighting.agency,
              identifier: sighting.identifier.trim(),
              level: sighting.level,
            }
          : undefined),
        ...(matched?.number?.trim() ? { identifier: matched.number.trim() } : undefined),
      })
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.id, input.certificationId),
          eq(cards.shopId, input.shopId),
          isNull(cards.deletedAt),
          ...(matched
            ? [
                eq(cards.status, "pending"),
                eq(cards.agency, matched.agency),
                eq(cards.level, matched.level),
              ]
            : []),
        ),
      )
      .returning()
      .then((rows) => rows.map(asLevelCard));
    if (!certification) return { ok: false, reason: "not_found" };
    // Open and primed manifests re-read.
    await publishManifestEventsForPerson(db, input.shopId, certification.personId);
    return { ok: true, certification };
  } catch (error) {
    // The sighted number collides with a live card this shop already holds —
    // the same partial unique index `createCertification` refuses on (CR-009).
    if (isUniqueConstraintViolation(error)) return { ok: false, reason: "duplicate_card" };
    throw error;
  }
}

/**
 * **Take back a "Mark certified" tap.** The inverse of {@link reviewCertification}
 * for the one-tap path, driving the land-then-undo toast that replaced the
 * "Certification marked verified" banner.
 *
 * `unreviewedCardState` (src/lib/boarding/readiness/) owns the decision — including
 * the refusal on a card that needed a sighting, whose review rewrote the row
 * from the card in the staffer's hand and cannot be put back. Shop-scoped and
 * live-rows-only like every other write in this file, so a replayed submit can
 * neither reach another shop's evidence nor resurrect a deleted card.
 */
export async function unreviewCertification(
  db: AppDb,
  input: { shopId: string; certificationId: string; reviewedAt: Date },
): Promise<{ ok: true } | { ok: false; reason: CardUnreviewRefusal }> {
  const undone = await reverseCertificationReview(db, input);
  if (!undone.ok) return undone;
  // Open and primed manifests re-read, so a clearance taken back is not shown
  // on the dock.
  await publishManifestEventsForPerson(db, input.shopId, undone.personId);
  return { ok: true };
}

/**
 * The write behind {@link unreviewCertification}, with no manifest event, for a
 * caller inside a transaction (`undoAgencyCheck`): the event goes out after the
 * commit, never before it, or a device could re-read the old evidence.
 */
export async function reverseCertificationReview(
  db: DbExecutor,
  input: {
    shopId: string;
    certificationId: string;
    /** The `reviewedAt` the Undo was offered for: a later review is `stale`. */
    reviewedAt: Date;
    /** Only the agency check's own Undo (`undoAgencyCheck`) reverses an agency-checked review. */
    reversingAgencyCheck?: boolean;
  },
): Promise<{ ok: true; personId: string } | { ok: false; reason: CardUnreviewRefusal }> {
  const [existing] = await db
    .select({
      personId: cards.personId,
      status: cards.status,
      reviewedAt: cards.reviewedAt,
      agencyCheckedAt: cards.agencyCheckedAt,
      selfDeclaredAt: cards.selfDeclaredAt,
      issuedByShopAt: cards.issuedByShopAt,
      importedAt: cards.importedAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };
  const target = unreviewedCardState(existing, input);
  if (!target.ok) return target;
  const refusal = cardUndoRefusal(existing, input.reviewedAt, {
    reversingAgencyCheck: input.reversingAgencyCheck,
  });
  if (refusal) return { ok: false, reason: refusal };
  const [row] = await db
    .update(cards)
    .set({
      status: target.status,
      reviewNote: null,
      reviewedAt: null,
      reviewedByPersonId: null,
      agencyCheckedAt: null,
      ...(existing.selfDeclaredAt ? { identifier: null } : undefined),
    })
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        isNull(cards.deletedAt),
        // The review that was offered, still: a review landing between the read
        // above and this write matches no row.
        eq(cards.reviewedAt, input.reviewedAt),
        ...(input.reversingAgencyCheck ? [] : [isNull(cards.agencyCheckedAt)]),
      ),
    )
    .returning({ id: cards.id });
  return row ? { ok: true, personId: existing.personId } : { ok: false, reason: "stale" };
}

/** The specialty twin of {@link unreviewCertification}; same decision, same guards. */
export async function unreviewSpecialtyCertification(
  db: AppDb,
  input: { shopId: string; certificationId: string; reviewedAt: Date },
): Promise<{ ok: true } | { ok: false; reason: CardUnreviewRefusal }> {
  const undone = await reverseSpecialtyReview(db, input);
  if (!undone.ok) return undone;
  await publishManifestEventsForPerson(db, input.shopId, undone.personId);
  return { ok: true };
}

/**
 * The write behind {@link unreviewSpecialtyCertification}, with no manifest
 * event, for a caller inside a transaction (`undoAgencyCheck`). See
 * {@link reverseCertificationReview}, whose guards it keeps.
 */
export async function reverseSpecialtyReview(
  db: DbExecutor,
  input: {
    shopId: string;
    certificationId: string;
    reviewedAt: Date;
    reversingAgencyCheck?: boolean;
  },
): Promise<{ ok: true; personId: string } | { ok: false; reason: CardUnreviewRefusal }> {
  const [existing] = await db
    .select({
      personId: cards.personId,
      status: cards.status,
      reviewedAt: cards.reviewedAt,
      agencyCheckedAt: cards.agencyCheckedAt,
      selfDeclaredAt: cards.selfDeclaredAt,
      issuedByShopAt: cards.issuedByShopAt,
      importedAt: cards.importedAt,
      // A listed card (layer 3): its note is the agency's words, never the
      // review's, and stays; and at an agency that numbers each card its
      // number may be a sighting (`unreviewedCardState`).
      listedFromCertificationId: cards.listedFromCertificationId,
      agency: cards.agency,
      reviewNote: cards.reviewNote,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };
  // See `reverseNitroxReview`: an agency check never certifies a card that
  // needed a sighting, so its Undo puts back the number it was checked by.
  const target = unreviewedCardState(
    input.reversingAgencyCheck ? { ...existing, listedFromCertificationId: null } : existing,
  );
  if (!target.ok) return target;
  const refusal = cardUndoRefusal(existing, input.reviewedAt, {
    reversingAgencyCheck: input.reversingAgencyCheck,
  });
  if (refusal) return { ok: false, reason: refusal };
  const [row] = await db
    .update(cards)
    .set({
      status: target.status,
      reviewNote: existing.listedFromCertificationId ? existing.reviewNote : null,
      reviewedAt: null,
      reviewedByPersonId: null,
      agencyCheckedAt: null,
    })
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        isNull(cards.deletedAt),
        eq(cards.reviewedAt, input.reviewedAt),
      ),
    )
    .returning({ id: cards.id });
  return row ? { ok: true, personId: existing.personId } : { ok: false, reason: "stale" };
}

/**
 * Why a review was refused, so a caller can say something specific. One case
 * today; the discriminated result stays because a refusal must never be
 * mistaken for a miss.
 */
type ReviewRefusal = "not_found";

/**
 * A level card's review can refuse for two more reasons than a specialty's:
 * the row is a self-declaration nobody has sighted yet, or the number the
 * staffer read off the card is already on another live card at this shop.
 */
export type CertificationReviewRefusal =
  | ReviewRefusal
  | "card_sighting_required"
  | "duplicate_card"
  | "staff_not_found";

/**
 * Confirming a specialty card — the tap that opens a specialty gate, depth past
 * 18 m for Deep.
 *
 * An **imported** card's confirm used to additionally require the staffer to
 * tick a card-sighting attestation, which was recorded in `reviewNote`. That
 * asymmetry is gone (H-20260725-two-findings-dive-domain): every imported card now
 * confirms on the same bare tap, including the *level* card that opens the same
 * depth on every gated boat in the shop. The gate is still per-card and still
 * needs a human act; what it no longer asks for is a second statement of why.
 * See ADR 20260814-one-tap-imported-card-confirm.
 */
export async function reviewSpecialtyCertification(
  db: AppDb,
  input: {
    shopId: string;
    certificationId: string;
    status: "verified";
    reviewNote?: string;
    /** The active staffer who made this certification decision. */
    reviewedByPersonId: string;
    /**
     * Required for, and only meaningful on, a still-unsighted self-declaration
     * — the same contract the nitrox and level reviews carry. This tap opens a
     * depth gate past 18 m, and a diver's typing is not a card sighting.
     */
    sighting?: CardSighting;
    /**
     * The review is the agency's own lookup page listing this specialty for
     * this diver (H-20261008-cert-check-extension), read by `judgeAgencyListedCard`. Stamps
     * `agencyCheckedAt`; a card that needs a sighting is never certified this
     * way, as for the level and nitrox reviews.
     */
    agencyChecked?: boolean;
  },
): Promise<
  | { ok: true; certification: SpecialtyCertification }
  | { ok: false; reason: CertificationReviewRefusal }
> {
  const reviewedByPersonId = await activeCertificationReviewerId(
    db,
    input.shopId,
    input.reviewedByPersonId,
  );
  if (!reviewedByPersonId) return { ok: false, reason: "staff_not_found" };
  // Read first so a missing or deleted card is a `not_found` refusal rather
  // than an update that silently matched no rows.
  const [existing] = await db
    .select({
      id: cards.id,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
      // A shop-issued row is numberless too, and its confirm is the tap that
      // opens the depth gate — so it asks for the card exactly as a
      // self-declaration's does.
      issuedByShopAt: cards.issuedByShopAt,
      // The agency's words a check filed the card with (layer 3), kept by a
      // confirm that brings none of its own.
      reviewNote: cards.reviewNote,
      // A card an agency check listed with no number of its own is confirmed
      // through the sighting too (`needsCardSighting`).
      identifier: cards.identifier,
      listedFromCertificationId: cards.listedFromCertificationId,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  if (!existing) return { ok: false, reason: "not_found" };

  // A card nobody has seen is not evidence, whether the diver typed it or this
  // shop's own instructor issued it from a class. Same guard as the nitrox
  // review beside it, and for a stronger reason: this one opens a depth gate
  // past 18 m.
  const sighting = needsCardSighting(existing) ? input.sighting : undefined;
  if (needsCardSighting(existing) && (input.agencyChecked || !sighting?.identifier.trim())) {
    return { ok: false, reason: "card_sighting_required" };
  }

  const [certification] = await db
    .update(cards)
    .set({
      status: input.status,
      reviewNote: reviewNoteFor(input.reviewNote) ?? existing.reviewNote,
      reviewedAt: nowDate(),
      agencyCheckedAt: input.agencyChecked ? nowDate() : null,
      reviewedByPersonId,
      ...(sighting
        ? { agency: sighting.agency, identifier: sighting.identifier.trim() }
        : undefined),
    })
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        // Never re-verify a deleted card: this is the mutation that opens a
        // specialty (depth) gate, and a deleted card is out of every readiness
        // read by design (`security-reviewer` finding).
        isNull(cards.deletedAt),
      ),
    )
    .returning()
    .then((rows) => rows.map(asSpecialtyCard));
  if (!certification) return { ok: false, reason: "not_found" };
  await publishManifestEventsForPerson(db, input.shopId, certification.personId);
  return { ok: true, certification };
}

/**
 * A staffer's own words about a card review, or nothing. Shared by the two
 * review paths so "typed only spaces" and "typed nothing" land the same way —
 * an empty note is absence, never an empty string on the row.
 *
 * Older card reviews may carry a `CARD_SIGHTING_NOTE` sentence
 * written by the attestation this replaced. Those rows are left exactly as they
 * are: the note records what a staffer asserted at the time, and rewriting
 * history to match a later policy would be the one thing an audit trail must
 * never do (ADR 20260814-one-tap-imported-card-confirm).
 */
export function reviewNoteFor(note: string | undefined): string | null {
  return note?.trim() || null;
}
