import { ilike, or, type SQL, sql } from "drizzle-orm";
import type { people, peopleWithRemoved } from "@/db/schema";
import { MIN_PHONE_SEARCH_DIGITS, phoneDigits } from "@/lib/people/person-fields";
import { containsPattern } from "@/lib/platform/like-pattern";

/**
 * Literal, case-insensitive substring search across name, email and phone; the name is
 * also accent-blind ({@link personNameMatch}).
 * For phone needles at least {@link MIN_PHONE_SEARCH_DIGITS} digits long, match
 * both the raw stored value and its digits-only form. The raw arm preserves
 * extensions and other free text in `people.phone`; unanchored matching also
 * lets a local number find an E.164 value without a country code.
 *
 * Keep the digits SQL expression identical to the expression index in
 * `src/db/schema/core.ts` (`people_phone_digits_trgm_idx`); the source check in
 * `src/db/platform/search-indexes.test.ts` enforces that coupling. Shorter phone needles
 * use only the raw match because they cannot use a trigram index and are too
 * broad to return useful phone results.
 *
 * This predicate adds no tenant, role or live-row scope. Every caller must
 * supply the scope appropriate to its surface. In particular, the command
 * palette scopes to the shop and live people but has no person-role filter, so
 * it can surface a colleague's stored phone within that tenant.
 */
export function personSearchMatch(
  person: typeof people | typeof peopleWithRemoved,
  rawQuery: string,
): SQL | undefined {
  const query = rawQuery.trim();
  if (!query) return undefined;
  const like = containsPattern(query);
  const digits = phoneDigits(query);
  const phoneMatch =
    digits.length >= MIN_PHONE_SEARCH_DIGITS
      ? or(
          ilike(person.phone, like),
          sql`regexp_replace(coalesce(${person.phone}, ''), '[^0-9]', '', 'g') like ${`%${digits}%`}`,
        )
      : ilike(person.phone, like);
  return or(personNameLike(person, like), ilike(person.email, like), phoneMatch);
}

/**
 * Case- and accent-blind substring match on a person's name: "jose" finds José and "munoz"
 * finds Muñoz, whichever side carries the accent. The expression must stay identical to
 * `people_full_name_trgm_idx` in `src/db/schema/core.ts` (`src/db/platform/search-indexes.test.ts`
 * holds the two together), or Postgres scans every person on each keystroke.
 */
export function personNameMatch(
  person: typeof people | typeof peopleWithRemoved,
  rawQuery: string,
): SQL {
  return personNameLike(person, containsPattern(rawQuery.trim()));
}

function personNameLike(person: typeof people | typeof peopleWithRemoved, like: string): SQL {
  return sql`immutable_unaccent(${person.fullName}) ilike immutable_unaccent(${like})`;
}
