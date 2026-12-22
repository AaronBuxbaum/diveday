import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * A screen's words are typed by the message bundle, never by hand in a copy type that grows.
 *
 * Each file's count is banked in `scripts/ratchets.json` and may only fall (ADR
 * 20260811-staff-copy-provider; docs/agents/repo-checks/copy-types.md).
 */

const ROOT = process.cwd();
const GUARD = "copy-types";
const ROOTS = ["src/app", "src/components", "src/features"];
const PRODUCT = /^src\/(?:app|components|features)\/.+\.tsx?$/;
const TEST = /\.test\.tsx?$|\.test-support\.tsx?$|-test-fixtures\.tsx?$/;
const TYPE_NAME = /(?:Copy|Words|Labels|Strings)$/;
const PROP_NAME = /^(?:copy|words|labels|strings)$|(?:Copy|Words|Labels|Strings)$/;
const FIX =
  "Read the words in the component with useStaffTranslations() (staff) or useTranslations() (diver), and list their keys on the provider above it";

function isWord(type) {
  if (!type) return false;
  if (type.type === "TSStringKeyword") return true;
  if (type.type === "TSFunctionType") return isWord(type.returnType?.typeAnnotation);
  if (type.type === "TSParenthesizedType") return isWord(type.typeAnnotation);
  if (type.type === "TSUnionType") return type.types.some(isWord);
  return false;
}

const nodesIn = (node) =>
  Object.values(node).flatMap((value) =>
    (Array.isArray(value) ? value : [value]).filter((child) => typeof child?.type === "string"),
  );

export function countCopyFields(source, file = "source.tsx") {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  let count = 0;
  const walk = (node, inCopy) => {
    let copy = inCopy;
    if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") {
      copy = TYPE_NAME.test(node.id.name);
    } else if (node.type === "TSPropertySignature") {
      const type = node.typeAnnotation?.typeAnnotation;
      if (copy && isWord(type)) count += 1;
      if (PROP_NAME.test(node.key.name ?? "")) copy = true;
    } else if (node.type === "TSMethodSignature") {
      if (copy && isWord(node.returnType?.typeAnnotation)) count += 1;
    } else if (node.type === "TSFunctionType") {
      copy = false;
    }
    for (const child of nodesIn(node)) walk(child, copy);
  };
  walk(program, false);
  return count;
}

export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

export function compareCopyTypes(counts, allowed) {
  return Object.entries(counts)
    .filter(([file, count]) => count > (allowed[file] ?? 0))
    .map(([file, count]) =>
      file in allowed
        ? `${file}: ${count} words in hand-typed copy types, ${count - allowed[file]} more than the ${allowed[file]} banked. ${FIX}.`
        : `${file}: ${count} words in a hand-typed copy type, in a file with none banked. ${FIX}.`,
    );
}

async function countAll() {
  const counts = {};
  for (const root of ROOTS) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (relative) => isProductCode(relative.split(path.sep).join("/")),
    );
    for (const found of files) {
      const file = found.split(path.sep).join("/");
      const count = countCopyFields(await readFile(path.join(ROOT, file), "utf8"), file);
      if (count > 0) counts[file] = count;
    }
  }
  return counts;
}

async function main() {
  const counts = await countAll();
  const sum = Object.values(counts).reduce((a, b) => a + b, 0);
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
        note: "Words declared by hand in copy types and inline copy props, per file under src/app, src/components and src/features. Written by `node scripts/check-copy-types.mjs --write`. Each number may only go down; see scripts/check-copy-types.mjs.",
        refusal: FIX,
        absorb,
        summary: (files, total) => `${total} words in ${files} files`,
      }),
    );
  }
  const problems = compareCopyTypes(counts, baseline);
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `${GUARD}: ${sum} hand-typed words in ${Object.keys(counts).length} files, none above its bank`,
  );
}

if (import.meta.main) await main();
