import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { levelCardLevel, specialtyCardSpecialty } from "@/db/certifications/card-columns";
import type { DbExecutor } from "@/db/client";
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import {
  type Card,
  type Certification,
  cards,
  includingDeleted,
  peopleWithRemoved,
  type SpecialtyCertification,
  tripsWithDeleted,
} from "@/db/schema/index";
import { agencyCheckOffered } from "@/lib/certifications/agency-check";
import { CARD_KINDS, type CardKind } from "@/lib/certifications/card-kinds";
import {
  isProcessingAgency,
  type ProcessingQuery,
} from "@/lib/certifications/cert-check-extension";
import { lastDayOfDeparture } from "@/lib/crew-and-boats/crew-roles";
import { everyMember } from "@/lib/platform/every-member";
import { isOneOf } from "@/lib/platform/is-one-of";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { DAY_MS } from "@/lib/time/clock";

/**
 * **"Processed with PADI"**: whether the shop has told the agency about a card it issued. It records the shop's own act and
 * issues nothing; the agency sends its own card. Every card the shop issues
 * can carry it: a level card, an Enriched Air card and a specialty card, each
 * a `cards` row of its kind, with the same two columns and the one
 * `cards_processed_only_when_issued` check (dive-domain review F4).
 */
const KINDS_BY_PRECEDENCE = everyMember<CardKind>()(["level", "nitrox", "specialty"]);

export function isCardKind(value: unknown): value is CardKind {
  return isOneOf(CARD_KINDS, value);
}

/** What the card certifies, as codes for its line on the list. */
export type CardWhat =
  | { kind: "level"; level: Certification["level"] }
  | { kind: "nitrox" }
  | { kind: "specialty"; specialty: SpecialtyCertification["specialty"] };

export type IssuedCard = {
  kind: CardKind;
  certificationId: string;
  agency: Card["agency"];
  issuedAt: Date;
  processedAt: Date | null;
};

export type SessionIssuedCard = IssuedCard & { sessionEndsAt: Date };

export type RosterIssuedCard = SessionIssuedCard & { processing: ProcessingQuery | null };

function lastCourseDayOrEarlierTap(card: SessionIssuedCard, timezone: string) {
  const tappedOn = calendarDateInTimezone(card.issuedAt, timezone);
  const lastDay = lastDayOfDeparture(card.sessionEndsAt, timezone);
  return tappedOn < lastDay ? tappedOn : lastDay;
}

/** Every word of the name goes across, since this becomes the agency's record; the staffer corrects the split. */
export function processingQuery(
  card: SessionIssuedCard,
  student: { fullName: string; dateOfBirth: string | null; email: string | null },
  shop: { padiChecksEnabled: boolean; timezone: string },
): ProcessingQuery | null {
  if (!isProcessingAgency(card.agency) || card.processedAt) return null;
  if (!agencyCheckOffered(card.agency, shop)) return null;
  const [firstName, ...rest] = student.fullName.trim().split(/\s+/);
  if (!firstName) return null;
  return {
    agency: card.agency,
    firstName,
    lastName: rest.join(" "),
    birthDate: student.dateOfBirth,
    email: student.email?.trim() || null,
    certifiedOn: card.agency === "padi" ? lastCourseDayOrEarlierTap(card, shop.timezone) : null,
  };
}

/**
 * The live cards this session issued, by the person who earned each. A
 * session issues its course's one kind of card, so one card per person; the
 * level card wins if a person somehow holds two.
 */
export async function issuedCardsForTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<Map<string, SessionIssuedCard>> {
  const rows = await db
    .select({
      kind: cards.kind,
      personId: cards.personId,
      certificationId: cards.id,
      agency: cards.agency,
      issuedAt: cards.issuedByShopAt,
      processedAt: cards.processedWithAgencyAt,
      sessionEndsAt: tripsWithDeleted.endsAt,
    })
    .from(cards)
    .innerJoin(includingDeleted(tripsWithDeleted), sessionJoin(shopId))
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.issuedFromTripId, tripId),
        isNotNull(cards.issuedByShopAt),
        isNull(cards.deletedAt),
      ),
    )
    .orderBy(...unshownOrder(asc(cards.createdAt), asc(cards.id)));
  const byPerson = new Map<string, SessionIssuedCard>();
  for (const kind of KINDS_BY_PRECEDENCE) {
    for (const row of rows) {
      if (row.kind !== kind || !row.issuedAt || byPerson.has(row.personId)) continue;
      byPerson.set(row.personId, {
        kind,
        certificationId: row.certificationId,
        agency: row.agency,
        issuedAt: row.issuedAt,
        processedAt: row.processedAt,
        sessionEndsAt: row.sessionEndsAt,
      });
    }
  }
  return byPerson;
}

/**
 * Tick a shop-issued card processed with its agency, or take the tick back.
 * Any staff member may; the stamp names who. False when the card is not this
 * shop's, not one it issued, or removed.
 */
export async function setCardProcessed(
  db: DbExecutor,
  input: {
    shopId: string;
    kind: CardKind;
    certificationId: string;
    actorPersonId: string;
    processed: boolean;
    now: Date;
    /** From a session's roster: only a card that session issued. */
    tripId?: string;
  },
): Promise<boolean> {
  const updated = await db
    .update(cards)
    .set(
      input.processed
        ? { processedWithAgencyAt: input.now, processedByPersonId: input.actorPersonId }
        : { processedWithAgencyAt: null, processedByPersonId: null },
    )
    .where(
      and(
        eq(cards.id, input.certificationId),
        eq(cards.shopId, input.shopId),
        // The id came from a form: it is not proof of which kind it names.
        eq(cards.kind, input.kind),
        isNotNull(cards.issuedByShopAt),
        isNull(cards.deletedAt),
        input.tripId ? eq(cards.issuedFromTripId, input.tripId) : undefined,
      ),
    )
    .returning({ id: cards.id });
  return updated.length > 0;
}

/** A card waiting longer than this is called out on the list, never dropped from it. */
const CARD_TO_PROCESS_LATE_DAYS = 30;

export type CardToProcess = IssuedCard & {
  what: CardWhat;
  personId: string;
  fullName: string;
  courseId: string | null;
};

/** The person and session joins every list query shares, each naming the shop (security N7). */
function waitingOn(kind: CardKind, shopId: string) {
  return and(
    eq(cards.shopId, shopId),
    eq(cards.kind, kind),
    isNotNull(cards.issuedByShopAt),
    isNull(cards.processedWithAgencyAt),
    isNull(cards.deletedAt),
    isNull(peopleWithRemoved.anonymizedAt),
  );
}

const personJoin = (shopId: string) =>
  and(eq(peopleWithRemoved.id, cards.personId), eq(peopleWithRemoved.shopId, shopId));
const sessionJoin = (shopId: string) =>
  and(eq(tripsWithDeleted.id, cards.issuedFromTripId), eq(tripsWithDeleted.shopId, shopId));

/**
 * Every card the shop issued and has not marked processed, of every kind and
 * however old, oldest first: the instructor's list of students still to submit
 * to their agency. There is no lookback: a card gets more urgent with age, so
 * an old one is called out (`CARD_TO_PROCESS_LATE_DAYS`), never dropped
 * (dive-domain review F5).
 */
export async function listCardsToProcess(db: DbExecutor, shopId: string): Promise<CardToProcess[]> {
  const [levelRows, nitroxRows, specialtyRows] = await queryAll(db, [
    () =>
      db
        .select({
          certificationId: cards.id,
          agency: cards.agency,
          issuedAt: cards.issuedByShopAt,
          level: levelCardLevel,
          personId: peopleWithRemoved.id,
          fullName: peopleWithRemoved.fullName,
          courseId: tripsWithDeleted.courseId,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, personJoin(shopId))
        .leftJoin(includingDeleted(tripsWithDeleted), sessionJoin(shopId))
        .where(and(waitingOn("level", shopId), isNull(peopleWithRemoved.deletedAt))),
    () =>
      db
        .select({
          certificationId: cards.id,
          agency: cards.agency,
          issuedAt: cards.issuedByShopAt,
          personId: peopleWithRemoved.id,
          fullName: peopleWithRemoved.fullName,
          courseId: tripsWithDeleted.courseId,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, personJoin(shopId))
        .leftJoin(includingDeleted(tripsWithDeleted), sessionJoin(shopId))
        .where(and(waitingOn("nitrox", shopId), isNull(peopleWithRemoved.deletedAt))),
    () =>
      db
        .select({
          certificationId: cards.id,
          agency: cards.agency,
          issuedAt: cards.issuedByShopAt,
          specialty: specialtyCardSpecialty,
          personId: peopleWithRemoved.id,
          fullName: peopleWithRemoved.fullName,
          courseId: tripsWithDeleted.courseId,
        })
        .from(cards)
        .innerJoin(peopleWithRemoved, personJoin(shopId))
        .leftJoin(includingDeleted(tripsWithDeleted), sessionJoin(shopId))
        .where(and(waitingOn("specialty", shopId), isNull(peopleWithRemoved.deletedAt))),
  ]);
  const list: CardToProcess[] = [];
  const add = (
    row: {
      certificationId: string;
      agency: IssuedCard["agency"];
      issuedAt: Date | null;
      personId: string;
      fullName: string;
      courseId: string | null;
    },
    kind: CardKind,
    what: CardWhat,
  ) => {
    if (!row.issuedAt) return;
    list.push({
      kind,
      what,
      certificationId: row.certificationId,
      agency: row.agency,
      issuedAt: row.issuedAt,
      processedAt: null,
      personId: row.personId,
      fullName: row.fullName,
      courseId: row.courseId,
    });
  };
  for (const row of levelRows) add(row, "level", { kind: "level", level: row.level });
  for (const row of nitroxRows) add(row, "nitrox", { kind: "nitrox" });
  for (const row of specialtyRows) {
    add(row, "specialty", { kind: "specialty", specialty: row.specialty });
  }
  // Oldest first; a tie keeps the order stable by name, then id.
  return list.sort(
    (a, b) =>
      a.issuedAt.getTime() - b.issuedAt.getTime() ||
      (a.fullName < b.fullName ? -1 : a.fullName > b.fullName ? 1 : 0) ||
      (a.certificationId < b.certificationId ? -1 : 1),
  );
}

/** Whether a card has waited past {@link CARD_TO_PROCESS_LATE_DAYS}. */
export function cardIsLate(issuedAt: Date, now: Date): boolean {
  return now.getTime() - issuedAt.getTime() > CARD_TO_PROCESS_LATE_DAYS * DAY_MS;
}

/**
 * A card a diver has on file that nobody has checked against the agency yet:
 * entered by staff or by the diver, `pending`, and so not clearing any gate.
 */
export type CardToValidate = {
  kind: CardKind;
  certificationId: string;
  agency: Card["agency"];
  what: CardWhat;
  personId: string;
  fullName: string;
  /** The number on file, or null for a card entered with none yet. */
  identifier: string | null;
  /** When the card came onto the record. */
  addedAt: Date;
};

/**
 * Every live card in the shop still `pending`, of every kind, oldest first:
 * the list a desk works down to look each one up with its agency and mark it
 * verified on the diver's record. A verified card, a removed card and a
 * removed or erased diver are never listed.
 */
export async function listCardsToValidate(
  db: DbExecutor,
  shopId: string,
): Promise<CardToValidate[]> {
  const rows = await db
    .select({
      kind: cards.kind,
      certificationId: cards.id,
      agency: cards.agency,
      level: cards.level,
      specialty: cards.specialty,
      identifier: cards.identifier,
      addedAt: cards.createdAt,
      personId: peopleWithRemoved.id,
      fullName: peopleWithRemoved.fullName,
    })
    .from(cards)
    .innerJoin(peopleWithRemoved, personJoin(shopId))
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.status, "pending"),
        isNull(cards.deletedAt),
        isNull(peopleWithRemoved.deletedAt),
        isNull(peopleWithRemoved.anonymizedAt),
      ),
    )
    .orderBy(asc(cards.createdAt), asc(peopleWithRemoved.fullName), asc(cards.kind), asc(cards.id));
  return rows.flatMap((row): CardToValidate[] => {
    const what: CardWhat | null =
      row.kind === "level" && row.level
        ? { kind: "level", level: row.level }
        : row.kind === "specialty" && row.specialty
          ? { kind: "specialty", specialty: row.specialty }
          : row.kind === "nitrox"
            ? { kind: "nitrox" }
            : null;
    if (!what) return [];
    return [
      {
        kind: row.kind,
        certificationId: row.certificationId,
        agency: row.agency,
        what,
        personId: row.personId,
        fullName: row.fullName,
        identifier: row.identifier?.trim() || null,
        addedAt: row.addedAt,
      },
    ];
  });
}
