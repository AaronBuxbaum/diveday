import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

/**
 * Every "has it sailed / is it back" question goes through `hasSailed()` /
 * `hasReturned()` (`src/lib/trips/trips.ts`), and the hour of grace is spelled once.
 *
 * Trips run late, so AGENTS.md carries a hard rule: every check deciding
 * whether a departure has sailed, ended, or is "in the past" allows an hour
 * past the scheduled time first. Booking eligibility, walk-in check-ins,
 * blowout alternatives, close-out state, sitemap and stats visibility — the
 * rule names six surfaces, and it was written in prose.
 *
 * Prose is what it stayed. When this script was written the hour was spelled
 * **fifteen** times — nine private `const … = 60 * 60 * 1000` declarations and
 * six bare literals compared inline — across three different predicate names
 * (`hasDeparted`, `bookingIsAhead`, and closeout's own inline checks). Two of
 * them disagreed at the boundary millisecond. Every one of the nine constants
 * carried a docstring citing the rule, and each cited a *different* sibling as
 * the authority, in a ring with no centre. The shared one claimed it existed
 * "in one place rather than four literals".
 *
 * That is the tell: a rule enforced by a sentence drifts one call site at a
 * time, and each new site copies whichever neighbour the author happened to
 * read. Every copy was correct on the day it was written. The exposure is the
 * *next* edit, which reaches one of fifteen.
 *
 * **The failure is quiet and it is customer-facing.** A site that forgets the
 * buffer does not throw and does not look wrong in review — it tells a diver
 * standing on the dock at 07:05 that the 07:00 boat they are waiting to board
 * is in their history, or refuses a walk-in the desk would happily have taken.
 * Nothing fails; the answer is just wrong for an hour, once per departure.
 *
 * ## What is guarded
 *
 * Three shapes, in non-test sources under {@link GUARDED_ROOTS}:
 *
 * 1. **A hand-rolled comparison** — an offset added to a `startsAt`/`endsAt`
 *    on a line that also compares (`<`, `>`, `<=`, `>=`). Construction is left
 *    alone: the seeds build dates from a departure all day long
 *    (`new Date(trip.startsAt.getTime() + index * step)`) and answer no
 *    question about the clock, which is why the comparison operator is the
 *    anchor rather than the arithmetic.
 * 2. **The same check split across lines** — the offset bound to a name, and
 *    that name compared against *now* within {@link BINDING_WINDOW} lines. A
 *    per-line rule cannot see this one, and the first version of this guard
 *    called a repository containing it clean (caught in review of the change
 *    that added it). Comparing a derived date against anything *other* than
 *    the clock stays untouched, which is what keeps the seeds out of it.
 * 3. **A second name for the constant** — any `*_BUFFER_MS` declared outside
 *    `src/lib/trips/departure-clock.ts`. This is the half that actually rotted: all nine
 *    private constants were correct on the day they were written and carried a
 *    docstring citing AGENTS.md, and all nine were still forks. A guard that
 *    only caught bare literals would have passed the tree as it stood.
 *
 * ## Saying "this offset is not that question"
 *
 * Put `diveday:allow-departure-offset: <why>` in a comment on the line or
 * just above it. There is one such case today and it is the honest kind: the
 * recap's own delay (`src/lib/boarding/thread-steps.ts`) waits its scheduled hours
 * after a boat this rule has already counted as home, so it is a different
 * clock that happens to be measured from the same column.
 */

const ROOT = process.cwd();
const GUARDED_ROOTS = ["src/app", "src/components", "src/db", "src/features", "src/lib"];
/** A seed scenario writes the demo, not a read a person sees: the whole `src/db/seed/` folder is skipped. */
const SEED_DIRECTORY = path.normalize("src/db/seed/");
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);

/**
 * The one file allowed to say what the buffer is: the departure's ladder
 * (issue #2714). `hasSailed`/`hasReturned` in `src/lib/trips/trips.ts` are one-line
 * questions over its `sailed` and `returned` rungs.
 */
const HOME = path.normalize("src/lib/trips/departure-clock.ts");

/** An offset added to a departure column: `trip.startsAt.getTime() + <x>`. */
const OFFSET = /\b(?:startsAt|endsAt|starts_at|ends_at)\b[^\n]{0,40}\.getTime\(\)\s*\+/;

/**
 * A comparison on the same line. `=>` is excluded deliberately — an arrow
 * function is not a comparison, and `(t) => new Date(t.startsAt.getTime() + n)`
 * is ordinary construction inside a `.map`.
 */
const COMPARISON = /(?:<=|>=|(?<![=!<>-])<(?!=)|(?<![=!<>-])>(?!=))/;

/** A second spelling of the constant, anywhere but its home. */
const REDECLARED = /\b(?:const|let|var)\s+([A-Z0-9_]*BUFFER_MS)\b/;

/**
 * An offset bound to a name — `const cutoff = new Date(trip.startsAt.getTime()
 * + HOUR_MS);` — which is the same check as {@link OFFSET} with the comparison
 * moved to a later line, where a per-line rule cannot see it.
 */
const BOUND_OFFSET = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/;

/**
 * "…compared against the clock." The discriminator that makes {@link
 * BOUND_OFFSET} safe to act on: a departure-derived value compared against
 * *now* is the prohibited check, while the same value compared against
 * anything else is ordinary date arithmetic — a seed deciding whether one
 * fixture date precedes another, say.
 */
const NOW = /\bnow\b|\bnowDate\(\)|\bnowMs\(\)|\bDate\.now\(\)/;

/**
 * How far past the binding to look for the comparison. Short on purpose: the
 * shape this catches is two or three adjacent lines in one function, and a
 * generous window over a file full of date arithmetic would start pairing a
 * binding with somebody else's unrelated comparison — the exact false-failure
 * that teaches people to reach for the exemption comment.
 */
const BINDING_WINDOW = 8;

const ALLOW = /diveday:allow-departure-offset:/;
const IS_TEST = /\.test\.tsx?$/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/;

/**
 * Whether a line carries the exemption, or sits under a comment block that
 * does. The whole block counts, not just the line above: the one real
 * exemption in the tree needs three lines to say why, and a rule that only
 * reads the last of them would push the reason onto one long line — which is
 * how an exemption stops explaining itself and becomes a token people copy.
 */
function isAllowed(lines, index) {
  if (ALLOW.test(lines[index])) return true;
  for (let above = index - 1; above >= 0 && COMMENT.test(lines[above]); above -= 1) {
    if (ALLOW.test(lines[above])) return true;
  }
  return false;
}

/**
 * Files that legitimately measure from a departure without asking this
 * question. The seeds *write* the board rather than reading it — every date in
 * them is constructed, and a per-line comment would be forty copies of one
 * sentence — and `demo-refresh` slides a whole fixture forward in time.
 */
const SKIPPED_FILES = new Set([path.normalize("src/db/demo/demo-refresh.ts")]);

/**
 * The first line within {@link BINDING_WINDOW} that compares `name` against the
 * clock, or `-1`. This is the second half of the split-across-lines rule: the
 * binding alone is innocent, and only the comparison against *now* makes it the
 * check this guard refuses.
 */
function clockComparisonAfter(lines, start, name) {
  const identifier = new RegExp(`\\b${name}\\b`);
  const last = Math.min(lines.length - 1, start + BINDING_WINDOW);
  for (let index = start + 1; index <= last; index += 1) {
    const line = lines[index];
    if (!identifier.test(line)) continue;
    if (!COMPARISON.test(line) || !NOW.test(line)) continue;
    if (isAllowed(lines, index)) return -1;
    return index;
  }
  return -1;
}

/**
 * All three rules over one source. Returns findings with the 1-indexed line and
 * the offending text, plus how many lines were examined, so a passing run can
 * say what it actually looked at rather than only that it found nothing.
 */
export function findUnbufferedDepartureChecks(source, { isHome = false } = {}) {
  const lines = source.split("\n");
  const findings = [];
  let checked = 0;

  for (const [index, line] of lines.entries()) {
    if (isAllowed(lines, index)) continue;

    const redeclared = REDECLARED.exec(line);
    if (redeclared && !isHome) {
      findings.push({ line: index + 1, text: line.trim(), rule: "redeclared" });
      continue;
    }

    if (!OFFSET.test(line)) continue;
    checked += 1;
    if (isHome) continue;

    if (COMPARISON.test(line)) {
      findings.push({ line: index + 1, text: line.trim(), rule: "comparison" });
      continue;
    }

    // The same check with the comparison on a later line. Reported at the
    // comparison rather than the binding, because that is the line that decides.
    const bound = BOUND_OFFSET.exec(line);
    if (!bound) continue;
    const compared = clockComparisonAfter(lines, index, bound[1]);
    if (compared === -1) continue;
    findings.push({
      line: compared + 1,
      text: lines[compared].trim(),
      rule: "deferred-comparison",
    });
  }

  return { findings, checked };
}

async function walk(relativeDirectory) {
  const absolute = path.join(ROOT, relativeDirectory);
  const entries = await readdir(absolute, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(relative)));
      continue;
    }
    if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) files.push(relative);
  }
  return files;
}

async function main() {
  const violations = [];
  let checked = 0;

  for (const root of GUARDED_ROOTS) {
    for (const file of await walk(root)) {
      const normalized = path.normalize(file);
      if (SKIPPED_FILES.has(normalized) || IS_TEST.test(file)) continue;
      if (normalized.startsWith(SEED_DIRECTORY)) continue;
      const source = await readFile(path.join(ROOT, file), "utf8");
      const result = findUnbufferedDepartureChecks(source, { isHome: normalized === HOME });
      checked += result.checked;
      for (const finding of result.findings) {
        violations.push(`${file}:${finding.line}: ${finding.text}`);
      }
    }
  }

  if (violations.length > 0) {
    console.error(
      `Departure checks that spell the late-arrival buffer themselves:\n${violations
        .map((violation) => `- ${violation}`)
        .join("\n")}`,
    );
    console.error(
      "Use `hasSailed(startsAt, now)` or `hasReturned(endsAt, now)` from src/lib/trips/trips.ts (or the named question on the ladder in src/lib/trips/departure-clock.ts), and never a second `*_BUFFER_MS`. Trips run late: a check that forgets the hour of grace does not throw, it just tells a diver waiting on the dock that their boat is in the past.",
    );
    console.error(
      "An offset that genuinely asks a different question (the recap delay, say) says `diveday:allow-departure-offset: <why>` on the line or just above it.",
    );
    process.exit(1);
  }

  console.log(
    `departure-buffer: ${checked} offsets from a departure all go through hasSailed/hasReturned (or say why they don't)`,
  );
}

if (import.meta.main) await main();
