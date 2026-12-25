import { sql } from "drizzle-orm";
import { activityEvents } from "@/db/schema/index";
import type { ScrubContext } from "@/features/records/anonymize/context";
import { log } from "@/lib/platform/log";

/** `review_replies.body` cannot be empty and the row is deleted too; never shown. */
export const REDACTED_REPLY = "[redacted]";

/**
 * Below this many letters or digits a name is never a search handle against the activity log: `Al` must
 * not reach unrelated history. The exact-handle sweeps still run; a stated residual in the ADR.
 */
export const MIN_NAME_MATCH_CHARS = 3;

/** Letters, digits and `_` — what Postgres's `\y` treats as inside a word. */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** POSIX ARE metacharacters, escaped so a name can never act as a pattern. */
const REGEX_METACHARACTERS = /[\\^$.|?*+()[\]{}]/g;

/**
 * A word-boundary, case-insensitive match, or `undefined` below {@link MIN_NAME_MATCH_CHARS}. Why at length:
 * `docs/engineering/code-notes/features-records-anonymize.md`, "activityMessageNameMatch".
 */
export function activityMessageNameMatch(fullName: string) {
  const pattern = buddyMemberNameMatch(fullName);
  if (!pattern) return undefined;
  return sql`exists (
    select 1 from jsonb_each_text(${activityEvents.params}) as named(key, value)
    where named.value ~* ${pattern}
  )`;
}

/** Escaped, any whitespace run between words, anchored with `\y` only where its end is a word character. */
export function wholeWordPattern(handle: string): string | undefined {
  const wordChars = [...handle].filter((char) => WORD_CHAR.test(char)).length;
  return wordChars < MIN_NAME_MATCH_CHARS ? undefined : anchoredPattern(handle.trim());
}

function anchoredPattern(text: string): string {
  const escaped = text.replace(REGEX_METACHARACTERS, "\\$&").replace(/\s+/g, "\\s+");
  const anchorAt = (end: string) => (WORD_CHAR.test(end) ? "\\y" : "");
  return `${anchorAt(text.charAt(0))}${escaped}${anchorAt(text.charAt(text.length - 1))}`;
}

/**
 * A bare pattern, not a column predicate: the buddy sweep applies it per array element. Matches the full
 * name and the family-first form ("Lee, Dana"). `undefined` for a name too short to anchor safely.
 */
export function buddyMemberNameMatch(fullName: string): string | undefined {
  const full = wholeWordPattern(fullName);
  if (!full) return undefined;
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const alternatives = [full];
  if (words.length > 1) {
    const edges = /^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu;
    const family = words.slice(-1).join("").replace(edges, "");
    const given = words.slice(0, -1).join(" ").replace(edges, "");
    const reversed = anchoredPattern(`${family} ${given}`.trim());
    // The first gap of the family-first form may carry a comma: "Lee, Dana".
    alternatives.push(reversed.replace(/^(\\y)?(.+?)\\s\+/, "$1$2,?\\s+"));
  }
  return alternatives.join("|");
}

/**
 * Digits only: `people.phone` is E.164 while forms keep what was typed, and a coincidental string match
 * is an erasure that quietly does not happen. Seven is `normalizePhoneAddress`'s floor.
 */
export function erasablePhoneDigits(phone: string | null): string | null {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return digits.length >= 7 ? digits : null;
}

/**
 * Record that a predicate not tied to a `person_id` matched rows; it can reach a bystander's row in the
 * same shop, so the owner gets a line. Ids and counts only, never the matched value.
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
