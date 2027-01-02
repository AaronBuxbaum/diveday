import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { judgeFileTag } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";
import { withoutComments } from "./source-tree.mjs";

// A test under `src` asserts on what a component renders or a function returns, never on the text of a product source file: one that must says `source-read-ok: <why>` in a comment.
//
// @guard source-reading-tests
// @rule surfaces

const ROOT = process.cwd();
export const READS_A_TAG_ALLOWS = 9;
export const TESTS_ROOT = "src";
export const HELPERS_ROOT = "src/test";
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function isTestFile(relative) {
  return TEST_FILE.test(relative);
}
const HELPER_FILE = /\.[cm]?[jt]sx?$/;
const FS_READERS = ["readFile", "readFileSync", "createReadStream"];
const FS_IMPORT =
  /import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*["'](?:node:)?fs(?:\/promises)?["']|(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+import\(\s*|require\(\s*)["'](?:node:)?fs(?:\/promises)?["']/g;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|css)(?![\w-])|\.\{[^}]*\b(?:[cm]?[jt]sx?|css)\b[^}]*\}/;
const NAMED_FILE = /["'`][^"'`]*\.\w+["'`]/;
const SOURCE_TREE_IMPORT = /from\s+["'][^"']*\/scripts\/source-tree\.mjs["']/;
const RAW_IMPORT = /["'][^"']+\.(?:[cm]?[jt]sx?|css)\?raw["']/g;
const GLOB_CALL = /\bimport\.meta\.glob(?:<[^>]*>)?\s*\(/g;
const SOURCE_READER_CALL = /\b(?:sourceFiles|readGlobalsCss|routeSource)\s*\(/g;
const IMPORT_FROM = /import\s+(?:type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g;
const FIX =
  "Render the component or call the function and assert on what a person sees or what is returned (src/app/shop/[shopSlug]/gear/rentals/_components/RentOutPanel.composition.test.ts). A rule about code shape is a GritQL rule in scripts/lint-rules/ or a check:repo guard, never a test that reads source.";

function argumentOf(code, open) {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === "(") depth += 1;
    if (code[at] === ")" && --depth === 0) return code.slice(open + 1, at);
  }
  return code.slice(open + 1);
}

function fsReaderNames(code) {
  const names = new Set(FS_READERS);
  for (const match of code.matchAll(FS_IMPORT)) {
    for (const specifier of (match[1] ?? match[2] ?? "").split(",")) {
      const [imported, local] = specifier
        .trim()
        .split(/\s+as\s+|\s*:\s*/)
        .map((part) => part.trim());
      if (FS_READERS.includes(imported) && local) names.add(local);
    }
  }
  return [...names];
}

function moduleId(specifier, file) {
  if (!specifier.startsWith(".") || !file) return specifier.replace(/\.[cm]?[jt]sx?$/, "");
  const resolved = path.posix
    .join(path.posix.dirname(file), specifier)
    .replace(/\.[cm]?[jt]sx?$/, "");
  return resolved.startsWith(`${HELPERS_ROOT}/`)
    ? `@/test/${resolved.slice(HELPERS_ROOT.length + 1)}`
    : resolved;
}

const SOURCE_WALKER = /from\s+["'][^"']*scripts\/source-tree(?:\.mjs)?["']/;

/**
 * @param {string} source
 * @param {{ helpers?: Set<string>, file?: string }} [options]
 */
export function sourceReads(source, { helpers = new Set(), file } = {}) {
  const code = withoutComments(source);
  const mentionsCode = CODE_FILE.test(code.replace(IMPORT_FROM, "")) || SOURCE_WALKER.test(code);
  const fileRead = new RegExp(`\\b(?:${fsReaderNames(code).join("|")})\\s*\\(`, "g");
  let reads = 0;
  for (const match of code.matchAll(fileRead)) {
    const argument = argumentOf(code, (match.index ?? 0) + match[0].length - 1);
    if (CODE_FILE.test(argument) || (mentionsCode && !NAMED_FILE.test(argument))) reads += 1;
  }
  reads += [...code.matchAll(RAW_IMPORT)].length;
  for (const match of code.matchAll(GLOB_CALL)) {
    const argument = argumentOf(code, (match.index ?? 0) + match[0].length - 1);
    if (/\braw\b/.test(argument) && CODE_FILE.test(argument)) reads += 1;
  }
  const readsThroughHelper = [...code.matchAll(IMPORT_FROM)].some((match) =>
    helpers.has(moduleId(match[2], file)),
  );
  if (!readsThroughHelper) return reads;
  return Math.max(1, reads + [...code.matchAll(SOURCE_READER_CALL)].length);
}

export const KNOWN_READER_HELPERS = ["@/test/source", "@/test/stylesheet", "@/test/route-source"];

export function readerHelpers(sources, known = KNOWN_READER_HELPERS) {
  const helpers = new Set(known);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [file, source] of Object.entries(sources)) {
      const id = moduleId(`./${path.posix.basename(file)}`, file).replace(/\/index$/, "");
      if (helpers.has(id)) continue;
      const reads = SOURCE_TREE_IMPORT.test(source) || sourceReads(source, { helpers, file }) > 0;
      if (reads) {
        helpers.add(id);
        if (id !== moduleId(`./${path.posix.basename(file)}`, file)) helpers.add(`${id}/index`);
        grew = true;
      }
    }
  }
  return helpers;
}

export function judgeSourceReads(file, source, reads) {
  return [
    ...judgeFileTag({
      file,
      source,
      guard: "source-read",
      breach: reads > 0 ? `reads product source as text (${reads}). ${FIX}` : null,
    }),
    ...(reads > READS_A_TAG_ALLOWS
      ? [
          `${file}: ${reads} reads of product source; no tag allows more than ${READS_A_TAG_ALLOWS}. ${FIX}`,
        ]
      : []),
  ];
}

async function codeFiles(root, include) {
  const files = await filesUnder(
    root,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    include,
  );
  const sources = {};
  for (const file of files) {
    sources[file.split(path.sep).join("/")] = await readFile(path.join(ROOT, file), "utf8");
  }
  return sources;
}

async function countReads() {
  const helpers = readerHelpers(
    await codeFiles(
      HELPERS_ROOT,
      (relative) => HELPER_FILE.test(relative) && !TEST_FILE.test(relative),
    ),
  );
  return Object.entries(await codeFiles(TESTS_ROOT, (relative) => TEST_FILE.test(relative))).map(
    ([file, source]) => ({ file, source, reads: sourceReads(source, { helpers, file }) }),
  );
}

async function main() {
  const files = await countReads();
  const problems = files.flatMap(({ file, source, reads }) =>
    judgeSourceReads(file, source, reads),
  );
  if (problems.length > 0) {
    console.error(`source-reading-tests:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  const tagged = files.filter(({ reads }) => reads > 0).length;
  console.log(`source-reading-tests: ${tagged} tagged tests read product source`);
}

if (import.meta.main) await main();
