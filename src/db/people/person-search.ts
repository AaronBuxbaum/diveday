import { and, eq, ilike, or, type SQL, sql } from "drizzle-orm";
import { accentBlind, digitsOnly, type people, type peopleWithRemoved } from "@/db/schema";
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
 * The digits expression is the index's own (`digitsOnly`). Shorter phone needles
 * use only the raw match because they cannot use a trigram index and are too
 * broad to return useful phone results.
 */
export function personSearchMatch(
  person: typeof people | typeof peopleWithRemoved,
  search: { shopId: string; query: string },
): SQL | undefined {
  const query = search.query.trim();
  if (!query) return undefined;
  const like = containsPattern(query);
  const digits = phoneDigits(query);
  const phoneMatch =
    digits.length >= MIN_PHONE_SEARCH_DIGITS
      ? or(ilike(person.phone, like), sql`${digitsOnly(person.phone)} like ${`%${digits}%`}`)
      : ilike(person.phone, like);
  return and(
    eq(person.shopId, search.shopId),
    or(personNameLike(person, like), ilike(person.email, like), phoneMatch),
  );
}

/**
 * Case- and accent-blind substring match on a person's name: "jose" finds José and "munoz"
 * finds Muñoz, whichever side carries the accent. The expression is the index's own
 * (`accentBlind`), so Postgres never scans every person on each keystroke.
 */
export function personNameMatch(
  person: typeof people | typeof peopleWithRemoved,
  rawQuery: string,
): SQL {
  return personNameLike(person, containsPattern(rawQuery.trim()));
}

function personNameLike(person: typeof people | typeof peopleWithRemoved, like: string): SQL {
  return sql`${accentBlind(person.fullName)} ilike ${accentBlind(like)}`;
}
