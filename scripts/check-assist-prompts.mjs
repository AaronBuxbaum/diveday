import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

/**
 * **No medical answer can reach a Claude prompt** (ADR 20261018-claude-assists,
 * security review N2 on L1).
 *
 * The plan's rule is that medical answers are never sent to Anthropic, and
 * nothing in the seam can enforce it: `runAssist` sends whatever `content` and
 * `context` its caller built. So the guard is on what a prompt-building module
 * can *reach*. A module that builds or sends a prompt is one under
 * `src/lib/ai/assists/` (the prompts), a `src/db/*assist*.ts` module, or any
 * module that names `runAssist` or `runAssistOutcome`, or imports the seam
 * (`@/db/assists`, `./assists`) by alias or relative path (security review
 * L3, B1). None may import a medical reader: a module
 * whose path names `medical` or `questionnaire`, the waiver-records schema,
 * or the waiver module that reads the answers. Nor may it take the waiver
 * records table (`waiverRecords`) out of the schema barrel (`./schema`,
 * `@/db/schema`), which is how every db module imports tables, or name the
 * answer columns (`medicalAnswers`, `medical_answers`) or the crew's medical
 * alert (`medicalAlert`, `medical_alert`, `draftMedicalAlert`), which is
 * medical-class data too (glossary, "Medical alert for the crew"). What a call
 * sends is kept 30 days (ADR 20261023-claude-call-content), so this is also
 * what keeps medical data out of `claude_call_content`.
 *
 * Left alone: test files, and every module that does not build a prompt.
 *
 * @guard assist-prompts
 * @rule domain
 */
const ROOT = process.cwd();
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const IMPORT =
  /\b(?:import|export)\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
// A caller of the seam by any spelling: the call itself, or the module by its
// alias or a relative path. `src/db/*.ts` imports it as `./assists`, which an
// alias-only pattern missed (security review L2, B1).
const SENDS = /\b(?:runAssist|runAssistOutcome)\b|["'](?:@\/db|\.\.?(?:\/\.\.)*)\/assists["']/;
// A db module named for the assists builds their inputs, whatever it imports.
const ASSIST_DB_MODULE = /^src\/db\/[^/]*assist[^/]*\.[cm]?[jt]sx?$/;
const MEDICAL_SPECIFIER =
  /medical|questionnaire|waiver-records|(?:@\/lib|@\/db|@\/features|^\.\.?(?:\/\.\.)*)\/waivers$/i;
const MEDICAL_NAME = /\bmedical_?answers\b|\b(?:draft_?)?medical_?alerts?\b/i;
// The schema barrel, or one of its modules: where a db module takes its tables.
const SCHEMA_SPECIFIER = /(?:^|\/)schema(?:\/[\w-]+)?$/;
// Tables a prompt module may not take from it: the one that holds the answers
// and the crew's medical alert.
const MEDICAL_TABLE = /\bwaiverRecords\b/;
const PROMPT_ROOTS = [
  "src/lib/ai/assists/",
  "src/features/ai/assists/",
  "src/features/gear/bench-note.ts",
  "src/features/bookings/booking-request.ts",
  "src/features/certifications/cert-scan.ts",
  "src/features/ai/description-draft.ts",
  "src/features/reports/monday-summary.ts",
  "src/features/after-the-dive/recap-line.ts",
  "src/features/gear/rental-note.ts",
  "src/features/after-the-dive/review-flags.ts",
  "src/features/after-the-dive/review-themes.ts",
  "src/features/people/same-person.ts",
  "src/features/sites/site-brief.ts",
  "src/features/waivers/waiver-draft.ts",
  "src/features/ai/website-reading.ts",
];
const PROMPTS = PROMPT_ROOTS.join(" or ");
// An assist concept in any area (a folder or a one-file concept), or an assist file in a concept folder.
const ASSIST_FEATURE_MODULE =
  /^src\/features\/[^/]+\/(?:[^/]*assist[^/]*(?:\/|\.ts$)|[^/]+\/[^/]*assist[^/]*\.ts$)/;

async function walk(relative) {
  let entries;
  try {
    entries = await readdir(path.join(ROOT, relative), { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(child)));
    else if (SOURCE.test(entry.name) && !TEST.test(entry.name)) files.push(child);
  }
  return files;
}

const violations = [];
let scanned = 0;
for (const file of await walk("src")) {
  const text = await readFile(path.join(ROOT, file), "utf8");
  if (
    !PROMPT_ROOTS.some((prefix) => file.startsWith(prefix)) &&
    !ASSIST_DB_MODULE.test(file) &&
    !ASSIST_FEATURE_MODULE.test(file) &&
    !SENDS.test(text)
  )
    continue;
  // The seam itself, and the schema barrel (whose `./assists` is the usage table).
  if (file === "src/features/ai/assists/store.ts" || file.startsWith("src/db/schema/")) continue;
  scanned += 1;
  for (const match of text.matchAll(IMPORT)) {
    const specifier = match[1] ?? match[2] ?? "";
    const line = text.slice(0, match.index).split("\n").length;
    if (SCHEMA_SPECIFIER.test(specifier) && MEDICAL_TABLE.test(match[0])) {
      violations.push(`${file}:${line}: imports waiverRecords from ${specifier}`);
      continue;
    }
    if (!MEDICAL_SPECIFIER.test(specifier)) continue;
    violations.push(`${file}:${line}: imports ${specifier}`);
  }
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (MEDICAL_NAME.test(line)) violations.push(`${file}:${index + 1}: names medical data`);
  });
}

/**
 * **The index of everything DiveDay sends Claude** (`src/features/ai/README.md`):
 * every feature key a sender or a `*_FEATURE` constant names has one row, every
 * row names a key something sends, and every prompt file a row names exists.
 * A key is a snake_case literal on a line that names `feature` in a module that
 * sends (not one a comparison tests), or a `*_FEATURE = "…"` constant anywhere.
 */
const INDEX_FILE = "src/features/ai/README.md";
const INDEX = /<!-- assist-index:start -->([\s\S]*?)<!-- assist-index:end -->/;
const KEY_LITERAL = /["']([a-z][a-z0-9_]{1,47})["']/g;
const indexText = await readFile(path.join(ROOT, INDEX_FILE), "utf8").catch(() => null);
const indexProblems = [];
if (indexText !== null) {
  const sentKeys = new Map();
  for (const file of await walk("src")) {
    const text = await readFile(path.join(ROOT, file), "utf8");
    const sends =
      SENDS.test(text) &&
      file !== "src/features/ai/assists/store.ts" &&
      !file.startsWith("src/db/schema/");
    text.split("\n").forEach((line) => {
      const constant = /\b[A-Z][A-Z0-9_]*_FEATURE\s*=/.test(line);
      if (!constant && !(sends && /\bfeature\s*:/.test(line))) return;
      if (/^\s*(?:\*|\/\/)/.test(line)) return;
      for (const match of line.matchAll(KEY_LITERAL)) {
        // The value a ternary compares, not a key it chooses.
        if (/[!=]==?\s*$/.test(line.slice(0, match.index))) continue;
        if (!sentKeys.has(match[1])) sentKeys.set(match[1], file);
      }
    });
  }
  const rows = new Map();
  for (const row of INDEX.exec(indexText)?.[1].split("\n") ?? []) {
    const cells = /^\|\s*`([a-z0-9_]+)`\s*\|\s*`([^`]+)`\s*\|/.exec(row.trim());
    if (cells) rows.set(cells[1], cells[2]);
  }
  for (const [key, file] of sentKeys) {
    if (!rows.has(key))
      indexProblems.push(`${file}: sends "${key}", which has no row in ${INDEX_FILE}`);
  }
  for (const [key, prompt] of rows) {
    if (!sentKeys.has(key))
      indexProblems.push(`${INDEX_FILE}: "${key}" has a row, but nothing sends it`);
    const exists = await readFile(path.join(ROOT, prompt), "utf8").then(
      () => true,
      () => false,
    );
    if (!exists)
      indexProblems.push(`${INDEX_FILE}: "${key}" names ${prompt}, which does not exist`);
  }
}

if (indexProblems.length > 0) {
  console.error(
    `assist-prompts: the index of what DiveDay sends Claude is out of date:\n${indexProblems.map((v) => `- ${v}`).join("\n")}`,
  );
  process.exit(1);
}

if (violations.length > 0) {
  console.error(
    `assist-prompts: ${violations.length} way(s) a medical answer could reach a Claude prompt. A module that builds or sends a prompt (under ${PROMPTS}, a src/db/*assist* module, or calling runAssist or runAssistOutcome) must not read medical data:\n${violations.map((v) => `- ${v}`).join("\n")}`,
  );
  process.exit(1);
}

console.log(
  `assist-prompts: ${scanned} prompt module(s), none reads medical data${indexText === null ? "" : "; every assist key is in the index"}`,
);
