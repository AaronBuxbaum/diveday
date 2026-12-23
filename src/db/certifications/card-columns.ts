import { sql } from "drizzle-orm";
import { z } from "zod";
import { asJson, asOneOf } from "@/db/platform/sql-values";
import { bookings, cards, diveSpecialty } from "@/db/schema";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";

/**
 * **`cards.level` and `cards.specialty` typed for a query that already filters
 * the kind**. Both columns are nullable on the ledger because a
 * card carries one or neither, and `cards_kind_shape` makes `level` non-null on
 * every `kind = 'level'` row and `specialty` non-null on every `kind =
 * 'specialty'` row. A projection that reads them under that filter selects
 * these instead of casting each row: use them **only** beside the matching
 * `eq(cards.kind, …)`, never in a query that reads every kind.
 */
export const levelCardLevel = sql`${cards.level}`.mapWith(asOneOf(CERTIFICATION_LEVELS));

/** `cards.specialty` for a query filtered to `kind = 'specialty'`; see {@link levelCardLevel}. */
export const specialtyCardSpecialty = sql`${cards.specialty}`.mapWith(
  asOneOf(diveSpecialty.enumValues),
);

const asLevelCards = asJson(
  z.array(z.object({ agency: z.string(), juniorStatus: z.enum(["junior", "full"]).nullable() })),
);

export const verifiedLevelCardsOfSeat =
  sql`coalesce((select json_agg(json_build_object('agency', ${cards.agency}, 'juniorStatus', ${cards.juniorStatus})) from ${cards} where ${cards.shopId} = ${bookings.shopId} and ${cards.personId} = ${bookings.personId} and ${cards.kind} = 'level' and ${cards.status} = 'verified' and ${cards.deletedAt} is null), '[]'::json)`.mapWith(
    asLevelCards,
  );
