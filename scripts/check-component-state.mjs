import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { judgeTags } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";

// A component or hook in product code holds its state in at most five `useState` calls; one that needs more says `state-ok: <why>` above it and stops at nine.
//
// @guard component-state
// @rule surfaces

const ROOT = process.cwd();
const LIMIT = 5;
export const CEILING = 9;
const PRODUCT = /^src\/.+\.tsx?$/;
const TEST = /\.test\.tsx?$|\.test-support\.tsx?$|^src\/test\//;
const FIX =
  "Leave a field read only at submit uncontrolled and read it from FormData, compute what follows from other values, and hold what changes together as one union in a pure reducer beside the component";

export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

function isUseState(node) {
  if (node.type !== "CallExpression") return false;
  const { callee } = node;
  return (
    callee.name === "useState" ||
    (callee.type === "MemberExpression" && callee.property.name === "useState")
  );
}

export function stateCounts(file, source) {
  if (!source.includes("useState")) return [];
  const found = [];
  const walk = (node, owner, name) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child, owner, name);
      return;
    }
    if (!node || typeof node !== "object") return;
    let holder = owner;
    let named = name;
    if (node.type === "VariableDeclarator") named = node.id.name;
    if (/Function/.test(node.type ?? "") && node.body) {
      holder = {
        name: node.id?.name ?? name ?? "an unnamed function",
        line: source.slice(0, node.start).split("\n").length,
        count: 0,
      };
      named = undefined;
      found.push(holder);
    }
    if (holder && isUseState(node)) holder.count += 1;
    for (const child of Object.values(node)) walk(child, holder, named);
  };
  walk(parseSync(file, source).program, null, undefined);
  return found.filter(({ count }) => count > 0);
}

export function judgeState(file, source) {
  const over = stateCounts(file, source).filter(({ count }) => count > LIMIT);
  return [
    ...judgeTags({
      file,
      source,
      guard: "state",
      breaches: over.map(({ name, line, count }) => ({
        line,
        message: `${name} makes ${count} useState calls, more than the ${LIMIT} it may. ${FIX}.`,
      })),
    }),
    ...over
      .filter(({ count }) => count > CEILING)
      .map(
        ({ name, line, count }) =>
          `${file}:${line}: ${name} makes ${count} useState calls; no tag allows more than ${CEILING}. ${FIX}.`,
      ),
  ];
}

async function main() {
  const files = await filesUnder(
    "src",
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => isProductCode(relative.split(path.sep).join("/")),
  );
  const problems = [];
  for (const found of files) {
    const file = found.split(path.sep).join("/");
    problems.push(...judgeState(file, await readFile(path.join(ROOT, file), "utf8")));
  }
  if (problems.length > 0) {
    console.error(`component-state:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`component-state: no untagged component over ${LIMIT} useState calls`);
}

if (import.meta.main) await main();
