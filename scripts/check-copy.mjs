import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { blankComments, prepareLinePreservingSource } from "./line-preserving-source.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * No new hard-coded user-facing copy (docs ADR 20260730-staff-copy-localization), and no English
 * sentence returned from `src/lib`, `src/db` or `src/features` (ADR
 * 20260731-domain-layer-copy-leaks).
 *
 * `pnpm check:locale` guarantees that whatever *has* been extracted into a message bundle is
 * translated into every locale. This finds copy that never made it into a bundle. It is a
 * heuristic over source text, not a TypeScript parse, tuned to under-report rather than
 * over-report. One walk per row of `SCANS`:
 *
 * - **copy**, `src/app` and `src/components`, a full gate: a JSX text node, a string in an
 *   attribute a person or screen reader reads (`placeholder`, `aria-label`, `alt`, `title`, …),
 *   a capitalised string behind `||`, `??` or a ternary (the English fallback for copy a prop did
 *   not carry), and in `.ts` too, an object-literal property whose *name* marks it as prose
 *   (`message`, `label`, `text`, `reason`, `summary`). `className`, `href`, ids, test ids and
 *   static `metadata.title` exports are not copy.
 * - **domain-strings**, `src/lib`, `src/db` and `src/features` (`.ts`), a ratchet whose
 *   `scripts/ratchets.json` section sits empty: the same property-name scan, since a sentence
 *   *returned* from the domain reaches the screen through `{blocker.message}`, a variable the JSX
 *   scan never sees. The domain returns codes; `src/app` and `src/components` choose words. The
 *   key-registry modules in `proseFreeFiles` hold bundle keys and structure only, so any
 *   prose-shaped literal there fails.
 *
 * Neither walk reads `src/content` (starter content a shop edits as its own words) or a test file.
 *
 * A line marked `i18n-exempt: why` (on it or the line above) and a file marked
 * `i18n-exempt-file: why` are skipped; both need a reason, so an exemption is reviewable.
 * `--report [prefix]` prints what the scans see.
 */

const ROOT = process.cwd();
export const guardedRoots = ["src/app", "src/components"];

/** Attributes that exist to be read by a person or announced by a screen reader. */
const copyAttributes = [
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "confirmMessage",
  "description",
  "eyebrow",
  "heading",
  "label",
  "pendingLabel",
  "placeholder",
  "title",
];

const attributePattern = new RegExp(
  `(?:^|[\\s{])(${copyAttributes.join("|")})=(?:"([^"]*)"|'([^']*)'|\\{\\s*"([^"]*)"\\s*\\})`,
  "g",
);

/**
 * Object-literal properties whose *name* marks them as prose — the same
 * discipline `copyAttributes` applies to JSX attributes, but for plain object
 * literals (`{ padi: "PADI", other: "Other agency" }`) in a `.ts` file with no
 * JSX to scan. Deliberately a short, specific list: widen it and this starts
 * catching `variant`/`tone`/`size`-keyed Tailwind-class maps instead.
 *
 * No `title` or `description`: those collide constantly with `export const
 * metadata` (Next resolves it before locale negotiation can run — the same
 * exempt-by-convention carve-out `EXEMPT_FILE` documents) and JSON-LD/OG
 * config objects, which are not prose maps. The JSX attribute list above
 * still catches a real `title=`/`description=` on an element.
 */
const copyProperties = ["message", "label", "text", "reason", "summary"];

const labelMapPropertyPattern = new RegExp(
  `(?:^|[\\s,{])(${copyProperties.join("|")})\\s*:\\s*(?:"([^"]{2,})"|'([^']{2,})'|\`([^\`]{2,})\`)`,
  "gm",
);

/**
 * A JSX text node: text between `>` and `<` holding no braces or tags. Also
 * catches `{"…"}` and `{'…'}`, which is the same copy wearing a disguise.
 */
const textNodePattern = />([^<>{}]+)</g;
const bracedStringPattern = /[>\s]\{\s*(?:"([^"]{2,})"|'([^']{2,})')\s*\}/g;

/**
 * A string literal standing in for copy that did not arrive: the right operand
 * of `||` or `??`, or either branch of a ternary. `looksLikeCopy` excuses every
 * window holding `||` or `? :`, because that is what an expression looks like
 * between a `>` and a `<`, so `{copy.addDiverAction || "Add diver"}` read as
 * code and four English fallbacks in `SeatDiverPanel` shipped past a gate
 * that was otherwise at zero (2026-10-11 review, item 31). These look at the
 * operand alone.
 *
 * Narrower than the text-node rule on purpose: the operand must start with a
 * capital letter. A fallback that is a locale, a tone, a class list or a path
 * starts lower-case (`?? "en-US"` aside, which `looksLikeCopy` already excuses
 * as an identifier), and a sentence does not. The ternary's alternate is read
 * on one line only, so an object literal's `key: "Value"` with no `?` before it
 * on that line is not mistaken for a branch.
 */
const fallbackStringPatterns = [
  /(?:\|\||\?\?)\s*(?:"([^"\n]{2,})"|'([^'\n]{2,})')/g,
  /\s\?\s*(?:"([^"\n]{2,})"|'([^'\n]{2,})')\s*:/g,
  /\s\?\s[^?;\n]*?\s:\s*(?:"([^"\n]{2,})"|'([^'\n]{2,})')/g,
];

/**
 * Exemption markers, anchored to real comment syntax.
 *
 * Matching the bare words anywhere in the source would let a plain string —
 * `<p>Write i18n-exempt-file: reason to skip</p>`, or a message in this very
 * repo's docs — switch the whole check off for a file. An escape hatch that can
 * be triggered by prose is not an escape hatch, it is a hole, so both forms
 * must appear as `// …` or `{/* … *\/}`.
 *
 * The reason must begin with a **letter**, not merely a non-space character
 * (2026-09-02, issue #1258). Under `\s*\S` the `//` form correctly refused a
 * bare `// i18n-exempt:` — but in the JSX form the comment's own closing `*\/`
 * supplied the non-space, so `{/* i18n-exempt: *\/}` switched the line off with
 * no reason at all. Every one of the repo's 16 distinct exemption reasons
 * already starts with a letter, so this narrows the hatch and excuses nothing
 * that was written down.
 */
const EXEMPT_LINE = /(?:\/\/|\{\s*\/\*)[^\n]*\bi18n-exempt:\s*[A-Za-z]/;
export const EXEMPT_FILE = /(?:\/\/|\{\s*\/\*)[^\n]*\bi18n-exempt-file:\s*[A-Za-z]/;

/**
 * **An emoji is a word.** The letters test below is what a value has to pass to
 * count as prose, and a glyph has none — so `"💡 "`, sitting in JSX beside a
 * translated label, was not copy as far as this gate was concerned and rode
 * through a full sweep of `src/app`, `src/components` and `src/features`
 * untranslated and unreviewed. It reached the demo banner, which is the first
 * surface a prospect sees (issue #1858).
 *
 * It is a rule with a decision behind it rather than a preference: ADR
 * 20260827-clearwater-surface-language says "the words carry no emoji, with one
 * exception" — the shaka, the product's one word-mark gesture — so a glyph on a
 * surface is either that exception or a finding. Either way it is a string a
 * human should have looked at, which is exactly what this gate is for.
 *
 * Scoped to the pictographic planes and a named handful of symbols that only
 * ever carry emoji presentation, because the neighbouring blocks are ordinary
 * typography in this app and a guard that cried wolf over them would be turned
 * off: `→` ends 246 links, `★` is the rating's own data ink, and `✓` and `✦`
 * are marks the roll call draws with. `⚓` and `☀` are left out for the same
 * reason — a character is only on this list when no one would reach for it as
 * punctuation.
 *
 * The shaka is not exempted here. It is copy either way, and a string carrying
 * it should go through the bundles like any other; the ADR's exception is about
 * whether the word-mark may *appear*, not about whether it may skip review.
 */
const EMOJI =
  /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}]|[\u{2705}\u{274C}\u{2757}\u{2B50}\u{2728}]|\u{FE0F}/u;

/**
 * Prose, as opposed to an identifier, a slug, or a symbol. Requires a run of at
 * least two letters — or a single emoji, which is a word without any — and
 * rejects values that look like code or markup leftovers.
 */
export function looksLikeCopy(raw) {
  const value = raw.trim();
  // The length floor is about identifiers, not glyphs: a lone BMP emoji such as
  // `"✅"` is a single UTF-16 unit, so testing it first ate exactly the strings
  // the rule above was added for (`sourcery-ai` on #1943).
  if (!EMOJI.test(value) && value.length < 2) return false;
  if (!/[A-Za-z]{2}/.test(value) && !EMOJI.test(value)) return false;
  // Operators and JSX/TS syntax that a `>…<` window can straddle — the window
  // spans from a generic's closing bracket or a comparison to the next tag, so
  // it routinely catches type annotations and expressions.
  if (/(&&|\|\||=>|===|!==|\?\.|\$\{)/.test(value)) return false;
  // The tail of a comparison the window opened on. `>=` and `<=` both leave the
  // `=` as the window's first character, so `photos.length >= maxPhotos ? (`
  // arrives here as `= maxPhotos ? (` — an expression, and one the ternary rule
  // below misses because its `:` is past the next `<`.
  //
  // Anchored to that shape rather than to the leading `=` (2026-09-02, issue
  // #1258). `value.startsWith("=")` excused *every* string beginning with an
  // equals sign, which is a sentence as readily as an expression: the tail has
  // to be an operand followed by the `?` the comparison was feeding.
  if (/^=\s*[\w.$[\]]+\s*\?/.test(value)) return false;
  // A type union. `void | Promise` is what `=> void | Promise<void>` leaves
  // behind, and it reached the report five times from one file of server-action
  // props.
  //
  // Anchored to a union of *type-ish tokens* rather than to any spaced pipe
  // (2026-09-02, issue #1258). `/\s\|\s/` excused every sentence carrying one,
  // and a pipe is ordinary prose punctuation — `Book a trip | Blue Mantis
  // Divers` is a page title, `Certified | Nitrox | Rescue` is a badge row, and
  // both went silently untranslated. A union's first token is a lowercase
  // primitive (`void`, `string`) and every token is a bare identifier, which is
  // what separates it from a title: a title's segments carry spaces, and a
  // badge row's first segment is capitalised.
  if (/^[a-z][\w$]*(?:\s*\|\s*[A-Za-z_$][\w$]*)+$/.test(value)) return false;
  // An intersection's next operand. `Pick<RosterSeat, "a"> & Pick<RowNotices, "b">`
  // puts `& Pick` between the first generic's `>` and the second's `<`.
  if (/^&\s*[A-Z][\w$]*$/.test(value)) return false;
  if (value.includes(";")) return false;
  // A ternary: `cond ? a : b`.
  if (/\s\?\s/.test(value) && /\s:\s/.test(value)) return false;
  // The head of a ternary the window cut short: `row.editor ? (` is an arrow
  // body's condition, and its `:` sits past the next `<` (issue #1864). The
  // property-access rule below should excuse it and cannot, because its
  // sentence-punctuation guard reads the ternary's own `? ` as the end of a
  // question. That guard is load-bearing, so this is a rule of its own rather
  // than a looser guard: the whole value is a member expression and a `?`, or a
  // bare identifier, a `?` and the opening parenthesis of the branch. A
  // sentence has a space before its last word and a member expression has none;
  // a bare `Why?` with no parenthesis after it is still a question.
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\s*\?\s*\(?$/.test(value)) return false;
  if (/^[A-Za-z_$][\w$]*\s*\?\s*\($/.test(value)) return false;
  // Property access or a call — `trip.waiverComplete`, `foo()`.
  if (/[a-z]\.[A-Za-z_$][\w$]*/.test(value) && !/[.!?]\s/.test(value)) return false;
  if (/\w\(\s*\)/.test(value)) return false;
  // A bare `name: Type` annotation left over from a generic.
  if (/^\s*\w+\s*:\s*[A-Z]\w*\s*$/.test(value)) return false;
  // A lone identifier, a slug, a path, a class list, a bare HTML entity.
  if (/^[a-z0-9_-]+$/i.test(value) && !/\s/.test(value)) return false;
  if (/^[./#@]/.test(value)) return false;
  if (/^&[a-z]+;$/i.test(value)) return false;
  return true;
}

/**
 * A window whose `>` is an arrow's `=>`. No tag ends in `=`, so the text up to the next `<` is an
 * arrow body (`(name) => asked[name]) ? (`), never a text node.
 */
const opensOnArrow = (source, index) => source[index - 1] === "=";

/** Every hard-coded user-facing string in one file, as `{ line, text }`. */
export function findCopy(source, { isTsx }) {
  const { text: stripped, lineAt } = prepareLinePreservingSource(source);
  const rawLines = source.split("\n");

  const exemptAt = (line) =>
    EXEMPT_LINE.test(rawLines[line] ?? "") || EXEMPT_LINE.test(rawLines[line - 1] ?? "");

  const found = [];
  const record = (index, text) => {
    const line = lineAt(index);
    if (exemptAt(line)) return;
    found.push({ line: line + 1, text: text.trim().slice(0, 60) });
  };

  if (isTsx) {
    for (const match of stripped.matchAll(textNodePattern)) {
      if (opensOnArrow(stripped, match.index)) continue;
      if (looksLikeCopy(match[1])) record(match.index + 1, match[1]);
    }
    for (const match of stripped.matchAll(bracedStringPattern)) {
      const value = match[1] ?? match[2] ?? "";
      if (looksLikeCopy(value)) record(match.index, value);
    }
    for (const match of stripped.matchAll(attributePattern)) {
      const value = match[2] ?? match[3] ?? match[4] ?? "";
      if (looksLikeCopy(value)) record(match.index, `${match[1]}="${value}"`);
    }
  }
  for (const pattern of fallbackStringPatterns) {
    for (const match of stripped.matchAll(pattern)) {
      const value = match[1] ?? match[2] ?? "";
      if (/^[A-Z]/.test(value) && looksLikeCopy(value)) record(match.index, value);
    }
  }
  for (const match of stripped.matchAll(labelMapPropertyPattern)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (looksLikeCopy(value)) record(match.index, `${match[1]}: "${value}"`);
  }
  return found;
}

export const DOMAIN_ROOTS = ["src/lib", "src/db", "src/features"];

export const proseFreeFiles = [
  "src/lib/public-site/marketing.ts",
  "src/lib/public-site/migration-guides.ts",
  "src/lib/demo/demo-roles.ts",
  "src/lib/public-site/feature-pages.ts",
];

const proseLiteralPattern =
  /"([^"\n]*[A-Za-z]{2}[^"\n]*\s[^"\n]*[A-Za-z]{2}[^"\n]*)"|'([^'\n]*[A-Za-z]{2}[^'\n]*\s[^'\n]*[A-Za-z]{2}[^'\n]*)'|`([^`\n]*[A-Za-z]{2}[^`\n]*\s[^`\n]*[A-Za-z]{2}[^`\n]*)`/g;

const DOMAIN_EXEMPT_LINE = /\/\/[^\n]*\bi18n-exempt:\s*[A-Za-z]/;
export const DOMAIN_EXEMPT_FILE = /\/\/[^\n]*\bi18n-exempt-file:\s*[A-Za-z]/;

/**
 * Prose in the domain, as opposed to an identifier, a slug, a code or an all-caps abbreviation
 * (agency and certifying-body codes).
 */
export function domainLooksLikeCopy(raw) {
  const value = raw.trim();
  if (value.length < 2) return false;
  if (!/[A-Za-z]{2}/.test(value)) return false;
  if (/(&&|\|\||=>|===|!==|\?\.|\$\{)/.test(value)) return false;
  if (value.includes(";")) return false;
  if (/[a-z]\.[A-Za-z_$][\w$]*/.test(value) && !/[.!?]\s/.test(value)) return false;
  if (/\w\(\s*\)/.test(value)) return false;
  if (/^[a-z0-9_-]+$/i.test(value) && !/\s/.test(value)) return false;
  if (/^[A-Z0-9_-]+$/.test(value)) return false;
  if (/^[./#@]/.test(value)) return false;
  return true;
}

/**
 * A template with its placeholders taken out when two runs of letters stand outside them: that
 * is a sentence with names dropped in (`${actor} added a note`), where one run is a figure and
 * its unit (`${count} divers`) or a path.
 */
function readableHalfOf(value) {
  if (!value.includes("${")) return value;
  const withoutPlaceholders = value.replace(/\$\{[^}]*\}/g, " ");
  const words = withoutPlaceholders.match(/[A-Za-z]{2,}/g) ?? [];
  return words.length >= 2 ? withoutPlaceholders : value;
}

const domainExemptAt = (rawLines, line) =>
  DOMAIN_EXEMPT_LINE.test(rawLines[line] ?? "") ||
  DOMAIN_EXEMPT_LINE.test(rawLines[line - 1] ?? "");

/** Every hard-coded returned string in one domain file, as `{ line, text }`. */
export function findDomainStrings(source) {
  const { text: stripped, lineAt } = prepareLinePreservingSource(source);
  const rawLines = source.split("\n");
  const found = [];
  for (const match of stripped.matchAll(labelMapPropertyPattern)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (!domainLooksLikeCopy(readableHalfOf(value))) continue;
    const line = lineAt(match.index);
    if (domainExemptAt(rawLines, line)) continue;
    found.push({ line: line + 1, text: `${match[1]}: "${value.trim().slice(0, 60)}"` });
  }
  return found;
}

/** The prose-free rule for key-registry modules — see `proseFreeFiles`. */
export function findProseLiterals(source) {
  const rawLines = source.split("\n");
  const found = [];
  for (const [index, line] of blankComments(source).split("\n").entries()) {
    for (const match of line.matchAll(proseLiteralPattern)) {
      const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!domainLooksLikeCopy(value)) continue;
      if (domainExemptAt(rawLines, index)) continue;
      found.push({ line: index + 1, text: `"${value.slice(0, 60)}"` });
    }
  }
  return found;
}

const notTest = (name) =>
  !name.endsWith(".test.ts") && !name.endsWith(".test.tsx") && !name.endsWith(".d.ts");

export const SCANS = [
  {
    id: "copy",
    roots: guardedRoots,
    include: (name) => (name.endsWith(".tsx") || name.endsWith(".ts")) && notTest(name),
    exemptFile: EXEMPT_FILE,
    find: (source, file) => findCopy(source, { isTsx: file.endsWith(".tsx") }),
  },
  {
    id: "domain-strings",
    roots: DOMAIN_ROOTS,
    include: (name) => name.endsWith(".ts") && notTest(name),
    exemptFile: DOMAIN_EXEMPT_FILE,
    find: (source) => findDomainStrings(source),
  },
];

async function scan({ roots, include, exemptFile, find }) {
  const details = new Map();
  for (const root of roots) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (_relativePath, entry) => include(entry.name),
    );
    for (const file of files) {
      const source = await readFile(path.join(ROOT, file), "utf8");
      if (exemptFile.test(source)) continue;
      const found = find(source, file);
      if (found.length > 0) details.set(file, found);
    }
  }
  return details;
}

async function proseFreeProblems() {
  const problems = [];
  for (const file of proseFreeFiles) {
    let source;
    try {
      source = await readFile(path.join(ROOT, file), "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
    for (const hit of findProseLiterals(source)) {
      problems.push(
        `${file}:${hit.line}: prose literal ${hit.text} in a key-registry module. These files hold message-bundle keys and structure only — move the words into src/i18n/locales/<locale>/diver.json, or content/<section>.json for the marketing and switching pages (every locale), or mark a genuine non-language literal with \`// i18n-exempt: reason\`.`,
      );
    }
  }
  return problems;
}

const sampled = (file, hits) =>
  hits
    .slice(0, 5)
    .map((hit) => `\n    ${file}:${hit.line}  ${hit.text}`)
    .join("");

async function domainProblems(details) {
  const counts = new Map([...details].map(([file, hits]) => [file, hits.length]));
  const { counts: baseline, exists } = await readCounts(ROOT, "domain-strings");
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: "domain-strings",
        script: "check-copy",
        counts,
        allowed: baseline,
        exists,
        note: "English strings returned from src/lib or src/db, per file. Written by `node scripts/check-copy.mjs --write`. This number may only go down — see scripts/check-copy.mjs.",
        refusal: "The ratchet only turns one way — extract the strings instead",
        absorb,
        summary: (files, total) => `${files} files, ${total} strings still to extract`,
      }),
    );
  }
  const problems = await proseFreeProblems();
  for (const [file, count] of counts) {
    const allowed = baseline[file];
    if (allowed === undefined) {
      problems.push(
        `${file}: ${count} returned string${count === 1 ? "" : "s"} in a file with no baseline entry.${sampled(file, details.get(file))}`,
      );
    } else if (count > allowed) {
      problems.push(
        `${file}: ${count} returned strings, baseline allows ${allowed}. Return a code instead of raising the number.`,
      );
    } else if (count < allowed) {
      problems.push(
        `${file}: down to ${count} from ${allowed} — lower the baseline in this change (\`node scripts/check-copy.mjs --write\`).`,
      );
    }
  }
  for (const file of Object.keys(baseline)) {
    if (!counts.has(file)) {
      problems.push(
        `${file}: fully extracted or gone — remove its baseline entry (\`node scripts/check-copy.mjs --write\`).`,
      );
    }
  }
  return problems;
}

async function main() {
  const [copy, domain] = await Promise.all(SCANS.map(scan));

  const reportIndex = process.argv.indexOf("--report");
  if (reportIndex !== -1) {
    const prefix = process.argv[reportIndex + 1] ?? "";
    let shown = 0;
    const all = [...copy, ...domain].sort(([a], [b]) => a.localeCompare(b));
    for (const [file, hits] of all) {
      if (!file.startsWith(prefix)) continue;
      console.log(`\n${file} (${hits.length})`);
      for (const hit of hits) console.log(`  ${hit.line}\t${hit.text}`);
      shown += hits.length;
    }
    console.log(`\n${shown} hard-coded strings under "${prefix || "src"}"`);
    process.exit(0);
  }

  const failures = [];
  if (copy.size > 0) {
    const violations = [...copy].map(
      ([file, hits]) =>
        `${file}: ${hits.length} hard-coded user-facing string${hits.length === 1 ? "" : "s"}.${sampled(file, hits)}`,
    );
    failures.push(
      `Hard-coded copy violations:\n${violations.map((v) => `- ${v}`).join("\n")}\nUser-facing copy comes from a message bundle: src/i18n/locales/<locale>/diver.json for divers, content/<section>.json for DiveDay's marketing and switching pages, staff/<namespace>.json for staff. See the i18n-copy skill.`,
    );
  }
  const domainViolations = await domainProblems(domain);
  if (domainViolations.length > 0) {
    failures.push(
      `Domain-layer copy violations:\n${domainViolations.map((v) => `- ${v}`).join("\n")}\nsrc/lib and src/db return codes, not sentences — the caller in src/app/src/components resolves the code into a message-bundle key. See ADR 20260731-domain-layer-copy-leaks and the i18n-copy skill.`,
    );
  }
  if (failures.length > 0) {
    console.error(failures.join("\n\n"));
    process.exit(1);
  }

  const remaining = [...domain.values()].reduce((sum, hits) => sum + hits.length, 0);
  console.log(
    `copy: no hard-coded user-facing copy; ${remaining} domain string${remaining === 1 ? "" : "s"} across ${domain.size} files still to extract`,
  );
}

if (import.meta.main) await main();
