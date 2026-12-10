import { sql } from "drizzle-orm";
import { activityEventsAllAudiences } from "@/db/schema/index";
import type { ScrubContext } from "@/features/records/anonymize/context";
import { log } from "@/lib/platform/log";

/**
 * A name with fewer letters/digits than this is never used as a search handle
 * against the shop's activity log.
 *
 * `personSchema.fullName` requires only two characters, and the sweep below
 * matches the stored name against the names on every `activity_events` row in
 * the shop.
 * At two characters the name is simultaneously the weakest identifier on the
 * record and the most indiscriminate matcher available — erasing a diver named
 * `Al` must not be able to reach into unrelated operational history, and a
 * single-character name would match a bare `x` in "3 x tanks". Below the
 * threshold the booking-scoped and actor-scoped sweeps still run; only the
 * name-scoped one is skipped, which is a stated residual in the ADR rather
 * than a licence to redact the log.
 */
/**
 * What an erased diver's review reply holds afterwards. `review_replies.body`
 * cannot be empty (its check), and the row is deleted as well, so these words
 * are never shown; they only say the original was taken out on purpose.
 */
export const REDACTED_REPLY = "[redacted]";

export const MIN_NAME_MATCH_CHARS = 3;

/** Letters, digits and `_` — what Postgres's `\y` treats as inside a word. */
export const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** POSIX ARE metacharacters, escaped so a name can never act as a pattern. */
export const REGEX_METACHARACTERS = /[\\^$.|?*+()[\]{}]/g;

/**
 * A **word-boundary**, case-insensitive match of the stored name against the
 * names an activity row carries, or `undefined` when the name is too short to
 * be used as a handle at all (see {@link MIN_NAME_MATCH_CHARS}).
 *
 * Why, at length: `docs/engineering/code-notes/features-records-anonymize.md`, "activityMessageNameMatch".
 */
export function activityMessageNameMatch(fullName: string) {
  const pattern = buddyMemberNameMatch(fullName);
  if (!pattern) return undefined;
  return sql`exists (
    select 1 from jsonb_each_text(${activityEventsAllAudiences.params}) as named(key, value)
    where named.value ~* ${pattern}
  )`;
}

/**
 * One handle as a whole-word pattern: escaped, any run of spaces in it matching
 * any run of whitespace ("Dana  Lee", a line break in a pasted note), and
 * anchored with `\y` only where its own end is a word character (see
 * {@link activityMessageNameMatch}). `undefined` below
 * {@link MIN_NAME_MATCH_CHARS} word characters.
 */
export function wholeWordPattern(handle: string): string | undefined {
  const trimmed = handle.trim();
  const wordChars = [...trimmed].filter((char) => WORD_CHAR.test(char)).length;
  if (wordChars < MIN_NAME_MATCH_CHARS) return undefined;
  const escaped = trimmed.replace(REGEX_METACHARACTERS, "\\$&").replace(/\s+/g, "\\s+");
  const first = trimmed[0] ?? "";
  const last = trimmed[trimmed.length - 1] ?? "";
  return `${WORD_CHAR.test(first) ? "\\y" : ""}${escaped}${WORD_CHAR.test(last) ? "\\y" : ""}`;
}

/**
 * The word-boundary name pattern every name sweep here uses, as a bare pattern
 * rather than a predicate over one column — the buddy sweep applies it per
 * *array element* twice (once to find the rows, once to rewrite them), so it
 * cannot be handed a column-bound comparison.
 *
 * It matches the full name with any whitespace between its words, and, for a
 * name of more than one word, the family-first form a register writes ("Lee,
 * Dana" or "Lee Dana").
 *
 * `undefined` for a name too short to anchor safely: the two-character-name
 * blast radius is the same hazard on every table.
 */
export function buddyMemberNameMatch(fullName: string): string | undefined {
  const full = wholeWordPattern(fullName);
  if (!full) return undefined;
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const alternatives = [full];
  if (words.length > 1) {
    const edges = /^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu;
    const family = (words[words.length - 1] ?? "").replace(edges, "");
    const given = words.slice(0, -1).join(" ").replace(edges, "");
    const reversed = wholeWordPattern(`${family} ${given}`);
    // The first gap of the family-first form may carry a comma: "Lee, Dana".
    if (reversed) alternatives.push(reversed.replace(/^(\\y)?(.+?)\\s\+/, "$1$2,?\\s+"));
  }
  return alternatives.join("|");
}

/**
 * The digits of the number on a diver's record, for the sweeps that compare it
 * against free text somebody else typed.
 *
 * `people.phone` is E.164 (`+13055550142`), while a course
 * inquiry, a queued interest notice and a half-finished staff draft each hold the number
 * exactly as the person typed it into that form (`+1 305 555 0142`). A string
 * comparison between the two now matches only by coincidence, and a handle
 * that matches by coincidence is an erasure that quietly does not happen
 * (H-20260730-evidence-retention-period-deletion). Both sides reduce to digits instead — the same shape the inbound
 * sweep below already compares on.
 *
 * Seven is `normalizePhoneAddress`'s floor, kept here for the same reason: a
 * shorter run of digits is not a phone number, and these predicates are fuzzy
 * enough already without reaching half a roster.
 */
export function erasablePhoneDigits(phone: string | null): string | null {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return digits.length >= 7 ? digits : null;
}

/**
 * Record that a predicate which cannot be tied to a `person_id` matched rows.
 *
 * Several sweeps below are matched on something other than a foreign key — a
 * name, a shared household phone number, or an address a soft-deleted duplicate
 * person can legitimately share with a live one. The count is deliberately not
 * written here: it read "four" while the file had twelve of them, because every
 * change that added one updated its own block and not this paragraph. The call
 * sites are the register; this docblock is the reason they exist.
 *
 * Each can therefore reach a third party's row in the same shop. None of them is
 * cross-tenant and all of them are owner-gated, so this is about visibility,
 * not containment: an owner who erases a diver and later finds a bystander's
 * interest blanked deserves a line saying it happened and how much it touched.
 * Ids and counts only — never the name, address or number that was matched
 * (AGENTS.md hard rule on PII in logs).
 */
export function logFuzzyMatch(
  ctx: Pick<ScrubContext, "shopId" | "personId">,
  predicate: string,
  matched: number,
): void {
  if (matched === 0) return;
  log("anonymize.fuzzy_match", "info", {
    shopId: ctx.shopId,
    personId: ctx.personId,
    predicate,
    matched,
  });
}
