import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// A test under `src` asserts on what a component renders or a function returns, never on the text of a product source file: the tests that still read one are a named list that may only shrink.

const ROOT = process.cwd();
const GUARD = "source-reading-tests";
export const TESTS_ROOT = "src";
const TEST_FILE = /\.test\.(?:ts|tsx)$/;
const FILE_READ = /\breadFile(?:Sync)?\s*\(/g;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|css)(?![\w-])/;
const NAMED_FILE = /["'`][^"'`]*\.\w+["'`]/;
const SOURCE_READER_IMPORT = /from\s+["']@\/test\/(?:source|stylesheet|route-source)["']/;
const SOURCE_READER_CALL = /\b(?:sourceFiles|readGlobalsCss|routeSource)\s*\(/g;
const RAW_IMPORT = /["'][^"']+\.(?:[cm]?[jt]sx?|css)\?raw["']/g;
const FIX =
  "Render the component or call the function and assert on what a person sees or what is returned (src/app/shop/[shopSlug]/gear/rentals/_components/RentOutPanel.composition.test.ts). A rule about code shape is a GritQL rule in scripts/lint-rules/ or a check:repo guard, never a test that reads source.";

function withoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function argumentOf(code, open) {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === "(") depth += 1;
    if (code[at] === ")" && --depth === 0) return code.slice(open + 1, at);
  }
  return code.slice(open + 1);
}

export function sourceReads(source) {
  const code = withoutComments(source);
  const mentionsCode = CODE_FILE.test(code);
  let reads = 0;
  for (const match of code.matchAll(FILE_READ)) {
    const argument = argumentOf(code, (match.index ?? 0) + match[0].length - 1);
    if (CODE_FILE.test(argument) || (mentionsCode && !NAMED_FILE.test(argument))) reads += 1;
  }
  reads += [...code.matchAll(RAW_IMPORT)].length;
  if (!SOURCE_READER_IMPORT.test(code)) return reads;
  return Math.max(1, reads + [...code.matchAll(SOURCE_READER_CALL)].length);
}

export function compareSourceReads(counts, allowed) {
  const problems = [];
  for (const [file, count] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
    const limit = allowed[file] ?? 0;
    if (count > limit) {
      problems.push(
        limit === 0
          ? `${file}: reads product source as text (${count}), and it is not on the list. ${FIX}`
          : `${file}: ${count} source reads, ${limit} allowed. ${FIX}`,
      );
    }
  }
  const fallen = Object.entries(allowed).filter(([file, limit]) => (counts[file] ?? 0) < limit);
  if (fallen.length > 0) {
    problems.push(
      `${fallen.map(([file]) => file).join(", ")}: fewer source reads than listed. Bank it in this change: \`node scripts/check-source-reading-tests.mjs --write\`.`,
    );
  }
  return problems;
}

async function countReads() {
  const files = await filesUnder(
    TESTS_ROOT,
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => TEST_FILE.test(relative),
  );
  const counts = {};
  for (const file of files) {
    const reads = sourceReads(await readFile(path.join(ROOT, file), "utf8"));
    if (reads > 0) counts[file.split(path.sep).join("/")] = reads;
  }
  return counts;
}

async function main() {
  const counts = await countReads();
  const { counts: allowed, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts,
        allowed,
        exists,
        note: "Tests under src that read a product source file as text, with how many reads each. Written by `node scripts/check-source-reading-tests.mjs --write`. A file may only leave the list or read less — see scripts/check-source-reading-tests.mjs.",
        refusal: FIX,
        absorb,
        summary: () => `${Object.keys(counts).length} tests read product source`,
      }),
    );
  }
  const problems = compareSourceReads(counts, allowed);
  if (problems.length > 0) {
    console.error(`source-reading-tests:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `source-reading-tests: ${Object.keys(counts).length} listed tests read product source, none new`,
  );
}

if (import.meta.main) await main();
