import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync, Visitor } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/** No TypeScript file, tests and e2e included, has more type casts than it banked. */

const ROOT = process.cwd();
const GUARD = "type-casts";
const ROOTS = ["src", "e2e", "scripts", "infra", "benchmarks"];
const SKIPPED = /(?:^|\/)(?:node_modules|\.next|cdk\.out|dist)\//;
const FIX =
  "Type the value at its source, parse outside data with zod, or check it: src/test/narrow.ts has instance(), text() and record() for tests, src/test has a complete builder for each row, and input that is wrong on purpose takes `@ts-expect-error <why>`";

/** Each cast in a source: its line and the type it claims. */
export function typeCasts(source, file = "source.ts") {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const found = [];
  const add = (node) => {
    const type = source.slice(node.typeAnnotation.start, node.typeAnnotation.end);
    if (type === "const") return;
    found.push({ line: source.slice(0, node.start).split("\n").length, type });
  };
  new Visitor({ TSAsExpression: add, TSTypeAssertion: add }).visit(program);
  return found;
}

export function isHeld(file) {
  return /\.[mc]?tsx?$/.test(file) && !/\.d\.[mc]?ts$/.test(file) && !SKIPPED.test(file);
}

export function compareTypeCasts(casts, allowed) {
  return Object.entries(casts)
    .filter(([file, found]) => found.length > (allowed[file] ?? 0))
    .map(([file, found]) => {
      const where = found.map(({ line, type }) => `line ${line} (as ${type.replace(/\s+/g, " ")})`);
      return `${file}: ${found.length} type casts, ${allowed[file] ?? 0} banked: ${where.join(", ")}. ${FIX}.`;
    });
}

async function castsByFile() {
  const list = (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true });
  const below = await Promise.all(
    ROOTS.map((root) =>
      filesUnder(
        root,
        async (directory) => (SKIPPED.test(`${directory}/`) ? [] : list(directory)),
        isHeld,
      ),
    ),
  );
  const beside = (await list(".")).filter((entry) => entry.isFile() && isHeld(entry.name));
  const casts = {};
  for (const file of [...below.flat(), ...beside.map(({ name }) => name)]) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    if (!/\bas\b|</.test(source)) continue;
    const found = typeCasts(source, file);
    if (found.length > 0) casts[file.split(path.sep).join("/")] = found;
  }
  return casts;
}

async function main() {
  const casts = await castsByFile();
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts: casts,
        allowed: baseline,
        exists,
        note: "Type casts per file. Written by `node scripts/check-type-casts.mjs --write`. Each number may only go down; see scripts/check-type-casts.mjs.",
        refusal: FIX,
        absorb,
        summary: (files, total) => `${total} casts in ${files} files`,
      }),
    );
  }
  const problems = compareTypeCasts(casts, baseline);
  if (problems.length > 0) {
    console.error(`type-casts:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  const sum = Object.values(casts).reduce((total, found) => total + found.length, 0);
  console.log(
    `type-casts: ${sum} casts in ${Object.keys(casts).length} files, none above its bank`,
  );
}

if (import.meta.main) await main();
