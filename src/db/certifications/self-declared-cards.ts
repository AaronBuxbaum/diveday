import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { type CertificationAgency, cards, includingRemoved, peopleWithRemoved } from "@/db/schema";
import {
  type CertificationLevel,
  certificationRank,
  isUnsightedSelfDeclaration,
} from "@/lib/boarding/readiness";
import { nowDate } from "@/lib/time/clock";
import { levelCardLevel } from "./card-columns";

/**
 * What a diver said about themselves on a public opt-in (ADR 20260814-self-declared-cards). It lands on the
 * person as a `pending` card stamped `selfDeclaredAt`, so it is never mistaken for evidence
 * (`decideTripAdmission` ignores it). "Not certified yet" is a stamp on `people`, not a card.
 * Informing, never gating: nothing here filters a blast or an invite.
 */

/** The anti-displacement rule: `docs/engineering/code-notes/db-certifications-self-declared-cards.md`, "SelfDeclarationOutcome". */
export type SelfDeclarationOutcome =
  /** Nothing was said — the fields are optional and most joiners skip them. */
  | "not_said"
  /** Written: a new self-declared card, or an update to their own earlier one. */
  | "recorded"
  /** A real card is already on file; the claim was dropped rather than recorded. */
  | "card_on_file";

export type RecordSelfDeclaredCardsInput = {
  shopId: string;
  personId: string;
  /** Absent/null means the joiner skipped the question. */
  level?: CertificationLevel | null;
  /** "I'm not certified yet": a stamp on `people.no_certification_declared_at`, never a `cards` row. */
  noCertification?: boolean;
  /**
   * The card the diver described: meaningless without a `level`, gating nothing. The number lands in
   * `cards.declared_identifier`, outside the unique index and every evidence read.
   */
  agency?: CertificationAgency | null;
  identifier?: string | null;
  /** False and undefined are the same thing here: an unticked box says nothing. */
  nitrox?: boolean;
  now?: Date;
};

export type RecordSelfDeclaredCardsOutcome = {
  level: SelfDeclarationOutcome;
  noCertification: SelfDeclarationOutcome;
  nitrox: SelfDeclarationOutcome;
};

/**
 * Record a joiner's optional self-declaration inside the join's transaction, with a person already proven
 * this shop's; every write is narrowed by `shopId` too. The anti-displacement rule is check-then-act, so the
 * `people` row is the lock every writer of this person's evidence takes first.
 */
export async function recordSelfDeclaredCards(
  tx: DbExecutor,
  input: RecordSelfDeclaredCardsInput,
): Promise<RecordSelfDeclaredCardsOutcome> {
  const now = input.now ?? nowDate();
  // `no key update`, not `update`: the caller's booking insert holds `FOR KEY SHARE` on this row, and
  // upgrading to `FOR UPDATE` deadlocked two joins on one diver (40P01). This still serializes declaration writers.
  const [locked] = await tx
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .limit(1)
    .for("no key update");
  // Not this shop's person: return before an outcome reads as if anything was considered.
  if (!locked) return { level: "not_said", noCertification: "not_said", nitrox: "not_said" };

  // "Not certified yet" answers first and for the others: no level or nitrox row is written beside it.
  const noCertification = await recordNoCertification(tx, input, now);
  if (noCertification !== "not_said") {
    return { level: "not_said", noCertification, nitrox: "not_said" };
  }
  return {
    level: await recordLevel(tx, input, now),
    noCertification,
    nitrox: await recordNitrox(tx, input, now),
  };
}

/**
 * `isUnsightedSelfDeclaration`, negated, in SQL: real when verified or never declared. Two spellings of one
 * rule, so `self-declared-cards.test.ts` checks every combination through both.
 */
function isRealCard() {
  return or(eq(cards.status, "verified"), isNull(cards.selfDeclaredAt));
}

/**
 * Whether this shop holds a real (`isRealCard`) nitrox or specialty card for the person. Must stay in step
 * with the inline check in `recordNoCertification`, which needs the nitrox rows twice.
 */
async function holdsRealCardOutsideLevels(
  tx: DbExecutor,
  input: { shopId: string; personId: string },
): Promise<boolean> {
  // Sequential, never `Promise.all`: this runs inside the caller's transaction,
  // which is one checked-out client (`scripts/check-db-concurrency.mjs`).
  const [realNitrox] = await tx
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "nitrox"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
        isRealCard(),
      ),
    )
    .limit(1);
  if (realNitrox) return true;

  // `isRealCard`, not presence: a diver can type a specialty claim on their own readiness link.
  const [liveSpecialty] = await tx
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
        isRealCard(),
        isRealCard(),
      ),
    )
    .limit(1);
  return Boolean(liveSpecialty);
}

/**
 * The joiner's word that they hold no card, as a stamp on the person. Any real card of any kind refutes it
 * (the forms are unauthenticated); it archives only the diver's own unsighted claims; it gates nothing.
 */
async function recordNoCertification(
  tx: DbExecutor,
  input: RecordSelfDeclaredCardsInput,
  now: Date,
): Promise<SelfDeclarationOutcome> {
  if (!input.noCertification) return "not_said";

  const liveLevels = await tx
    .select({
      id: cards.id,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
      ),
    );
  if (liveLevels.some((card) => !isUnsightedSelfDeclaration(card))) return "card_on_file";

  // Nitrox rows are read in full, as the guard and again to archive the diver's own claims. Sequential:
  // one checked-out client (`scripts/check-db-concurrency.mjs`).
  const liveNitrox = await tx
    .select({
      id: cards.id,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "nitrox"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
      ),
    );
  if (liveNitrox.some((card) => !isUnsightedSelfDeclaration(card))) return "card_on_file";

  // A real Deep card refutes "no card"; an unsighted claim does not (`isRealCard`).
  const [liveSpecialty] = await tx
    .select({ id: cards.id })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
      ),
    )
    .limit(1);
  if (liveSpecialty) return "card_on_file";

  for (const claim of liveLevels) {
    await tx
      .update(cards)
      // Replaced by a sighted card: never a card's Undo.
      .set({ deletedAt: now, deletionKind: "system" })
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.id, claim.id),
          eq(cards.shopId, input.shopId),
          // Restated in the writing statement so no refactor of the read can archive a card a staffer holds.
          eq(cards.status, "pending"),
          isNotNull(cards.selfDeclaredAt),
          isNull(cards.deletedAt),
        ),
      );
  }
  for (const claim of liveNitrox) {
    await tx
      .update(cards)
      // Replaced by a sighted card: never a card's Undo.
      .set({ deletedAt: now, deletionKind: "system" })
      .where(
        and(
          eq(cards.kind, "nitrox"),
          eq(cards.id, claim.id),
          eq(cards.shopId, input.shopId),
          eq(cards.status, "pending"),
          isNotNull(cards.selfDeclaredAt),
          isNull(cards.deletedAt),
        ),
      );
  }

  await tx
    .update(peopleWithRemoved)
    .set({
      noCertificationDeclaredAt: now,
      // A fresh answer un-clears an old correction, so readers test `clearedAt IS NULL` alone (the frozen e2e clock
      // makes timestamps incomparable).
      noCertificationClearedAt: null,
      // `clearedByPersonId` survives: a diver's later answer must not erase the shop's audit of its correction.
      // Set `clearedByPersonId` with null `clearedAt` reads "corrected once, stated again since".
    })
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    );
  return "recorded";
}

/** A staffer erasing a no-card stamp; `docs/engineering/code-notes/db-certifications-self-declared-cards.md`, "clearNoCertificationDeclaration". */
export async function clearNoCertificationDeclaration(
  db: DbExecutor,
  input: { shopId: string; personId: string; byPersonId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  const [cleared] = await db
    .update(peopleWithRemoved)
    .set({ noCertificationClearedAt: now, noCertificationClearedByPersonId: input.byPersonId })
    .where(
      and(
        eq(peopleWithRemoved.id, input.personId),
        eq(peopleWithRemoved.shopId, input.shopId),
        isNotNull(peopleWithRemoved.noCertificationDeclaredAt),
        // Idempotent: a replay must not rewrite who corrected it and when.
        isNull(peopleWithRemoved.noCertificationClearedAt),
      ),
    )
    .returning({ id: peopleWithRemoved.id });
  return Boolean(cleared);
}

async function recordLevel(
  tx: DbExecutor,
  input: RecordSelfDeclaredCardsInput,
  now: Date,
): Promise<SelfDeclarationOutcome> {
  if (!input.level) return "not_said";

  const live = await tx
    .select({
      id: cards.id,
      // `status` matters: a verified card keeps its `selfDeclaredAt` stamp forever.
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
      ),
    )
    // Deterministic, so "their own earlier statement" is the oldest one every
    // time rather than whatever the planner happened to return first.
    .orderBy(...unshownOrder(asc(cards.createdAt), asc(cards.id)));

  // The shared predicate, not `selfDeclaredAt !== null`, which let an anonymous post overwrite a sighted card's level.
  if (live.some((liveCard) => !isUnsightedSelfDeclaration(liveCard))) return "card_on_file";

  // Any real card of the other kinds settles it too: since admission believes the level (ADR
  // 20260820-attested-at-booking-verified-at-boarding), a stranger's typing must not add to a half-known record.
  if (await holdsRealCardOutsideLevels(tx, input)) return "card_on_file";

  // The number goes to `declaredIdentifier`, never the `identifier` key (see the schema column note).
  // `agency` is safe because a claim's `identifier` stays NULL; `other` means unstated.
  const card = {
    agency: input.agency ?? "other",
    declaredIdentifier: input.identifier?.trim() || null,
  } as const;

  // By predicate, not position, so insertion order never arbitrates.
  const own = live.find(isUnsightedSelfDeclaration);
  if (own) {
    await tx
      .update(cards)
      .set({ level: input.level, selfDeclaredAt: now, ...card })
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.id, own.id),
          eq(cards.shopId, input.shopId),
          // A staff delete between read and write must not let an anonymous post edit a retracted card.
          isNull(cards.deletedAt),
          // Restated in the writing statement, where no refactor of the read can lose it.
          eq(cards.status, "pending"),
          isNotNull(cards.selfDeclaredAt),
        ),
      );
    return "recorded";
  }

  await tx.insert(cards).values({
    kind: "level",
    shopId: input.shopId,
    personId: input.personId,
    level: input.level,
    // NULL, always: the shop holds no number for this person, and that is the
    // fact `heldForReview` and the diver's own checklist both read.
    identifier: null,
    status: "pending",
    selfDeclaredAt: now,
    ...card,
  });
  return "recorded";
}

/** What a list joiner can dive, as far as anyone here knows; `docs/engineering/code-notes/db-certifications-self-declared-cards.md`, "CertificationSummary". */
export type CertificationSummary = {
  level: CertificationLevel | null;
  /** True when `level` is a still-unsighted self-declaration. */
  levelSelfDeclared: boolean;
  /** Said "no card" and nothing the shop holds contradicts it; see the code note, "noCertificationDeclared". */
  noCertificationDeclared: boolean;
  nitrox: boolean;
  /** True when the nitrox card behind `nitrox` is a still-unsighted claim. */
  nitroxSelfDeclared: boolean;
  /** A nitrox card behind `nitrox` is verified; not `!nitroxSelfDeclared` (see `verifiedLevel`). */
  nitroxVerified: boolean;
  /** Highest verified level, or null: an unverified staff-typed card has no stamp. The dock greeting names only this. */
  verifiedLevel: CertificationLevel | null;
};

/** Summaries for a set of people, keyed by person id. Four separate sequential reads: a join would multiply rows. */
export async function listCertificationSummaries(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
): Promise<Map<string, CertificationSummary>> {
  const summaries = new Map<string, CertificationSummary>();
  if (personIds.length === 0) return summaries;

  // The stamp first, so "not certified yet" alone still renders; held cards supersede it. A staff-cleared stamp
  // is out here: it was never made, and `recordNoCertification` nulls the clear on a fresh answer.
  const declaredRows = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(peopleWithRemoved.id, [...personIds]),
        isNotNull(peopleWithRemoved.noCertificationDeclaredAt),
        isNull(peopleWithRemoved.noCertificationClearedAt),
      ),
    );
  const declared = new Set(declaredRows.map((row) => row.id));
  /** People a real card refutes — the stamp comes off their summary at the end. */
  const carded = new Set<string>();
  for (const id of declared) {
    summaries.set(id, { ...blankSummary(), noCertificationDeclared: true });
  }

  const levelRows = await db
    .select({
      personId: cards.personId,
      level: levelCardLevel,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.shopId, shopId),
        inArray(cards.personId, [...personIds]),
        isNull(cards.deletedAt),
      ),
    );

  for (const row of levelRows) {
    const selfDeclared = isUnsightedSelfDeclaration(row);
    if (!selfDeclared) carded.add(row.personId);
    const current = summaries.get(row.personId) ?? blankSummary();
    // A card the shop actually holds beats a claim outright, whatever the
    // rungs say; between two of the same kind, the higher rung wins.
    const better =
      current.level === null ||
      (current.levelSelfDeclared && !selfDeclared) ||
      (current.levelSelfDeclared === selfDeclared &&
        certificationRank(row.level) > certificationRank(current.level));
    const verifiedBetter =
      row.status === "verified" &&
      (current.verifiedLevel === null ||
        certificationRank(row.level) > certificationRank(current.verifiedLevel));
    summaries.set(row.personId, {
      ...current,
      ...(better ? { level: row.level, levelSelfDeclared: selfDeclared } : undefined),
      ...(verifiedBetter ? { verifiedLevel: row.level } : undefined),
    });
  }

  const nitroxRows = await db
    .select({
      personId: cards.personId,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "nitrox"),
        eq(cards.shopId, shopId),
        inArray(cards.personId, [...personIds]),
        isNull(cards.deletedAt),
      ),
    );

  for (const row of nitroxRows) {
    const selfDeclared = isUnsightedSelfDeclaration(row);
    if (!selfDeclared) carded.add(row.personId);
    const current = summaries.get(row.personId) ?? blankSummary();
    summaries.set(row.personId, {
      ...current,
      nitrox: true,
      // One real card among the claims settles it: the mark says "nothing here
      // is checked", so it must come off the moment something is.
      nitroxSelfDeclared: current.nitrox
        ? current.nitroxSelfDeclared && selfDeclared
        : selfDeclared,
      nitroxVerified: current.nitroxVerified || row.status === "verified",
    });
  }

  // Only for the stamp: a real specialty card refutes "no card at all", an unsighted claim does not.
  const unrefuted = [...declared].filter((id) => !carded.has(id));
  if (unrefuted.length > 0) {
    const specialtyRows = await db
      .select({ personId: cards.personId })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "specialty"),
          eq(cards.shopId, shopId),
          inArray(cards.personId, unrefuted),
          isNull(cards.deletedAt),
          isRealCard(),
        ),
      );
    for (const row of specialtyRows) carded.add(row.personId);
  }

  // The stamp is ignored, never deleted, on the same test the writer refuses on.
  for (const id of carded) {
    const current = summaries.get(id);
    if (current?.noCertificationDeclared) {
      summaries.set(id, { ...current, noCertificationDeclared: false });
    }
  }

  return summaries;
}

function blankSummary(): CertificationSummary {
  return {
    level: null,
    levelSelfDeclared: false,
    noCertificationDeclared: false,
    nitrox: false,
    nitroxSelfDeclared: false,
    nitroxVerified: false,
    verifiedLevel: null,
  };
}

async function recordNitrox(
  tx: DbExecutor,
  input: RecordSelfDeclaredCardsInput,
  now: Date,
): Promise<SelfDeclarationOutcome> {
  // An unticked box is not "I am not nitrox certified", it is silence — so a
  // false never clears or contradicts anything already on file.
  if (!input.nitrox) return "not_said";

  const live = await tx
    .select({
      id: cards.id,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "nitrox"),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
        isNull(cards.deletedAt),
      ),
    )
    .orderBy(...unshownOrder(asc(cards.createdAt), asc(cards.id)));

  // As in `recordLevel`: never rewrite provenance on a sighted card that authorizes a gas fill.
  if (live.some((card) => !isUnsightedSelfDeclaration(card))) return "card_on_file";

  const own = live.find(isUnsightedSelfDeclaration);
  if (own) {
    // Nothing to change but the date they last said it — a nitrox card carries
    // no level, so re-declaring is only a fresher timestamp.
    await tx
      .update(cards)
      .set({ selfDeclaredAt: now })
      .where(
        and(
          eq(cards.kind, "nitrox"),
          eq(cards.id, own.id),
          eq(cards.shopId, input.shopId),
          eq(cards.status, "pending"),
          isNotNull(cards.selfDeclaredAt),
        ),
      );
    return "recorded";
  }

  await tx.insert(cards).values({
    kind: "nitrox",
    shopId: input.shopId,
    personId: input.personId,
    agency: "other",
    identifier: null,
    status: "pending",
    selfDeclaredAt: now,
  });
  return "recorded";
}
