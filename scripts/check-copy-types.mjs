import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { judgeTags } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";

/**
 * A screen's words are typed by the message bundle, never by hand in a copy type that grows.
 *
 * A field that declares a word by hand says `copy-type-ok: <why>` above it (ADR
 * 20260811-staff-copy-provider; docs/agents/repo-checks/copy-types.md).
 *
 * @guard copy-types
 * @rule i18n
 */

const ROOT = process.cwd();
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

export function copyFieldLines(source, file = "source.tsx") {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const lines = [];
  const add = (node) => lines.push(source.slice(0, node.start).split("\n").length);
  const walk = (node, inCopy) => {
    let copy = inCopy;
    if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") {
      copy = TYPE_NAME.test(node.id.name);
    } else if (node.type === "TSPropertySignature") {
      const type = node.typeAnnotation?.typeAnnotation;
      if (copy && isWord(type)) add(node);
      if (PROP_NAME.test(node.key.name ?? "")) copy = true;
    } else if (node.type === "TSMethodSignature") {
      if (copy && isWord(node.returnType?.typeAnnotation)) add(node);
    } else if (node.type === "TSFunctionType") {
      copy = false;
    }
    for (const child of nodesIn(node)) walk(child, copy);
  };
  walk(program, false);
  return lines;
}

export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

export function judgeCopyTypes(file, source) {
  return judgeTags({
    file,
    source,
    guard: "copy-type",
    breaches: [...new Set(copyFieldLines(source, file))].map((line) => ({
      line,
      message: `a word declared by hand in a copy type. ${FIX}.`,
    })),
  });
}

async function main() {
  const problems = [];
  for (const root of ROOTS) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (relative) => isProductCode(relative.split(path.sep).join("/")),
    );
    for (const found of files) {
      const file = found.split(path.sep).join("/");
      problems.push(...judgeCopyTypes(file, await readFile(path.join(ROOT, file), "utf8")));
    }
  }
  if (problems.length > 0) {
    console.error(`copy-types:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log("copy-types: no untagged hand-typed words");
}

if (import.meta.main) await main();
