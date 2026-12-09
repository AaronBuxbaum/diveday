import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * A code comment says a why that still holds, so the issue numbers, dates, review citations and
 * names in the comments under `src` may only fall.
 *
 * History in a comment is paid for by every agent that reads the code after it, and a split
 * moves it along with the code. The rule is `.claude/rules/comments.md`. This guard
 * counts those markers inside comments, per file, and banks them in the `comment-history`
 * section of `scripts/ratchets.json`. A file not in the baseline may have none, a banked count
 * may only fall, and a fall is banked in the same change (`--write`); `--absorb "<why>"` records
 * growth arriving from a merge. H- decision ids and ADR ids (`20261119-slug`) are the allowed
 * way to point at a decision and are not counted.
 *
 * Comments are found line by line, not parsed: `//` starts a comment at the start of a line or
 * after whitespace when it is not part of a URL, and `/* … *\/` spans lines. A `//` inside a
 * string after a space is misread as a comment; it can over-count a line, which a
 * `--write` then banks, and nothing it misses is ever refused.
 */

const ROOT = process.cwd();
const GUARD = "comment-history";
/** Source roots scanned; tests and content data are left out. */
export const COMMENT_ROOTS = ["src"];
const SOURCE_FILE = /\.(?:ts|tsx|mjs|js)$/;
const SKIPPED = [/\.test\.(?:ts|tsx|mjs|js)$/, /\.test-support\.ts$/, /^src\/content\//];

/** `#1234`, `issue 1234`, `issues #12 and #34` — any issue or PR number. */
const ISSUE = /(?<![\w&/])#\d{2,6}\b|\bissues?\s+\d{2,6}\b/gi;
/** An ISO calendar date. ADR and H- ids write theirs without dashes, so they never match. */
const DATE = /(?<![\w-])20\d\d-[01]\d-[0-3]\d(?![\w])/g;
/**
 * `review 20260803`, `UX review … item 13`, `audit finding 4`, `loop 5, row 10`, `task 21`, and
 * the owner who asked: the commit and the PR carry who decided, the comment carries why.
 */
const REVIEW =
  /\breview\s+20\d{6}\b|\b(?:review|audit|loop|pass)\b[^\n]{0,60}?\b(?:items?|findings?|rows?)\s+[A-Z]?\d+\b|\btasks?\s+\d+\b|\bAaron\b/gi;

/**
 * The comment text of a source file, one string per comment line, in order.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function commentLines(source) {
  const out = [];
  let inBlock = false;
  for (const line of source.split("\n")) {
    let rest = line;
    while (rest.length > 0) {
      if (inBlock) {
        const close = rest.indexOf("*/");
        if (close === -1) {
          out.push(rest);
          rest = "";
        } else {
          out.push(rest.slice(0, close));
          rest = rest.slice(close + 2);
          inBlock = false;
        }
        continue;
      }
      const block = rest.search(/(?:^|[\s{(;,])\/\*/);
      const lineComment = rest.search(/(?:^|[\s;,)}])\/\/(?!\/)/);
      if (block === -1 && lineComment === -1) break;
      if (lineComment !== -1 && (block === -1 || lineComment < block)) {
        out.push(rest.slice(rest.indexOf("//", lineComment) + 2));
        break;
      }
      rest = rest.slice(rest.indexOf("/*", block) + 2);
      inBlock = true;
    }
  }
  return out;
}

/**
 * How many history markers a source file's comments carry.
 *
 * @param {string} source
 */
export function countHistoryMarkers(source) {
  let count = 0;
  for (const text of commentLines(source)) {
    count += (text.match(ISSUE) ?? []).length;
    count += (text.match(DATE) ?? []).length;
    count += (text.match(REVIEW) ?? []).length;
  }
  return count;
}

/**
 * Compare counts against the baseline: one sentence per violation. Pure, for the test.
 *
 * @param {Map<string, number>} counts every scanned file's count, zeros included
 * @param {Record<string, number>} baseline
 */
export function compareHistory(counts, baseline) {
  const violations = [];
  for (const [file, count] of counts) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) {
      violations.push(
        `${file}: ${count} issue numbers, dates or review citations in comments, baseline allows ${allowed}. Say the reason that still holds, or link an ADR or H- decision.`,
      );
    } else if (count < allowed) {
      violations.push(
        `${file}: down to ${count} from ${allowed} — bank it in this change (\`node scripts/check-comment-history.mjs --write\`).`,
      );
    }
  }
  for (const file of Object.keys(baseline)) {
    if (!counts.has(file)) {
      violations.push(
        `${file}: gone — remove its baseline entry (\`node scripts/check-comment-history.mjs --write\`).`,
      );
    }
  }
  return violations;
}

async function measure() {
  const counts = new Map();
  for (const root of COMMENT_ROOTS) {
    const entries = await readdir(path.join(ROOT, root), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name)) continue;
      const file = path
        .relative(ROOT, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/");
      if (SKIPPED.some((pattern) => pattern.test(file))) continue;
      counts.set(file, countHistoryMarkers(await readFile(path.join(ROOT, file), "utf8")));
    }
  }
  return counts;
}

async function main() {
  const counts = await measure();
  const nonZero = Object.fromEntries([...counts].filter(([, count]) => count > 0));
  if (process.argv.includes("--report")) {
    const rows = Object.entries(nonZero).sort(([, a], [, b]) => b - a);
    for (const [file, count] of rows.slice(0, 40))
      console.log(`${String(count).padStart(5)}  ${file}`);
    const total = rows.reduce((sum, [, count]) => sum + count, 0);
    console.log(`\n${total} history markers in ${rows.length} files`);
    return 0;
  }
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    return bankCounts({
      root: ROOT,
      guard: GUARD,
      script: "check-comment-history",
      counts: nonZero,
      allowed: baseline,
      exists,
      note: "Issue numbers, ISO dates and review-item citations inside src comments, per file. Written by `node scripts/check-comment-history.mjs --write`. Each number may only go down — see .claude/rules/comments.md.",
      refusal:
        "Comments only lose history — say the reason that still holds, or link an ADR or H- decision",
      absorb,
      summary: (files, total) => `${files} files, ${total} markers`,
    });
  }
  const violations = compareHistory(
    new Map([...counts].filter(([file, count]) => count > 0 || file in baseline)),
    baseline,
  );
  if (violations.length > 0) {
    console.error(`comment-history violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    console.error("The rule: .claude/rules/comments.md.");
    return 1;
  }
  const total = Object.values(baseline).reduce((sum, count) => sum + count, 0);
  console.log(`comment-history: ok — ${total} banked markers, none added`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(await main());
}
