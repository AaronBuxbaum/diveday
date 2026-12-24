// **The constitution's one index.** Every written rule a machine holds is one row here: its id,
// the sentence it holds, the sources that decided it (ADRs, human decisions, issues), and its
// holder, the file that goes red when the rule breaks.
//
// A holder takes one of two shapes. A **guard** is a `scripts/check-*.mjs` that `pnpm check:repo`
// spawns, found by the `@guard <id>` line in its own header; `pnpm check:repo <id>` runs one. A
// **rule test** is a source-text test the Vitest `guards` project collects
// (`src/test/projects.ts`); `pnpm test:guards` runs them. No row is written by hand: the sentence
// is the first sentence of the holder's own header comment, and the sources are the ids that
// header cites, so a rule's reasoning lives once, beside its code. A script named `check-*.mjs`
// that is not a guard says so with `@guard-off <why>`; one that says neither is refused.
//
// `node scripts/check-repo.mjs --list` prints the index. `scripts/check-agents.mjs` refuses a row
// whose holder is missing, has no header sentence, or cites an ADR or human decision that does
// not exist. No document states how many rules there are; the index is the count.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMENT = /^\s*(?:\/\/+|\/\*+|\*+\/?)/;
const SKIPPED = /^\s*(?:$|#!|import\b|export\s.*\bfrom\b|\}\s*from\b|from\b|[\w$]+,$)/;

/**
 * The first sentence of a file's header comment: the first comment block above any code, skipping
 * a shebang and the imports. Markdown bold is kept; an empty string means the file has no header.
 */
export function headerSentence(source) {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !COMMENT.test(lines[i])) {
    if (!SKIPPED.test(lines[i])) return "";
    i += 1;
  }
  const words = [];
  for (; i < lines.length && COMMENT.test(lines[i]); i += 1) {
    const text = lines[i]
      .replace(COMMENT, "")
      .replace(/\*\/\s*$/, "")
      .trim();
    if (!text && words.length) break;
    if (text) words.push(text);
  }
  const paragraph = words.join(" ");
  return paragraph.match(/^(.+?[.!?]\**)(?:\s|$)/)?.[1] ?? paragraph;
}

/** The ADR ids, human-decision ids and issue numbers a header cites. */
export function citedSources(header) {
  const adrs = [...header.matchAll(/\bADR[- ](\d{4}-[a-z0-9-]+|\d{8}-[a-z0-9-]+)/g)].map(
    (m) => `ADR ${m[1]}`,
  );
  const decisions = [...header.matchAll(/\b(H-\d{8}-[a-z0-9-]+)/g)].map((m) => m[1]);
  const issues = [...header.matchAll(/\bissue #?(\d+)/gi)].map((m) => `#${m[1]}`);
  return [...new Set([...adrs, ...decisions, ...issues])];
}

/** The lines of the leading comment block, the part `citedSources` and `headerTags` read. */
function headerLines(source) {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !COMMENT.test(lines[i]) && SKIPPED.test(lines[i])) i += 1;
  const block = [];
  for (; i < lines.length && COMMENT.test(lines[i]); i += 1) block.push(lines[i]);
  return block;
}

/** The values of every `@<name> <value>` line in a file's header. */
export function headerTags(source, name) {
  const tag = new RegExp(`^@${name}[ \\t]+(\\S.*)$`);
  return headerLines(source).flatMap((line) => {
    const value = line
      .replace(COMMENT, "")
      .replace(/\*\/\s*$/, "")
      .trim()
      .match(tag)?.[1];
    return value ? [value] : [];
  });
}

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

/**
 * Every guard `pnpm check:repo` spawns, as `[id, script]` sorted by id. It throws rather than
 * skip a `check-*.mjs` it cannot place, so a guard whose tag is lost cannot stop running quietly.
 */
export function discoverGuards(dir = SCRIPTS) {
  const guards = new Map();
  const problems = [];
  for (const file of readdirSync(dir).sort()) {
    if (!/^check-.*\.mjs$/.test(file) || file.endsWith(".test.mjs")) continue;
    const source = readFileSync(path.join(dir, file), "utf8");
    const ids = headerTags(source, "guard");
    if (ids.length + headerTags(source, "guard-off").length !== 1) {
      problems.push(`${file}: its header needs one of \`@guard <id>\` or \`@guard-off <why>\``);
      continue;
    }
    for (const id of ids) {
      if (guards.has(id)) problems.push(`${file}: ${guards.get(id)} is already \`@guard ${id}\``);
      guards.set(id, file);
    }
  }
  if (problems.length > 0) throw new Error(`rules registry:\n${problems.join("\n")}`);
  return [...guards].sort(([a], [b]) => a.localeCompare(b));
}

export const GUARDS = discoverGuards();

/**
 * The path-scoped rule file (`.claude/rules/<name>.md`) each machine holder belongs to, read from
 * the `@rule` line of every guard and every GritQL rule in `scripts/lint-rules/`.
 */
export function discoverRuleFiles(dir = SCRIPTS, guards = discoverGuards(dir)) {
  const grit = readdirSync(path.join(dir, "lint-rules"))
    .filter((file) => file.endsWith(".grit"))
    .map((file) => [file.slice(0, -".grit".length), `lint-rules/${file}`]);
  const assignment = {};
  for (const [id, file] of [...guards, ...grit]) {
    for (const name of headerTags(readFileSync(path.join(dir, file), "utf8"), "rule")) {
      assignment[name] ??= [];
      assignment[name].push(id);
    }
  }
  return Object.fromEntries(Object.entries(assignment).sort(([a], [b]) => a.localeCompare(b)));
}

export const RULE_FILES = discoverRuleFiles();

/** The rule tests: every file the Vitest `guards` project collects. */
export async function ruleTestFiles(root) {
  // `src/test/projects.ts` is TypeScript that Node strips on import; the "add type: module" notice
  // it prints is noise in every guard's output.
  process.removeAllListeners("warning");
  const { partitionTestFiles } = await import(path.join(root, "src/test/projects.ts"));
  return partitionTestFiles(root).guards;
}

/** One row per rule: `{ id, kind, holder, sentence, sources }`. */
export async function rulesRegistry(root = process.cwd()) {
  const rows = [
    ...GUARDS.map(([id, script]) => ({ id, kind: "guard", holder: `scripts/${script}` })),
    ...(await ruleTestFiles(root)).map((holder) => ({
      id: path.basename(holder).replace(/\.test\.ts$/, ""),
      kind: "rule test",
      holder,
    })),
  ];
  return rows.map((row) => {
    const file = path.join(root, row.holder);
    const source = existsSync(file) ? readFileSync(file, "utf8") : null;
    return {
      ...row,
      exists: source !== null,
      sentence: source === null ? "" : headerSentence(source),
      sources: source === null ? [] : citedSources(headerLines(source).join(" ")),
    };
  });
}

/** Where a cited source lives, or null for one that names no file (an issue). */
function sourcePath(source) {
  if (source.startsWith("ADR ")) return `docs/architecture/decisions/${source.slice(4)}.md`;
  if (source.startsWith("H-")) return `docs/product/human-decisions/${source}.md`;
  return null;
}

/** Every row whose holder is missing, unexplained, or cites a decision that does not exist. */
export function registryProblems(rows, root = process.cwd()) {
  const problems = [];
  const ids = new Set();
  for (const row of rows) {
    if (ids.has(row.id)) problems.push(`rules registry: two rows are named "${row.id}"`);
    ids.add(row.id);
    if (!row.exists) {
      problems.push(`rules registry: ${row.id}'s holder ${row.holder} does not exist`);
      continue;
    }
    if (!row.sentence)
      problems.push(
        `rules registry: ${row.holder} has no header comment; open it with the sentence it holds`,
      );
    for (const source of row.sources) {
      const file = sourcePath(source);
      if (file && !existsSync(path.join(root, file)))
        problems.push(`rules registry: ${row.holder} cites ${source}, but ${file} does not exist`);
    }
  }
  return problems;
}

/** The index as a Markdown table, for `check-repo.mjs --list`. */
export function renderRegistry(rows) {
  const cell = (text) => text.replaceAll("|", "\\|");
  return [
    "| Rule | Kind | Holds | Sources | Holder |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.id} | ${row.kind} | ${cell(row.sentence)} | ${row.sources.join(", ") || "none"} | \`${row.holder}\` |`,
    ),
  ].join("\n");
}
