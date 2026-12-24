import type { UniqueIndexName } from "@/db/platform/query-helpers";
import type {
  Card,
  Certification,
  CertificationAgency,
  NitroxCertification,
  SpecialtyCertification,
} from "@/db/schema";
import {
  type CertificationLevel,
  isUnsightedSelfDeclaration,
  needsCardSighting,
} from "@/lib/boarding/readiness";
import { asLevelCard, asNitroxCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";

export type CardKind = Card["kind"];

export type CardOfKind = {
  level: Certification;
  specialty: SpecialtyCertification;
  nitrox: NitroxCertification;
};

/**
 * **What a staffer read off the card in their hand.** A self-declared row is a stranger's typing,
 * so verifying one asks for the agency and number on the plastic; the claim stops being the evidence.
 */
export type CardSighting = { agency: CertificationAgency; identifier: string };

/**
 * A **level** card's sighting also names the rung printed on it: the likeliest wrong claim is an
 * overstated level, and a sighting that kept it would certify the one field nobody checked.
 */
export type LevelCardSighting = CardSighting & { level: CertificationLevel };

/** A kind that may be `level` takes a level sighting, so a union never posts one with no rung. */
export type SightingOf<K extends CardKind> = "level" extends K ? LevelCardSighting : CardSighting;

type SightingFacts = Parameters<typeof needsCardSighting>[0];

type CardRule<K extends CardKind> = {
  asCard: (card: Card) => CardOfKind[K];
  /** The index that keeps a number on one live card of this kind. */
  numberIndex: UniqueIndexName;
  /** Capture holds the person's row, so a merge or an erasure waits for the card. */
  createLocksPerson: boolean;
  /** Whether a pending card is confirmed only with the plastic in a staffer's hand. */
  needsSighting: (card: SightingFacts) => boolean;
  /** The columns a sighting writes. */
  sighted: (sighting: SightingOf<K>) => CardSighting & { level?: CertificationLevel };
  /**
   * The agency's own page can stand in for the sighting of a self-declared card; that check's Undo
   * then puts the claim back, without the number the check wrote.
   */
  agencyPageSettlesClaim: boolean;
  /** A confirm with no note of its own keeps the note on file. */
  confirmKeepsNote: boolean;
  /** A sighted number already on another live card is refused; otherwise the write throws. */
  refusesTakenNumber: boolean;
  /** The one-tap Undo's write re-checks that no agency check landed since it read the card. */
  undoRechecksAgency: boolean;
  /** What the shop's own class lands. `verified` counts the instructor's tap as the review. */
  issuedStatus: "verified" | "pending";
  /** A pending card for the same thing does not stop the class issuing one. */
  issuesOverPending: boolean;
  /** The writer itself refuses an intro course, beyond the roster's `courseCertifiesOnTrip`. */
  issueRefusesIntroCourse: boolean;
};

const plainSighting = ({ agency, identifier }: CardSighting) => ({
  agency,
  identifier: identifier.trim(),
});

/**
 * **Every difference between the three kinds of card, and the only place one may live.** The verbs
 * in this folder have one body each; `card-review.verbs.test.ts` records what each does to each kind.
 */
export const CARD_RULES: { readonly [K in CardKind]: CardRule<K> } = {
  level: {
    asCard: asLevelCard,
    numberIndex: "cards_level_shop_agency_identifier_unique",
    createLocksPerson: true, // mutation-ok: the person lock shows only on Postgres (buddy-teams-junior.postgres.test.ts)
    needsSighting: isUnsightedSelfDeclaration,
    sighted: (sighting) => ({ ...plainSighting(sighting), level: sighting.level }),
    agencyPageSettlesClaim: true,
    confirmKeepsNote: false,
    refusesTakenNumber: true,
    undoRechecksAgency: true,
    issuedStatus: "verified",
    issuesOverPending: true,
    issueRefusesIntroCourse: true,
  },
  specialty: {
    asCard: asSpecialtyCard,
    numberIndex: "cards_specialty_shop_agency_specialty_identifier_unique",
    createLocksPerson: false, // mutation-ok: the person lock shows only on Postgres (buddy-teams-junior.postgres.test.ts)
    needsSighting: needsCardSighting,
    sighted: plainSighting,
    agencyPageSettlesClaim: false,
    confirmKeepsNote: true,
    refusesTakenNumber: false,
    undoRechecksAgency: false,
    issuedStatus: "pending",
    issuesOverPending: false,
    issueRefusesIntroCourse: false,
  },
  nitrox: {
    asCard: asNitroxCard,
    numberIndex: "cards_nitrox_shop_agency_identifier_unique",
    createLocksPerson: false, // mutation-ok: the person lock shows only on Postgres (buddy-teams-junior.postgres.test.ts)
    needsSighting: needsCardSighting,
    sighted: plainSighting,
    agencyPageSettlesClaim: false,
    confirmKeepsNote: true,
    refusesTakenNumber: true,
    undoRechecksAgency: false,
    issuedStatus: "pending",
    issuesOverPending: false,
    issueRefusesIntroCourse: false,
  },
};
