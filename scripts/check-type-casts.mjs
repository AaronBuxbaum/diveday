import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync, Visitor } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";

/** No TypeScript file, tests and e2e included, has a type cast. There is no exception.
 *
 * @guard type-casts
 * @rule domain
 */

const ROOT = process.cwd();
const ROOTS = ["src", "e2e", "scripts", "infra", "benchmarks"];
const SKIPPED = /(?:^|\/)(?:node_modules|\.next|cdk\.out|dist)\//;
const FIX =
  "Type the value at its source, parse outside data with zod, or check it: src/test/narrow.ts has instance(), text() and record() for tests, src/test has a complete builder for each row, and input that is wrong on purpose takes `@ts-expect-error <why>`";

/** Each cast in a source: its line and the type it claims. */
export function typeCasts(source, file = "source.ts") {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const casts = [];
  const add = (node) => {
    const type = source.slice(node.typeAnnotation.start, node.typeAnnotation.end);
    if (type === "const") return;
    casts.push({ line: source.slice(0, node.start).split("\n").length, type });
  };
  new Visitor({ TSAsExpression: add, TSTypeAssertion: add }).visit(program);
  return casts.sort((a, b) => a.line - b.line);
}

export function castRefusals(source, file = "source.ts") {
  return typeCasts(source, file).map(({ line, type }) => ({
    line,
    problem: `a type cast (as ${type.replace(/\s+/g, " ")}). ${FIX}`,
  }));
}

export function isHeld(file) {
  return /\.[mc]?tsx?$/.test(file) && !/\.d\.[mc]?ts$/.test(file) && !SKIPPED.test(file);
}

async function heldFiles() {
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
  return [...below.flat(), ...beside.map(({ name }) => name)];
}

async function main() {
  const problems = [];
  for (const file of await heldFiles()) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    if (!/\bas\b|</.test(source)) continue;
    const name = file.split(path.sep).join("/");
    for (const { line, problem } of castRefusals(source, file))
      problems.push(`${name}:${line}: ${problem}.`);
  }
  if (problems.length > 0) {
    console.error(`type-casts:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("type-casts: no type cast");
}

if (import.meta.main) await main();
