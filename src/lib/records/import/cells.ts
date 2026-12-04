import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";

/** Free-text personal fields we copy verbatim, capped to the column's form bound. */
const MAX_FREE_TEXT_LENGTH = 120;

// A lenient shape check, not validation: we want "obviously not an address" out,
// not to adjudicate RFC 5322. A bad address drops (with a note) so it never
// silently mismatches an existing diver on dedup.
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Free text copied verbatim onto a person, bounded to the hand-entry form's cap. */
export function freeText(value: string | null): string | null {
  if (!value) return null;
  return value.length > MAX_FREE_TEXT_LENGTH ? value.slice(0, MAX_FREE_TEXT_LENGTH) : value;
}

/**
 * A rental-fit size this shop's own forms will be able to re-submit, or null so
 * the caller declines it with a note — the same no-number-no-card shape
 * {@link cardNumber} keeps, and for a sharper reason.
 *
 * Every writer of `rental_fit_profiles` caps a size at
 * `RENTAL_FIT_TEXT_LIMITS.size`, and each of them re-posts whatever is stored:
 * the staff fit editor and the diver's gear form on `/ready`. A longer value in the column therefore fails `safeParse` on every one
 * of them, on a form where every visible box reads right — issue #1062's bug
 * reached from the one door that had no cap at all (issue #1754). A prior
 * system's "wetsuit size" cell is exactly where this arrives: `Medium Large,
 * long torso, prefers 5mm not 3mm` is 45 characters of a staffer's note filed
 * under a size.
 *
 * **Declined, not truncated**, which is the deliberate call. `MAX_FREE_TEXT_LENGTH`
 * is three times this cap, so routing these through {@link freeText} would have
 * left the bug standing for everything between the two numbers — but the real
 * argument is that the importer never invents a value. A cut-off size is a
 * plausible-looking wrong size that reaches the packing list verbatim
 * (`src/lib/trips/dive-prep.ts`) and is acted on at the dock, while a size DiveDay
 * does not hold is a gap the product already chases: `rentalFitCompleteness`
 * names the missing piece, and the diver's own gear form asks for it again in a
 * box that cannot exceed the cap. The declined cell is named and quoted on the
 * import report beside its row ({@link MAX_ECHOED_CELL_LENGTH} of it), at the
 * moment the one person who can set the size by hand is looking at the file
 * itself.
 */
export function fitSize(value: string | null): string | null {
  if (!value) return null;
  return value.length > RENTAL_FIT_TEXT_LIMITS.size ? null : value;
}

/**
 * How much of a declined cell a warning quotes back.
 *
 * The bound exists because the echo was the *cell*, capped only by
 * `MAX_IMPORT_CELL_LENGTH`: four size columns over sixty previewed rows is a
 * quarter of a megabyte of warning text in one table column
 * (`security-reviewer`, issue #1754). Nothing is lost that anyone needed: the
 * head of the value is what identifies the row, and the staffer running the
 * import has the file itself open.
 *
 * **No longer derived from `RENTAL_FIT_TEXT_LIMITS.size`** (issue #1808). It
 * was `size + 20`, and that arithmetic is an argument about sizes — twenty past
 * the cap means anything cut is by definition too long to have been one. It now
 * bounds four date warnings as well, and a date has no such cap, so a derived
 * constant would have moved every date echo whenever somebody changed an
 * unrelated rental-size limit.
 *
 * Sixty keeps both arguments standing. It is comfortably past the size cap, so
 * a declined size is still shown whole, and comfortably past any real date, so
 * a cell cut here was never a date either. `import.test.ts` pins the first half
 * behaviourally — a cell one character over the size cap echoes without an
 * ellipsis — so a size cap raised past this number goes red rather than quietly
 * truncating the values this was written to show whole.
 */
const MAX_ECHOED_CELL_LENGTH = 60;

/** A declined cell quoted back to the staffer, bounded for display. */
export function echoedCell(value: string): string {
  return value.length > MAX_ECHOED_CELL_LENGTH
    ? `${value.slice(0, MAX_ECHOED_CELL_LENGTH)}…`
    : value;
}
