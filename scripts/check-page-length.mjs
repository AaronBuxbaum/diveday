import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { judgeFileTag, judgeTags } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";
import { LARGE_FILE_LINES } from "./guard-read.mjs";
import { bodySpecifier, declaredBody } from "./staff-page-declaration.mjs";

/**
 * A route stays thin: no `page.tsx` under `src/app` grows past {@link PAGE_LINE_LIMIT} lines, and
 * no top-level function anywhere in the app's source grows past {@link FUNCTION_LINE_LIMIT}.
 *
 * AGENTS.md says routes in `src/app/` stay thin and `pnpm check:repo architecture` enforces the
 * dependency *direction*, but nothing measured thinness. The 2026-10-07 audit counted 37 of 83
 * `page.tsx` files over 300 lines and eight over 1,000 — domain logic, Drizzle queries and a
 * dozen local components living in the route file, where the architecture guard cannot see
 * them. A page that size is also one an agent cannot read whole (`scripts/guard-read.mjs`
 * refuses a file over {@link FILE_LINE_LIMIT} lines without a range), so every edit to it
 * starts blind.
 *
 * ### Fixed limits
 *
 * No half stores a count. A page over the limit fails, as does a staff page that is not a
 * `staffPage` declaration. A function or a file over its limit fails unless it says why
 * (`length-ok:` above the function, `file-length-ok:` in the file), and even then stops at a
 * second ceiling.
 *
 * The fix for a red count is never to compress a page's formatting. Move a section into a
 * sibling `_components/` file, a query into `src/db`, a rule into `src/lib`.
 *
 * ### The function half
 *
 * Guarding `page.tsx` alone moved the monolith rather than stopping it: the 2026-10-10 review
 * found the weight had gone into `_components/*.tsx` and `actions.ts`, where the first half of
 * this guard cannot see it — `PrepBody` was one 1,322-line render function, `RosterRow` 1,142,
 * `OfflineManifestView` 1,083, each a safety surface an agent could not read whole. So the same
 * guard also measures every top-level function under {@link FUNCTION_ROOTS} (tests excluded),
 * keyed `<file>#<name>`, and refuses a new one over {@link FUNCTION_LINE_LIMIT}; one already over
 * carries `length-ok: <why>` and may reach {@link FUNCTION_CEILING}.
 *
 * A function is measured off the formatter's layout rather than a parse: TypeScript 7 no longer
 * exports a parser to JavaScript (see `scripts/check-db-concurrency.mjs`'s header), and Biome
 * guarantees what the measure leans on — a top-level declaration starts in column 0 and every
 * line inside it is indented, except the lines that close something (`}) {` after a
 * destructured parameter list, the final `}` or `});`). {@link measureFunctions} reads a
 * declaration from its first line to the first column-0 line that only closes. The one shape it
 * misreads is a multi-line template literal whose body starts in column 0, which ends the
 * function early: it can under-count, never over-count, and nothing over the limit does it today.
 *
 * A function is charged for its **code lines** only: blank lines and comment lines (`//`,
 * `/* … *\/` blocks, JSX `{/* … *\/}`) are left out ({@link countCodeLines}). The 2026-10-13
 * review found the line count charging this repository's documentation habit as complexity: of
 * nineteen functions over 400 lines, seven were over in code, `OfflineManifestManager` was a
 * third comment, and one commit rewrapped comments to fit the limit. So the limit is
 * {@link FUNCTION_LINE_LIMIT} code lines, and a comment never costs a split.
 *
 * ### The file half
 *
 * A function-only limit is met by splitting inside the file, so every file under
 * {@link FILE_ROOTS} (and every test file under {@link TEST_ROOTS}) over {@link FILE_LINE_LIMIT}
 * physical lines, the number `scripts/guard-read.mjs` refuses to hand an agent whole, carries
 * `file-length-ok: <why>` and stops at {@link FILE_CEILING}. `src/content` is data and left out.
 *
 * ### The surface half
 *
 * A split keeps the total, so each diver surface in {@link SURFACES} (the shop's public site and
 * the links a diver opens from an email) has a fixed limit on its non-test lines.
 *
 * ### Near the limit
 *
 * A split that stops at the line leaves the next edit to break the limit, and the agent who
 * makes that edit pays for the split. Every half prints a warning (not a failure) for an
 * untagged entry within {@link NEAR_LIMIT_BAND} of its limit, so a session knows before it
 * edits, and a split aims well under: 350 lines for a page, 120 code lines for a function.
 *
 * @guard page-length
 * @rule surfaces
 */

const ROOT = process.cwd();
const GUARD = "page-length";
export const PAGE_LINE_LIMIT = 400;
const GUARDED_ROOT = "src/app";
const PAGE_FILES = new Set(["page.tsx", "page-body.tsx"]);

const DECLARATION_GUARD = "staff-page-declarations";
const STAFF_ROOT = "src/app/shop";
const DECLARATION_ADVICE = {
  over: 'A staff page is a declaration: `export default staffPage(Body, { allow, refusal, uuids })` with `Body` imported from "./page-body" (src/app/shop/[shopSlug]/_components/declare-staff-page.ts).',
};

const FUNCTION_GUARD = "function-length";
/** Code lines: blank and comment lines are not counted ({@link countCodeLines}). */
export const FUNCTION_LINE_LIMIT = 150;
/** The most a tagged function may reach. */
export const FUNCTION_CEILING = 300;
export const FUNCTION_ROOTS = ["src/app", "src/components", "src/features", "src/db", "src/lib"];
const SOURCE_FILE = /\.(?:ts|tsx|mjs|js)$/;
const TEST_FILE = /\.test\.(?:ts|tsx|mjs|js)$/;

const FILE_GUARD = "file-length";
/** The read guard's own number: a file over it is never handed to an agent whole. */
export const FILE_LINE_LIMIT = LARGE_FILE_LINES;
/** The most a tagged file may reach. */
export const FILE_CEILING = 2800;
/** Source files (tests excluded) measured whole; every test file under {@link TEST_ROOTS} too. */
export const FILE_ROOTS = [
  "src/app",
  "src/components",
  "src/db",
  "src/lib",
  "src/features",
  "src/i18n",
  "src/worker",
  "e2e",
  "scripts",
];
/** Every test file under these is measured too. */
const TEST_ROOTS = ["src", "scripts"];

const SURFACE_GUARD = "surface-size";
export const SURFACE_LIMITS = { "src/app/s": 20_000, "src/app/(token)": 22_000 };
export const SURFACES = Object.keys(SURFACE_LIMITS);
const SURFACE_FILE = /\.(?:ts|tsx|mjs|js|css)$/;
const SURFACE_SKIPPED = /\.test\.(?:ts|tsx|mjs|js)$|\.test-support\.ts$|\.stories\.tsx$/;
/** Workflows are measured too: a CI file past the line is one an agent edits blind as well. */
const WORKFLOW_ROOT = ".github/workflows";

/** An unbanked entry this close to its limit is warned about, never refused. */
export const NEAR_LIMIT_BAND = 20;

/** `function Name(`, with any of `export`, `default`, `async` in front. */
const FUNCTION_DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s*([A-Za-z_$][\w$]*)?\s*[<(]/;
/** `const Name = <initializer>` — the initializer is tested by {@link FUNCTION_INITIALIZER}. */
const BINDING = /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*).*?\s=\s(.*)$/;
/**
 * An initializer that is a function: an arrow, a `function` expression, or one of those handed
 * straight to a wrapper (`cache(async (…) => {`, `memo(function Row(…) {`).
 */
const FUNCTION_INITIALIZER =
  /^(?:[A-Za-z_$][\w$.]*\()?(?:async\s+)?(?:function\b|\(|<[A-Za-z_$]|[A-Za-z_$][\w$]*\s*=>)/;
/** A column-0 line that only closes: `}`, `});`, `})`, `];` — the end of the declaration. */
const TERMINAL_CLOSER = /^[}\])][\s)\]};,]*$/;

/**
 * How many of `lines` are code: not blank, not inside a block comment, not a `//` line, not a
 * JSX `{/* … *\/}` line. Line-based, like the rest of this guard: a comment trailing code on the
 * same line counts as code, and a line that closes a block comment and then carries code counts.
 *
 * @param {string[]} lines
 */
export function countCodeLines(lines) {
  let code = 0;
  let inBlock = false;
  for (const raw of lines) {
    let text = raw.trim();
    if (inBlock) {
      const close = text.indexOf("*/");
      if (close === -1) continue;
      inBlock = false;
      text = text
        .slice(close + 2)
        .replace(/^\}/, "")
        .trim();
    }
    while (text.startsWith("/*") || text.startsWith("{/*")) {
      const open = text.indexOf("/*");
      const close = text.indexOf("*/", open + 2);
      if (close === -1) {
        inBlock = true;
        text = "";
        break;
      }
      text = text
        .slice(close + 2)
        .replace(/^\}/, "")
        .trim();
    }
    if (text.length === 0 || text.startsWith("//")) continue;
    code++;
  }
  return code;
}

/**
 * Every top-level function in a source file, as `{ name, line, lines, code }`: `lines` from its
 * first line to its last, `code` the ones {@link countCodeLines} counts.
 *
 * A declaration ends at the first column-0 line that only closes. A column-0 line that closes
 * and opens (`}: Props) {`) is still the signature; any other column-0 line is the next
 * statement, so a declaration that never reached a closer (`const f = (a) =>` and an indented
 * body) ends on the last non-blank line before it.
 */
export function measureFunctions(source) {
  const lines = source.split("\n");
  const functions = [];
  for (let start = 0; start < lines.length; start++) {
    const text = lines[start];
    let name;
    const declaration = FUNCTION_DECLARATION.exec(text);
    if (declaration) name = declaration[1] ?? "default";
    else {
      const binding = BINDING.exec(text);
      if (!binding || !FUNCTION_INITIALIZER.test(binding[2])) continue;
      name = binding[1];
    }
    let end = start;
    for (let next = start + 1; next < lines.length; next++) {
      const line = lines[next];
      if (line.length === 0 || /^\s/.test(line)) {
        if (line.trim().length > 0) end = next;
        continue;
      }
      if (TERMINAL_CLOSER.test(line)) {
        end = next;
        break;
      }
      if (/^[}\])]/.test(line)) {
        end = next;
        continue;
      }
      break;
    }
    functions.push({
      name,
      line: start + 1,
      lines: end - start + 1,
      code: countCodeLines(lines.slice(start, end + 1)),
    });
    start = end;
  }
  return functions;
}

/**
 * Every function's code lines keyed `<file>#<name>`; a name declared twice keeps its longest.
 */
export function functionCounts(files) {
  const counts = new Map();
  for (const [file, source] of files) {
    for (const { name, code } of measureFunctions(source)) {
      const key = `${file}#${name}`;
      counts.set(key, Math.max(counts.get(key) ?? 0, code));
    }
  }
  return counts;
}

/** Lines as an editor numbers them: a trailing newline does not open another line. */
export function countLines(source) {
  if (source.length === 0) return 0;
  const lines = source.split("\n").length;
  return source.endsWith("\n") ? lines - 1 : lines;
}

export const lineCount = countLines;

export function compareSurfaces(totals, limits = SURFACE_LIMITS) {
  return [...totals]
    .filter(([surface, total]) => total > limits[surface])
    .map(
      ([surface, total]) =>
        `${surface}: ${total} lines, over its ${limits[surface]}-line limit. Delete what the change made unneeded.`,
    );
}

/** Every page over the limit. */
export function comparePageLengths(counts, limit = PAGE_LINE_LIMIT) {
  return [...counts]
    .filter(([, lines]) => lines > limit)
    .map(
      ([file, lines]) =>
        `${file}: ${lines} lines, over the ${limit}-line limit. Move a section into _components/, a query into src/db, a rule into src/lib.`,
    );
}

export function judgeFunctions(file, source) {
  const long = measureFunctions(source).filter(({ code }) => code > FUNCTION_LINE_LIMIT);
  const split = "Split it along its sections into named functions or sibling components";
  return [
    ...judgeTags({
      file,
      source,
      guard: "length",
      breaches: long.map(({ name, line, code }) => ({
        line,
        message: `${name} is ${code} code lines, over the ${FUNCTION_LINE_LIMIT}-line limit. ${split}.`,
      })),
    }),
    ...long
      .filter(({ code }) => code > FUNCTION_CEILING)
      .map(
        ({ name, line, code }) =>
          `${file}:${line}: ${name} is ${code} code lines; no tag allows more than ${FUNCTION_CEILING}. ${split}.`,
      ),
  ];
}

export function judgeFileLength(file, source) {
  const lines = countLines(source);
  const split = "Move a component, a group of helpers or a describe block into a sibling file";
  const problems = judgeFileTag({
    file,
    source,
    guard: "file-length",
    hash: file.endsWith(".yml"),
    breach:
      lines > FILE_LINE_LIMIT
        ? `${lines} lines, over the ${FILE_LINE_LIMIT}-line limit. ${split}.`
        : null,
  });
  if (lines > FILE_CEILING) {
    problems.push(`${file}: ${lines} lines; no tag allows more than ${FILE_CEILING}. ${split}.`);
  }
  return problems;
}

/**
 * Untagged entries within {@link NEAR_LIMIT_BAND} of the limit, longest first, as warnings.
 * They pass; the warning tells the next session to split before it adds, not after.
 */
export function nearLimit(counts, limit, band = NEAR_LIMIT_BAND) {
  return [...counts.entries()]
    .filter(([, lines]) => lines <= limit && lines > limit - band)
    .sort(([, a], [, b]) => b - a)
    .map(([key, lines]) => `${key}: ${lines} of ${limit} — split it before you add to it.`);
}

const listDirectory = (relativeDirectory) =>
  readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true });

async function walk(relativeDirectory, wanted = (name) => name === "page.tsx") {
  return filesUnder(relativeDirectory, listDirectory, (_relativePath, entry) => wanted(entry.name));
}

const posix = (file) => file.split(path.sep).join("/");

const STAFF_PAGE_FLOOR = 40;

export function declarationProblems(counts) {
  const brokenWalk =
    counts.size < STAFF_PAGE_FLOOR
      ? [`found only ${counts.size} staff pages under ${STAFF_ROOT}; the walk is broken`]
      : [];
  return [...brokenWalk, ...compareDeclarations(counts)];
}

export function compareDeclarations(counts) {
  return [...counts]
    .filter(([, undeclared]) => undeclared > 0)
    .map(([file]) => `${file}: not a staffPage declaration. ${DECLARATION_ADVICE.over}`);
}

export function isStaffPageDeclaration(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return declaredBody(code) !== null && bodySpecifier(code) === "./page-body";
}

async function measureDeclarations() {
  const undeclared = new Map();
  for (const file of await walk(STAFF_ROOT)) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    undeclared.set(posix(file), isStaffPageDeclaration(source) ? 0 : 1);
  }
  return undeclared;
}

async function measurePages() {
  const counts = new Map();
  for (const file of await walk(GUARDED_ROOT, (name) => PAGE_FILES.has(name))) {
    counts.set(posix(file), countLines(await readFile(path.join(ROOT, file), "utf8")));
  }
  return counts;
}

async function heldByLength() {
  const source = (name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name);
  const files = [];
  for (const root of FILE_ROOTS) files.push(...(await walk(root, source)));
  for (const root of TEST_ROOTS) files.push(...(await walk(root, (name) => TEST_FILE.test(name))));
  files.push(...(await walk(WORKFLOW_ROOT, (name) => name.endsWith(".yml"))));
  return read(new Set(files));
}

async function read(files) {
  const sources = [];
  for (const file of files) {
    sources.push([posix(file), await readFile(path.join(ROOT, file), "utf8")]);
  }
  return sources;
}

async function heldFunctions() {
  const files = [];
  for (const root of FUNCTION_ROOTS) {
    const wanted = (name) => SOURCE_FILE.test(name) && !TEST_FILE.test(name);
    files.push(...(await walk(root, wanted)));
  }
  return read(files);
}

async function measureSurfaces() {
  const totals = new Map();
  for (const surface of SURFACES) {
    const wanted = (name) => SURFACE_FILE.test(name) && !SURFACE_SKIPPED.test(name);
    let total = 0;
    for (const file of await walk(surface, wanted)) {
      total += countLines(await readFile(path.join(ROOT, file), "utf8"));
    }
    totals.set(surface, total);
  }
  return totals;
}

const perFile = (judge, measure) => async () => {
  const files = await measure();
  return {
    problems: files.flatMap(([file, source]) => judge(file, source)),
    ok: `${files.length} files within the limit or tagged`,
    near: [],
  };
};

const HALVES = {
  "page-length": async () => {
    const counts = await measurePages();
    return {
      problems: comparePageLengths(counts),
      ok: `all ${counts.size} pages within ${PAGE_LINE_LIMIT} lines`,
      near: nearLimit(counts, PAGE_LINE_LIMIT),
    };
  },
  "staff-page-declarations": async () => {
    const counts = await measureDeclarations();
    return {
      problems: declarationProblems(counts),
      ok: `all ${counts.size} staff pages are staffPage declarations`,
      near: [],
    };
  },
  "function-length": perFile(judgeFunctions, heldFunctions),
  "file-length": perFile(judgeFileLength, heldByLength),
  "surface-size": async () => {
    const totals = await measureSurfaces();
    return {
      problems: compareSurfaces(totals),
      ok: [...totals].map(([key, lines]) => `${key} ${lines}`).join(", "),
      near: [],
    };
  },
};

/** Runs the named halves in order and exits non-zero when any of them failed. */
export async function main(halves = Object.keys(HALVES)) {
  let code = 0;
  for (const name of halves) {
    const { problems, ok, near } = await HALVES[name]();
    if (problems.length > 0) {
      console.error(`${name} violations:\n${problems.map((p) => `- ${p}`).join("\n")}`);
      code = 1;
      continue;
    }
    if (near.length > 0)
      console.warn(`${name}: near the limit\n${near.map((n) => `- ${n}`).join("\n")}`);
    console.log(`${name}: ok — ${ok}`);
  }
  process.exit(code);
}

if (import.meta.main) await main();
