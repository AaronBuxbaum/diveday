import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// A component or hook in product code holds its state in at most five `useState` calls; a file already over is banked and may only fall.

const ROOT = process.cwd();
const GUARD = "component-state";
const LIMIT = 5;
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
      holder = { name: node.id?.name ?? name ?? "an unnamed function", count: 0 };
      named = undefined;
      found.push(holder);
    }
    if (holder && isUseState(node)) holder.count += 1;
    for (const child of Object.values(node)) walk(child, holder, named);
  };
  walk(parseSync(file, source).program, null, undefined);
  return found.filter(({ count }) => count > 0);
}

export function compareState(largest, allowed) {
  return Object.entries(largest)
    .filter(([file, { count }]) => count > Math.max(LIMIT, allowed[file] ?? 0))
    .map(
      ([file, { name, count }]) =>
        `${file}: ${name} makes ${count} useState calls, more than the ${Math.max(LIMIT, allowed[file] ?? 0)} it may. ${FIX}.`,
    );
}

async function largestByFile() {
  const largest = {};
  const files = await filesUnder(
    "src",
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => isProductCode(relative.split(path.sep).join("/")),
  );
  for (const found of files) {
    const file = found.split(path.sep).join("/");
    for (const holder of stateCounts(file, await readFile(path.join(ROOT, file), "utf8"))) {
      if (holder.count > (largest[file]?.count ?? 0)) largest[file] = holder;
    }
  }
  return largest;
}

async function main() {
  const largest = await largestByFile();
  const counts = Object.fromEntries(
    Object.entries(largest)
      .filter(([, { count }]) => count > LIMIT)
      .map(([file, { count }]) => [file, count]),
  );
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts,
        allowed: baseline,
        exists,
        note: `The most useState calls one component or hook makes, per file where that is over ${LIMIT}. Written by \`node scripts/check-component-state.mjs --write\`. Each number may only go down; see scripts/check-component-state.mjs.`,
        refusal: FIX,
        absorb,
        summary: (files) => `${files} files over ${LIMIT}`,
      }),
    );
  }
  const problems = compareState(largest, baseline);
  if (problems.length > 0) {
    console.error(`component-state:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `component-state: no component over ${LIMIT} useState calls but the ${Object.keys(counts).length} banked`,
  );
}

if (import.meta.main) await main();
