import type { Certification } from "@/db/schema";
import { AGENCY_CHECKS, isCheckableAgency } from "@/lib/certifications/agency-check";
import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";

/**
 * **A card the shop has actually seen.** `verified` and nothing else — a
 * recreational certification does not expire, so there is no second condition
 * to check (ADR 20260821-a-card-does-not-expire). What keeps a diver current
 * is when they last dived, which is a different question this does not ask
 * (`src/lib/certifications/dive-recency.ts`, ADR 20260821-currency-is-what-catches-people).
 */
export function validVerifiedCertification(certification: Certification): boolean {
  return certification.status === "verified";
}

/**
 * **A card that is still only somebody's word for it.**
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-readiness.md`, "isUnsightedSelfDeclaration".
 */
export function isUnsightedSelfDeclaration(card: {
  selfDeclaredAt?: Date | string | null;
  status: "pending" | "verified";
}): boolean {
  return Boolean(card.selfDeclaredAt) && card.status === "pending";
}

/**
 * **A pending card with no number anybody has read off a physical card**, of
 * which there are now two kinds.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-readiness.md`, "needsCardSighting".
 */
export function needsCardSighting(card: {
  selfDeclaredAt?: Date | string | null;
  issuedByShopAt?: Date | string | null;
  /** With `identifier`: a card an agency check listed with no number of its own (below). */
  listedFromCertificationId?: string | null;
  identifier?: string | null;
  status: "pending" | "verified";
}): boolean {
  return (
    card.status === "pending" &&
    (Boolean(card.selfDeclaredAt) || Boolean(card.issuedByShopAt) || listedWithoutANumber(card))
  );
}

/**
 * **A third numberless kind**: a card an agency check listed (layer 3 of ADR
 * 20261008-cert-check-extension) at an agency that numbers each card, whose
 * page showed no number for it. The page is good evidence of the card and none
 * of its number, so its confirm asks for the card as the other two do.
 */
function listedWithoutANumber(card: {
  listedFromCertificationId?: string | null;
  identifier?: string | null;
}): boolean {
  return Boolean(card.listedFromCertificationId) && !card.identifier?.trim();
}

/**
 * A card an agency check listed at an agency that numbers each card: its
 * number may be the page's or a staffer's sighting, and a revert cannot tell
 * which, so it is treated as sighted.
 */
function listedAtACardNumberingAgency(card: {
  listedFromCertificationId?: string | null;
  agency?: string;
}): boolean {
  return (
    Boolean(card.listedFromCertificationId) &&
    card.agency !== undefined &&
    isCheckableAgency(card.agency) &&
    !AGENCY_CHECKS[card.agency].numbersTheDiver
  );
}

/**
 * Why undoing a "Mark certified" tap was refused — never a silent no-op, since
 * the whole promise of the toast is that the card went back.
 */
export type CardUnreviewRefusal =
  | "not_found"
  | "not_reviewed"
  | "sighted_card"
  /** The card has been reviewed since the review this Undo was offered for. */
  | "stale"
  /** An agency check made the review; its own Undo takes it back, this one never does. */
  | "agency_checked";

/**
 * **What a card should look like once its review is taken back.**
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-readiness.md`, "unreviewedCardState".
 */
export function unreviewedCardState(
  card: {
    status: "pending" | "verified";
    agencyCheckedAt?: Date | string | null;
    reviewedAt?: Date | string | null;
    selfDeclaredAt?: Date | string | null;
    issuedByShopAt?: Date | string | null;
    importedAt?: Date | string | null;
    /** With `agency`: a listed card at an agency that numbers each card (`listedAtACardNumberingAgency`). */
    listedFromCertificationId?: string | null;
    agency?: string;
  },
  options: { reversingAgencyCheck?: boolean } = {},
): { ok: true; status: "pending" | "verified" } | { ok: false; reason: CardUnreviewRefusal } {
  const sightedClaim =
    Boolean(card.selfDeclaredAt) && !(options.reversingAgencyCheck && card.agencyCheckedAt);
  if (sightedClaim || card.issuedByShopAt || listedAtACardNumberingAgency(card)) {
    return { ok: false, reason: "sighted_card" };
  }
  if (!card.reviewedAt) return { ok: false, reason: "not_reviewed" };
  return { ok: true, status: card.importedAt ? "verified" : "pending" };
}

/**
 * **Whether an Undo still belongs to the review it was offered for**. The toast's form carries the
 * `reviewedAt` it was rendered with; a
 * card re-reviewed since (by a second tap, or by the agency check, which writes
 * its evidence into the note) is no longer the review the staffer saw, and
 * undoing it would wipe a later check and its evidence. The one-tap Undo also
 * never reverses an agency-checked review, as the agency check's own Undo
 * never reverses a one-tap one. Null means the Undo may proceed.
 *
 * Structural, like {@link unreviewedCardState}, so every kind of card shares it.
 * Run it after that decision: a card with no review at all is `not_reviewed`,
 * not stale.
 */
export function cardUndoRefusal(
  card: { reviewedAt?: Date | null; agencyCheckedAt?: Date | null },
  offeredReviewedAt: Date,
  options: { reversingAgencyCheck?: boolean } = {},
): "stale" | "agency_checked" | null {
  if (!card.reviewedAt || card.reviewedAt.getTime() !== offeredReviewedAt.getTime()) {
    return "stale";
  }
  if (card.agencyCheckedAt && !options.reversingAgencyCheck) return "agency_checked";
  return null;
}

/** Shared rank check for course admission and final trip readiness. */
export function hasVerifiedCertificationAtLeast(
  certifications: readonly Certification[],
  minimumLevel: CertificationLevel,
): boolean {
  return certifications.some(
    (certification) =>
      validVerifiedCertification(certification) &&
      certificationRank(certification.level) >= certificationRank(minimumLevel),
  );
}

/**
 * Whether a person's "I'm not certified yet" still stands: said, and not since
 * cleared by a staffer (`clearNoCertificationDeclaration`). A card on file
 * outranks it in `certificationBlocker`, so this asks nothing about cards.
 */
export function noCertificationStands(person: {
  noCertificationDeclaredAt: Date | null;
  noCertificationClearedAt: Date | null;
}): boolean {
  return person.noCertificationDeclaredAt !== null && person.noCertificationClearedAt === null;
}
