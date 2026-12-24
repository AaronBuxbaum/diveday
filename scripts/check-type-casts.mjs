import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync, Visitor } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";

/** No TypeScript file, tests and e2e included, has a type cast, unless its line carries `cast-ok:` and the reason.
 *
 * @guard type-casts
 * @rule domain
 */

const ROOT = process.cwd();
const ROOTS = ["src", "e2e", "scripts", "infra", "benchmarks"];
const SKIPPED = /(?:^|\/)(?:node_modules|\.next|cdk\.out|dist)\//;
const TAG = /^[\s*]*cast-ok\b:?\s*(.*?)\s*$/s;
const FIX =
  "Type the value at its source, parse outside data with zod, or check it: src/test/narrow.ts has instance(), text() and record() for tests, src/test has a complete builder for each row, and input that is wrong on purpose takes `@ts-expect-error <why>`. A cast nothing else can replace takes `// cast-ok: <why>` on its line or the line above";

function read(source, file) {
  const { program, comments, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const lineOf = (offset) => source.slice(0, offset).split("\n").length;
  const casts = [];
  const add = (node) => {
    const type = source.slice(node.typeAnnotation.start, node.typeAnnotation.end);
    if (type === "const") return;
    casts.push({ line: lineOf(node.start), typeLine: lineOf(node.typeAnnotation.end), type });
  };
  new Visitor({ TSAsExpression: add, TSTypeAssertion: add }).visit(program);
  const tags = comments.flatMap((comment) => {
    const tagged = TAG.exec(comment.value);
    return tagged ? [{ line: lineOf(comment.end), reason: tagged[1] }] : [];
  });
  return { casts, tags };
}

/** Each cast in a source: its line and the type it claims. */
export function typeCasts(source, file = "source.ts") {
  return read(source, file).casts.map(({ line, type }) => ({ line, type }));
}

export function castRefusals(source, file = "source.ts") {
  const { casts, tags } = read(source, file);
  const excused = new Set();
  const refusals = [];
  for (const tag of tags) {
    const beside = casts.filter((cast) => cast.line === tag.line || cast.typeLine === tag.line);
    const held = beside.length > 0 ? beside : casts.filter((cast) => cast.line === tag.line + 1);
    if (held.length === 0) {
      refusals.push({
        line: tag.line,
        problem: "a `cast-ok:` with no cast on its line or the next; delete it",
      });
    } else if (tag.reason === "") {
      refusals.push({
        line: tag.line,
        problem: "a `cast-ok:` with no reason; say why nothing else can replace the cast",
      });
    } else {
      for (const cast of held) excused.add(cast);
    }
  }
  for (const cast of casts) {
    if (excused.has(cast)) continue;
    if (refusals.some(({ line }) => line === cast.line || line === cast.line - 1)) continue;
    refusals.push({
      line: cast.line,
      problem: `a type cast (as ${cast.type.replace(/\s+/g, " ")}). ${FIX}`,
    });
  }
  return {
    refusals: refusals.sort((a, b) => a.line - b.line),
    tagged: excused.size,
  };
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
  let tagged = 0;
  for (const file of await heldFiles()) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    if (!/\bas\b|<|cast-ok/.test(source)) continue;
    const found = castRefusals(source, file);
    tagged += found.tagged;
    const name = file.split(path.sep).join("/");
    for (const { line, problem } of found.refusals) problems.push(`${name}:${line}: ${problem}.`);
  }
  if (problems.length > 0) {
    console.error(`type-casts:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`type-casts: no cast without a reason (${tagged} carry \`cast-ok:\`)`);
}

if (import.meta.main) await main();
