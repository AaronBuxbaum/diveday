import { and, asc, eq, inArray, isNull, max, min } from "drizzle-orm";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { AppDb } from "@/db/client";
import {
  bookings,
  cards,
  people,
  rentalFitProfiles,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import type { SamePersonRecord } from "@/features/people/same-person";

import { matchRestsOnNameAlone } from "@/lib/people/diver-duplicates";

/**
 * The reads behind the desk assists (`gear-text`, `dupes`). Each reads only
 * what its prompt needs, in the session's shop, and nothing medical or from a
 * waiver: the gear note is the diver's own note to the crew about gear, and
 * the duplicate read takes names, contact fragments, birth dates, card levels
 * and visit months.
 */

/** The diver's gear note and the shop's catalog, or null without a note. */
export async function readGearNote(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<{ note: string; rentalItems: string[] } | null> {
  const [row] = await db
    .select({ note: rentalFitProfiles.note, rentalItems: shops.rentalItems })
    .from(rentalFitProfiles)
    .innerJoin(shops, eq(shops.id, rentalFitProfiles.shopId))
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
    .limit(1);
  const note = row?.note?.trim();
  if (!note) return null;
  return { note, rentalItems: (row?.rentalItems as string[] | null) ?? [] };
}

/** `YYYY-MM` of an instant, in UTC: a month is the grain the read needs. */
function month(at: Date | null): string | null {
  return at ? at.toISOString().slice(0, 7) : null;
}

/**
 * The two records of a pair, minimised for the same-person read, or null when
 * either is not a live diver of this shop, or when the pair is one the
 * duplicate check is sure about (an email or a phone agrees): the read is for
 * the pairs it is not sure about.
 */
export async function readUnsurePair(
  db: AppDb,
  { shopId, sourceId, survivorId }: { shopId: string; sourceId: string; survivorId: string },
): Promise<[SamePersonRecord, SamePersonRecord] | null> {
  if (sourceId === survivorId) return null;
  const rows = await db
    .select({
      id: people.id,
      fullName: people.fullName,
      email: people.email,
      phone: people.phone,
      dateOfBirth: people.dateOfBirth,
    })
    .from(people)
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(people.id, [sourceId, survivorId]),
        isNull(people.anonymizedAt),
        isNull(people.mergedIntoPersonId),
      ),
    );
  const source = rows.find((row) => row.id === sourceId);
  const survivor = rows.find((row) => row.id === survivorId);
  if (!source || !survivor || !matchRestsOnNameAlone(source, survivor)) return null;

  const levelCards = await db
    .select({ personId: cards.personId, level: levelCardLevel })
    .from(cards)
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.kind, "level"),
        inArray(cards.personId, [sourceId, survivorId]),
        // A removed card or an unchecked claim is not a level the diver holds.
        isNull(cards.deletedAt),
        eq(cards.status, "verified"),
      ),
    )
    .orderBy(asc(cards.level));
  const visits = await db
    .select({
      personId: bookings.personId,
      first: min(tripsWithDeleted.startsAt),
      last: max(tripsWithDeleted.startsAt),
    })
    .from(bookings)
    .innerJoin(
      tripsWithDeleted,
      and(
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.personId, [sourceId, survivorId]),
        seatNotCancelled,
      ),
    )
    .groupBy(bookings.personId);

  const record = (person: typeof source): SamePersonRecord => {
    const seen = visits.find((visit) => visit.personId === person.id);
    return {
      fullName: person.fullName,
      email: person.email,
      phone: person.phone,
      dateOfBirth: person.dateOfBirth,
      certifications: [
        ...new Set(
          levelCards.filter((card) => card.personId === person.id).map((card) => card.level),
        ),
      ],
      firstSeen: month(seen?.first ?? null),
      lastSeen: month(seen?.last ?? null),
    };
  };
  return [record(source), record(survivor)];
}
