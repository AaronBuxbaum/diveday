/**
 * Name matching for the identity-reuse safeguard (H-20260724-one-person-per-email).
 *
 * A self-service booking is keyed to a person by `(shop, lower(email))`. When an
 * email matches an existing person we must decide whether the *name* submitted
 * plausibly belongs to that same person, or whether a different human is
 * booking under a shared inbox (a spouse, or a minor booked under a parent's
 * email) and would silently inherit the matched person's verified certs and
 * current waiver. This module answers only that narrow question; the policy
 * (a different name gets a record of its own, holding no address; a name the
 * counter picked off its prompt is held for staff to confirm) lives in the
 * booking flow and the readiness engine.
 *
 * The comparison fails toward "does not match" — a genuine mismatch is never
 * missed. It tolerates only the noise that is *not* a different person (case,
 * accents, punctuation, word order, and a middle initial), because a
 * safeguard that fires on every re-typed middle initial trains staff to
 * confirm reflexively, which is as unsafe as not firing at all. Anything that
 * changes an actual name token — a different first or last name, an added or
 * dropped surname — is a mismatch and routes to staff confirmation.
 *
 * **A second caller depends on the two-character floor below, and it is
 * safety-critical.** `guardianEvidence` (`src/db/waivers/waivers.ts`) uses this to
 * refuse a guardian whose name is the diver's own, so that a minor cannot
 * co-sign their own release. Because a middle *initial* is dropped and a middle
 * name written out is not, `waiver.errorGuardianNameIsDiver` tells a same-named
 * parent to write their middle name **in full** — advice that becomes silently
 * false if the floor is raised. `src/lib/people/person-name.test.ts` pins both halves;
 * read that copy before changing the filter.
 */

/**
 * The name to greet someone by — the first whitespace-separated token of their
 * stored `fullName`, or `fallback` when there is nothing usable.
 *
 * `.trim()` and `/\s+/`, not `.split(" ")`, because a stored name with a
 * leading space splits to an empty first token: `" Nora Quinn".split(" ")[0]`
 * is `""`, and the `||` behind it then falls through to the *whole* name, so a
 * greeting reads "Hi  Nora Quinn". Seven call sites spelled this by hand, in
 * two versions that disagreed on exactly that, plus one that fell back to a
 * hard-coded English "there" — which is why the fallback is a required
 * parameter here: the caller has the reader's own language and this module
 * does not (AGENTS.md: `src/lib` returns codes, the UI picks the words).
 */
export function firstNameOf(fullName: string | null | undefined, fallback: string): string {
  return fullName?.trim().split(/\s+/)[0] || fallback;
}

/**
 * Fold a name to its comparison form: lower-cased, accent-stripped, with every
 * run of non-letter/non-number collapsed to a single space and trimmed. So
 * "  José  Q. Díaz " and "jose q diaz" fold to the same "jose q diaz".
 */
export function normalizePersonName(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      // Apostrophes join rather than split: "O'Brien" is one name, "obrien",
      // not "o brien" — so it still matches an apostrophe-free re-entry.
      .replace(/['’]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  );
}

/**
 * The significant name tokens: normalized words of length ≥ 2, so a middle
 * initial ("q" in "Nora Q. Quinn") is dropped rather than treated as a name of
 * its own. Returned as a set so word order never matters.
 */
function significantNameTokens(name: string): Set<string> {
  return new Set(
    normalizePersonName(name)
      .split(" ")
      .filter((token) => token.length >= 2),
  );
}

/**
 * Whether two names plausibly belong to the same person: their significant
 * tokens are the same set, regardless of case, accents, punctuation, order, or
 * middle initials. Two names with no significant token between them (only
 * initials or punctuation) never match — an unusable name must not be a silent
 * pass.
 */
export function personNamesMatch(a: string, b: string): boolean {
  const ta = significantNameTokens(a);
  const tb = significantNameTokens(b);
  if (ta.size === 0 || tb.size === 0) return false;
  if (ta.size !== tb.size) return false;
  for (const token of ta) if (!tb.has(token)) return false;
  return true;
}
