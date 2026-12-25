import { and, asc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import { CARD_RULES, reverseCardReview } from "@/db/boarding/readiness";
import { levelCardLevel, specialtyCardSpecialty } from "@/db/certifications/card-columns";
import type { AppDb, DbExecutor } from "@/db/client";
import { queryAll, violatesUniqueIndex } from "@/db/platform/query-helpers";
import {
  type Card,
  type Certification,
  cards,
  includingRemoved,
  people,
  peopleWithRemoved,
  shops,
} from "@/db/schema/index";
import { isUnsightedSelfDeclaration, needsCardSighting } from "@/lib/boarding/readiness";
import {
  AGENCY_CHECKS,
  type AgencyCheckQuery,
  type AgencyCheckVerdict,
  type AgencyListedKind,
  agencyCheckLast,
  agencyCheckOffered,
  agencyCheckQuery,
  declaredCardLookup,
  isAgencyCheckableLevel,
  isCheckableAgency,
} from "@/lib/certifications/agency-check";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { needsImportConfirm } from "@/lib/certifications/certification-cards";
import { nowDate } from "@/lib/time/clock";

/**
 * One level card the DiveDay browser extension may check with its agency
 * (H-20261008-cert-check-extension), and the lookup it would type: a live card on this live diver at
 * this shop that is still waiting for somebody to confirm it — pending, or an
 * import awaiting its confirm. An unsighted self-declaration is looked up by
 * name and birth date alone (`declaredCardLookup`), and with no agency to ask
 * it keeps the sighting form. Null for anything else, including a card that is not
 * this diver's.
 */
export async function certificationForAgencyCheck(
  db: AppDb,
  input: { shopId: string; personId: string; certificationId: string },
): Promise<{
  query: AgencyCheckQuery;
  level: Certification["level"];
  /**
   * What the shop holds to tell this diver from a namesake, whichever the
   * lookup typed: DiveChek is searched by birth date, and the record must
   * carry the card's number too when it has one.
   */
  identity: { birthDate: string | null; cardNumber: string | null };
  claimedNumber: string | null;
} | null> {
  const [row] = await db
    .select({
      agency: cards.agency,
      level: levelCardLevel,
      identifier: cards.identifier,
      declaredIdentifier: cards.declaredIdentifier,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
      importedAt: cards.importedAt,
      reviewedAt: cards.reviewedAt,
      fullName: people.fullName,
      dateOfBirth: people.dateOfBirth,
      padiChecksEnabled: shops.padiChecksEnabled,
    })
    .from(cards)
    .innerJoin(people, eq(people.id, cards.personId))
    .innerJoin(shops, eq(shops.id, cards.shopId))
    .where(
      and(
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        eq(cards.kind, "level"),
        eq(cards.personId, input.personId),
        eq(people.shopId, input.shopId),
        isNull(cards.deletedAt),
        isNull(people.anonymizedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  const query = checkableQuery(row);
  if (!query) return null;
  return {
    query,
    level: row.level,
    identity: {
      birthDate:
        query.birthDate ??
        (row.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(row.dateOfBirth) ? row.dateOfBirth : null),
      cardNumber: query.cardNumber ?? (row.identifier?.trim() || null),
    },
    claimedNumber: isUnsightedSelfDeclaration(row) ? row.declaredIdentifier : null,
  };
}

/**
 * The one rule for "the extension may check this card", shared by the action
 * that judges a check and the lists that offer one, so a button is never drawn
 * for a card the action would refuse.
 */
function checkableQuery(row: {
  agency: Card["agency"];
  level: Certification["level"];
  status: Card["status"];
  identifier: string | null;
  selfDeclaredAt: Date | null;
  importedAt: Date | null;
  reviewedAt: Date | null;
  fullName: string;
  dateOfBirth: string | null;
  padiChecksEnabled: boolean;
}): AgencyCheckQuery | null {
  // PADI waits for the shop's own switch (H-20261014-padi-divechek).
  if (!agencyCheckOffered(row.agency, row)) return null;
  // A pending divemaster or instructor card keeps its link: a pro rating is
  // checked on the agency's professional tool.
  if (!isAgencyCheckableLevel(row.level)) return null;
  if (isUnsightedSelfDeclaration(row)) return declaredCardLookup(row).query;
  if (row.status !== "pending" && !needsImportConfirm(row)) return null;
  return agencyCheckQuery(row);
}

/** The two card kinds beside the level ladder that an agency check can also certify. */
export type AgencyListedCardType = "nitrox" | "specialty";

/** What {@link checkableListedQuery} reads off a nitrox or specialty card and its diver. */
type ListedCardRow = {
  agency: Card["agency"];
  identifier: string | null;
  status: "pending" | "verified";
  selfDeclaredAt: Date | null;
  issuedByShopAt: Date | null;
  listedFromCertificationId: string | null;
  importedAt: Date | null;
  reviewedAt: Date | null;
  fullName: string;
  dateOfBirth: string | null;
  padiChecksEnabled: boolean;
};

/**
 * **The one rule for "the extension may check this nitrox or specialty
 * card"**, shared by the action that judges the check and the
 * lists that offer one, as {@link checkableQuery} is for the level ladder. A
 * card still waiting for a confirm (pending, or an import awaiting its) that
 * carries a number of its own. The cards that are confirmed through a card
 * sighting are not here: a diver's own tick, a card this shop's instructor
 * issued, and a card an agency check listed with no number
 * (`needsCardSighting`). A page does not stand in for the card in a staffer's
 * hand, and these are the cards a nitrox fill and a depth gate rest on.
 * Returns the lookup and the number the judge reads the page by.
 */
function checkableListedQuery(
  row: ListedCardRow,
): { query: AgencyCheckQuery; cardNumber: string } | null {
  if (!agencyCheckOffered(row.agency, row)) return null;
  if (needsCardSighting(row)) return null;
  if (row.status !== "pending" && !needsImportConfirm(row)) return null;
  const cardNumber = row.identifier?.trim();
  if (!cardNumber) return null;
  const query = agencyCheckQuery(row);
  return query ? { query, cardNumber } : null;
}

/**
 * **One pending nitrox or specialty card the extension may check**, and the
 * lookup it would type: a live card on this live diver at this
 * shop that {@link checkableListedQuery} allows. Null for anything else,
 * including a card that is not this diver's.
 */
export async function listedCardForAgencyCheck(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    certificationId: string;
    cardType: AgencyListedCardType;
  },
): Promise<{
  query: AgencyCheckQuery;
  kind: AgencyListedKind;
  /** The card's number, and the birth date the shop holds, whichever the lookup typed. */
  identity: { birthDate: string | null; cardNumber: string };
} | null> {
  const person = {
    fullName: peopleWithRemoved.fullName,
    dateOfBirth: peopleWithRemoved.dateOfBirth,
    padiChecksEnabled: shops.padiChecksEnabled,
  };
  const live = and(
    eq(peopleWithRemoved.shopId, input.shopId),
    isNull(peopleWithRemoved.anonymizedAt),
  );
  let row: (ListedCardRow & { kind: AgencyListedKind }) | undefined;
  if (input.cardType === "nitrox") {
    [row] = (
      await db
        .select({
          agency: cards.agency,
          identifier: cards.identifier,
          status: cards.status,
          selfDeclaredAt: cards.selfDeclaredAt,
          issuedByShopAt: cards.issuedByShopAt,
          listedFromCertificationId: cards.listedFromCertificationId,
          importedAt: cards.importedAt,
          reviewedAt: cards.reviewedAt,
          ...person,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, cards.personId))
        .innerJoin(shops, eq(shops.id, cards.shopId))
        .where(
          and(
            eq(cards.id, input.certificationId),
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "nitrox"),
            eq(cards.personId, input.personId),
            isNull(cards.deletedAt),
            isNull(peopleWithRemoved.deletedAt),
            live,
          ),
        )
        .limit(1)
    ).map((found) => ({ ...found, kind: "nitrox" as const }));
  } else {
    [row] = (
      await db
        .select({
          agency: cards.agency,
          specialty: specialtyCardSpecialty,
          identifier: cards.identifier,
          status: cards.status,
          selfDeclaredAt: cards.selfDeclaredAt,
          issuedByShopAt: cards.issuedByShopAt,
          listedFromCertificationId: cards.listedFromCertificationId,
          importedAt: cards.importedAt,
          reviewedAt: cards.reviewedAt,
          ...person,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, cards.personId))
        .innerJoin(shops, eq(shops.id, cards.shopId))
        .where(
          and(
            eq(cards.id, input.certificationId),
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "specialty"),
            eq(cards.personId, input.personId),
            isNull(cards.deletedAt),
            isNull(peopleWithRemoved.deletedAt),
            live,
          ),
        )
        .limit(1)
    ).map(({ specialty, ...found }) => ({ ...found, kind: specialty }));
  }
  if (!row) return null;
  const checkable = checkableListedQuery(row);
  if (!checkable) return null;
  return {
    query: checkable.query,
    kind: row.kind,
    identity: {
      birthDate:
        checkable.query.birthDate ??
        (row.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(row.dateOfBirth) ? row.dateOfBirth : null),
      cardNumber: checkable.cardNumber,
    },
  };
}

/**
 * **Keep what a judged check came to on the card** (extension-certs-12): a
 * verdict short of a match, when, and who ran it; a match clears them. Only
 * the card on this diver at this shop. A code, never the page's words.
 */
export async function recordAgencyCheckVerdict(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    certificationId: string;
    verdict: AgencyCheckVerdict["verdict"];
    byPersonId: string;
  },
): Promise<void> {
  const kept = input.verdict === "match" ? null : input.verdict;
  await db
    .update(cards)
    .set({
      agencyCheckVerdict: kept,
      agencyCheckVerdictAt: kept ? nowDate() : null,
      agencyCheckVerdictByPersonId: kept ? input.byPersonId : null,
    })
    .where(
      and(
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        eq(cards.personId, input.personId),
      ),
    );
}

/** The staffer who ran a card's last check, read beside the card. */
const checker = alias(includingRemoved(peopleWithRemoved), "agency_checker");

/** The columns {@link agencyCheckLast} reads, for a select joined to {@link checker}. */
const lastCheckColumns = {
  agencyCheckVerdict: cards.agencyCheckVerdict,
  agencyCheckVerdictAt: cards.agencyCheckVerdictAt,
  agencyCheckVerdictByName: checker.fullName,
};

/** Join the staffer who ran the card's last check. */
const checkerJoin = and(
  eq(checker.id, cards.agencyCheckVerdictByPersonId),
  eq(checker.shopId, cards.shopId),
  // An erased staffer is nobody's name.
  isNull(checker.anonymizedAt),
);

function readCheckableLevelCards(db: AppDb, shopId: string, personIds: string[]) {
  return db
    .select({
      certificationId: cards.id,
      personId: cards.personId,
      agency: cards.agency,
      level: levelCardLevel,
      identifier: cards.identifier,
      status: cards.status,
      selfDeclaredAt: cards.selfDeclaredAt,
      importedAt: cards.importedAt,
      reviewedAt: cards.reviewedAt,
      fullName: peopleWithRemoved.fullName,
      dateOfBirth: peopleWithRemoved.dateOfBirth,
      padiChecksEnabled: shops.padiChecksEnabled,
      ...lastCheckColumns,
    })
    .from(cards)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, cards.personId))
    .innerJoin(shops, eq(shops.id, cards.shopId))
    .leftJoin(checker, checkerJoin)
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.kind, "level"),
        inArray(cards.personId, personIds),
        eq(peopleWithRemoved.shopId, shopId),
        isNull(cards.deletedAt),
        isNull(peopleWithRemoved.deletedAt),
        isNull(peopleWithRemoved.anonymizedAt),
        // Narrowed again by `checkableQuery`; this only keeps settled cards out of the read.
        or(eq(cards.status, "pending"), isNotNull(cards.importedAt)),
      ),
    )
    .orderBy(asc(cards.createdAt), asc(cards.agency), asc(cards.level), asc(cards.id));
}

function checkableListedReads(db: AppDb, shopId: string, personIds: string[]) {
  // The nitrox and specialty cards, narrowed by the same rule the action
  // judges them by (`checkableListedQuery`).
  const person = {
    fullName: peopleWithRemoved.fullName,
    dateOfBirth: peopleWithRemoved.dateOfBirth,
    padiChecksEnabled: shops.padiChecksEnabled,
    ...lastCheckColumns,
    ...lastCheckColumns,
  };
  return [
    () =>
      db
        .select({
          certificationId: cards.id,
          personId: cards.personId,
          agency: cards.agency,
          identifier: cards.identifier,
          status: cards.status,
          selfDeclaredAt: cards.selfDeclaredAt,
          issuedByShopAt: cards.issuedByShopAt,
          listedFromCertificationId: cards.listedFromCertificationId,
          importedAt: cards.importedAt,
          reviewedAt: cards.reviewedAt,
          ...person,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, cards.personId))
        .innerJoin(shops, eq(shops.id, cards.shopId))
        .leftJoin(checker, checkerJoin)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "nitrox"),
            inArray(cards.personId, personIds),
            eq(peopleWithRemoved.shopId, shopId),
            isNull(cards.deletedAt),
            isNull(peopleWithRemoved.deletedAt),
            isNull(peopleWithRemoved.anonymizedAt),
            or(eq(cards.status, "pending"), isNotNull(cards.importedAt)),
          ),
        )
        .orderBy(asc(cards.createdAt), asc(cards.agency), asc(cards.id)),
    () =>
      db
        .select({
          certificationId: cards.id,
          personId: cards.personId,
          agency: cards.agency,
          specialty: specialtyCardSpecialty,
          identifier: cards.identifier,
          status: cards.status,
          selfDeclaredAt: cards.selfDeclaredAt,
          issuedByShopAt: cards.issuedByShopAt,
          listedFromCertificationId: cards.listedFromCertificationId,
          importedAt: cards.importedAt,
          reviewedAt: cards.reviewedAt,
          ...person,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, cards.personId))
        .innerJoin(shops, eq(shops.id, cards.shopId))
        .leftJoin(checker, checkerJoin)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "specialty"),
            inArray(cards.personId, personIds),
            eq(peopleWithRemoved.shopId, shopId),
            isNull(cards.deletedAt),
            isNull(peopleWithRemoved.deletedAt),
            isNull(peopleWithRemoved.anonymizedAt),
            or(eq(cards.status, "pending"), isNotNull(cards.importedAt)),
          ),
        )
        .orderBy(asc(cards.createdAt), asc(cards.agency), asc(cards.specialty), asc(cards.id)),
  ] as const;
}

/**
 * **Every card these divers hold that the extension could check**, keyed by
 * diver, oldest card first: the cards a departure's Trip page and the Today
 * list offer to check, and the N of a departure's "Check all N". The same rule
 * as {@link certificationForAgencyCheck}, so nothing is offered that the
 * action would refuse. A diver with none is absent.
 */
export async function listAgencyCheckableCards(
  db: AppDb,
  input: {
    shopId: string;
    personIds: readonly string[];
    /**
     * Also the divers' pending nitrox and specialty cards, after
     * their level cards. Off for Today's "certification pending" row, which
     * names a level card.
     */
    includeListedCards?: boolean;
  },
): Promise<Map<string, AgencyCheckableCard[]>> {
  const byPerson = new Map<string, AgencyCheckableCard[]>();
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) return byPerson;
  const add = (card: AgencyCheckableCard) => {
    const list = byPerson.get(card.personId) ?? [];
    list.push(card);
    byPerson.set(card.personId, list);
  };
  const readLevel = () => readCheckableLevelCards(db, input.shopId, personIds);
  const readListed = checkableListedReads(db, input.shopId, personIds);
  // One wave: the level cards and, when asked for, the other two kinds, so a
  // departure's roster waits for the slowest of them and no longer.
  const [rows, nitroxRows, specialtyRows] = input.includeListedCards
    ? await queryAll(db, [readLevel, ...readListed])
    : ([await readLevel(), [], []] as const);
  for (const row of rows) {
    const query = checkableQuery(row);
    if (!query) continue;
    add({
      certificationId: row.certificationId,
      personId: row.personId,
      fullName: row.fullName,
      agency: query.agency,
      query,
      lastCheck: agencyCheckLast(row),
    });
  }
  for (const row of nitroxRows) {
    const checkable = checkableListedQuery(row);
    if (!checkable) continue;
    add({
      certificationId: row.certificationId,
      cardType: "nitrox",
      kind: "nitrox",
      personId: row.personId,
      fullName: row.fullName,
      agency: checkable.query.agency,
      query: checkable.query,
      lastCheck: agencyCheckLast(row),
    });
  }
  for (const { specialty, ...row } of specialtyRows) {
    const checkable = checkableListedQuery(row);
    if (!checkable) continue;
    add({
      certificationId: row.certificationId,
      cardType: "specialty",
      kind: specialty,
      personId: row.personId,
      fullName: row.fullName,
      agency: checkable.query.agency,
      query: checkable.query,
      lastCheck: agencyCheckLast(row),
    });
  }
  return byPerson;
}

/**
 * The nitrox and specialty kinds this diver has on file at this shop, in any
 * state and from any agency: what the agency's page is never asked to offer
 * again. A deleted card is not on file, and nor is an unsighted nitrox
 * self-declaration: the diver's tick on a join form names no agency and no
 * number, so the card the page lists replaces it (`addAgencyListedCards`).
 */
export async function agencyListedKindsHeld(
  db: DbExecutor,
  input: { shopId: string; personId: string },
): Promise<Set<AgencyListedKind>> {
  const [specialties, nitrox] = await queryAll(db, [
    () =>
      db
        .select({ specialty: specialtyCardSpecialty })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "specialty"),
            eq(cards.personId, input.personId),
            isNull(cards.deletedAt),
          ),
        ),
    () =>
      db
        .select({ id: cards.id })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "nitrox"),
            eq(cards.personId, input.personId),
            isNull(cards.deletedAt),
            // The diver's own unsighted "nitrox certified?" is a claim, not a
            // card: the agency's page may answer it (D6).
            or(isNull(cards.selfDeclaredAt), ne(cards.status, "pending")),
          ),
        )
        .limit(1),
  ]);
  const held = new Set<AgencyListedKind>(specialties.map((row) => row.specialty));
  if (nitrox.length > 0) held.add("nitrox");
  return held;
}

/**
 * **The card an agency check just matched, read again to offer the page's
 * other cards** (layer 3). A live level card on this live diver at this shop
 * that an agency check certified (`agencyCheckedAt`), with the lookup and the
 * identity the judge reads it by, the number the shop holds for the diver at
 * that agency, and the kinds already on file. Null for anything else: a card
 * certified by hand, another diver's, another shop's, or one the check's Undo
 * took back.
 */
export async function certificationForAgencyOffer(
  db: AppDb,
  input: { shopId: string; personId: string; certificationId: string },
): Promise<{
  query: AgencyCheckQuery;
  level: Certification["level"];
  identity: { birthDate: string | null; cardNumber: string | null };
  /** The agency's number for this diver, as the matched card holds it. */
  identifier: string;
  held: Set<AgencyListedKind>;
} | null> {
  const [row] = await db
    .select({
      agency: cards.agency,
      level: levelCardLevel,
      identifier: cards.identifier,
      fullName: people.fullName,
      dateOfBirth: people.dateOfBirth,
      padiChecksEnabled: shops.padiChecksEnabled,
    })
    .from(cards)
    .innerJoin(people, eq(people.id, cards.personId))
    .innerJoin(shops, eq(shops.id, cards.shopId))
    .where(
      and(
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        eq(cards.kind, "level"),
        eq(cards.personId, input.personId),
        eq(cards.status, "verified"),
        isNotNull(cards.agencyCheckedAt),
        eq(people.shopId, input.shopId),
        isNull(cards.deletedAt),
        isNull(people.anonymizedAt),
      ),
    )
    .limit(1);
  const identifier = row?.identifier?.trim();
  if (!row || !identifier || !isAgencyCheckableLevel(row.level)) return null;
  if (!agencyCheckOffered(row.agency, row)) return null;
  const query = agencyCheckQuery(row);
  if (!query) return null;
  return {
    query,
    level: row.level,
    identity: {
      birthDate:
        row.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(row.dateOfBirth) ? row.dateOfBirth : null,
      cardNumber: identifier,
    },
    identifier,
    held: await agencyListedKindsHeld(db, input),
  };
}

/**
 * **File the cards an agency's page listed, as pending with its words**
 * (layer 3). Never verified: a nitrox card authorizes a fill and a specialty
 * opens a site, so each waits for a staffer's confirm, which keeps the
 * agency's words as its review note. Each row is stamped with the level card
 * whose check listed it (`listedFromCertificationId`): that stamp is what says
 * the note is the agency's words, and what the check's Undo takes back.
 *
 * The number: where the agency numbers the diver, the one the shop already
 * holds for them (the confirm is the ordinary one tap); where it numbers each
 * card, the one printed on the card's own line, or none, and the confirm is
 * the card sighting.
 *
 * The caller has already judged the page; this writes, and re-reads the two
 * things the page cannot vouch for, under the diver's lock: that the level
 * card is still certified by an agency check (an Undo between the offer and
 * the tick leaves nothing to file), and what is on file. It writes all of them
 * or none: a kind that is on file by now (another tab, another staffer) or a
 * number already on another card refuses the lot. A nitrox card retires the
 * diver's own unsighted nitrox claim, as any card the shop holds outranks it.
 */
export async function addAgencyListedCards(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    /** The level card the check certified, whose page listed these. */
    certificationId: string;
    /** The staffer who ticked them: the one who retires a claim they replace. */
    filedByPersonId: string;
    cards: readonly {
      kind: AgencyListedKind;
      evidence: string;
      cardNumber: string | null;
    }[];
  },
): Promise<{ ok: true; added: AgencyListedKind[] } | { ok: false }> {
  if (input.cards.length === 0) return { ok: false };
  try {
    return await db.transaction(async (tx) => {
      // Lock the diver so two posts of the same offer serialize.
      const [person] = await tx
        .select({ id: peopleWithRemoved.id })
        .from(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.id, input.personId),
            eq(peopleWithRemoved.shopId, input.shopId),
            isNull(peopleWithRemoved.deletedAt),
            isNull(peopleWithRemoved.anonymizedAt),
          ),
        )
        .for("no key update")
        .limit(1);
      if (!person) return { ok: false } as const;
      // The level card, read again under a share lock so the check's Undo
      // (which updates it) waits for this to commit, or this sees it undone.
      const [matched] = await tx
        .select({ agency: cards.agency, identifier: cards.identifier })
        .from(cards)
        .where(
          and(
            eq(cards.id, input.certificationId),
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "level"),
            eq(cards.personId, input.personId),
            eq(cards.status, "verified"),
            isNotNull(cards.agencyCheckedAt),
            isNull(cards.deletedAt),
          ),
        )
        .for("share")
        .limit(1);
      const identifier = matched?.identifier?.trim();
      if (!matched || !identifier || !isCheckableAgency(matched.agency)) {
        return { ok: false } as const;
      }
      const held = await agencyListedKindsHeld(tx, input);
      if (input.cards.some((card) => held.has(card.kind))) return { ok: false } as const;
      const numbersTheDiver = AGENCY_CHECKS[matched.agency].numbersTheDiver;
      if (input.cards.some((card) => card.kind === "nitrox")) {
        await tx
          .update(cards)
          .set({
            deletedAt: nowDate(),
            deletedByPersonId: input.filedByPersonId,
            // Replaced by the agency's listing: never a card's Undo.
            deletionKind: "system",
          })
          .where(
            and(
              eq(cards.shopId, input.shopId),
              eq(cards.kind, "nitrox"),
              eq(cards.personId, input.personId),
              isNotNull(cards.selfDeclaredAt),
              eq(cards.status, "pending"),
              isNull(cards.deletedAt),
            ),
          );
      }
      for (const card of input.cards) {
        const values = {
          shopId: input.shopId,
          personId: input.personId,
          agency: matched.agency,
          identifier: numbersTheDiver ? identifier : card.cardNumber,
          status: "pending" as const,
          reviewNote: card.evidence,
          listedFromCertificationId: input.certificationId,
        };
        if (card.kind === "nitrox") {
          await tx.insert(cards).values({ ...values, kind: "nitrox" });
        } else {
          await tx.insert(cards).values({ ...values, kind: "specialty", specialty: card.kind });
        }
      }
      return { ok: true, added: input.cards.map((card) => card.kind) } as const;
    });
  } catch (error) {
    if (
      violatesUniqueIndex(
        error,
        CARD_RULES.nitrox.liveNumberIndex,
        CARD_RULES.specialty.liveNumberIndex,
      )
    )
      return { ok: false };
    throw error;
  }
}

/**
 * The agency check's Undo for a nitrox or specialty card: only a review a
 * check made, on this diver at this shop, locked for the reversal.
 */
async function undoListedCardCheck(
  tx: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    certificationId: string;
    cardType: AgencyListedCardType;
  },
): Promise<{ ok: true; archived: number } | { ok: false }> {
  const [card] = await tx
    .select({ id: cards.id, reviewedAt: cards.reviewedAt })
    .from(cards)
    .where(
      and(
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        eq(cards.kind, input.cardType),
        eq(cards.personId, input.personId),
        isNotNull(cards.agencyCheckedAt),
        isNull(cards.deletedAt),
      ),
    )
    .for("update")
    .limit(1);
  if (!card?.reviewedAt) return { ok: false };
  const undone = await reverseCardReview(tx, {
    kind: input.cardType,
    shopId: input.shopId,
    certificationId: input.certificationId,
    // The row is locked and was just read: this Undo reverses the review it
    // finds, which is an agency check's by the filter above.
    reviewedAt: card.reviewedAt,
    reversingAgencyCheck: true,
  });
  return undone.ok ? { ok: true, archived: 0 } : { ok: false };
}

/**
 * **The agency check's own Undo** (H-20261008-cert-check-extension): the level card's review goes back,
 * and so do the cards its page listed that are still pending (layer 3, D1).
 * A listed card a staffer has since certified is theirs and stays. One
 * transaction, so a tick posted meanwhile either lands first and is archived
 * here, or finds the card undone and files nothing (`addAgencyListedCards`).
 *
 * Only a review a check made, on this diver at this shop: never a sighting or
 * a one-tap review, which have their own Undo.
 */
export async function undoAgencyCheck(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    certificationId: string;
    undoneByPersonId: string;
    /** The card's kind; the level ladder when absent. */
    cardType?: AgencyListedCardType;
  },
): Promise<{ ok: true; archived: number } | { ok: false }> {
  const outcome = await db.transaction(async (tx) => {
    // A nitrox or specialty card: the same Undo, on its own
    // kind. It lists no cards of its own, so there is nothing else to take back.
    if (input.cardType) return undoListedCardCheck(tx, { ...input, cardType: input.cardType });
    const [card] = await tx
      .select({ id: cards.id, reviewedAt: cards.reviewedAt })
      .from(cards)
      .where(
        and(
          eq(cards.id, input.certificationId),
          eq(cards.shopId, input.shopId),
          eq(cards.kind, "level"),
          eq(cards.personId, input.personId),
          isNotNull(cards.agencyCheckedAt),
          isNull(cards.deletedAt),
        ),
      )
      .for("update")
      .limit(1);
    if (!card?.reviewedAt) return { ok: false } as const;
    const undone = await reverseCardReview(tx, {
      kind: "level",
      shopId: input.shopId,
      certificationId: input.certificationId,
      // The row is locked and was just read: this Undo reverses the review it
      // finds, which is an agency check's by the filter above.
      reviewedAt: card.reviewedAt,
      reversingAgencyCheck: true,
    });
    if (!undone.ok) return { ok: false } as const;
    const archive = {
      deletedAt: nowDate(),
      deletedByPersonId: input.undoneByPersonId,
      // Archived with the check it came from: never a card's Undo.
      deletionKind: "system" as const,
    };
    // The nitrox and specialty cards its page listed; never a level card.
    const archived = await tx
      .update(cards)
      .set(archive)
      .where(
        and(
          eq(cards.shopId, input.shopId),
          inArray(cards.kind, ["nitrox", "specialty"]),
          eq(cards.listedFromCertificationId, input.certificationId),
          eq(cards.status, "pending"),
          isNull(cards.deletedAt),
        ),
      )
      .returning({ id: cards.id });
    return { ok: true, archived: archived.length } as const;
  });
  // After the commit, so a device that re-reads sees the review gone
  if (outcome.ok) await publishManifestEventsForPerson(db, input.shopId, input.personId);
  return outcome;
}
