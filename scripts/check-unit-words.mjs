import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { UNREACHED_OK } from "./check-bundle-reach.mjs";
import { findLocatorLiterals, keyFits, literalsIn, loadCopyKeys } from "./check-e2e-hygiene.mjs";
import { judgeTags } from "./exception-tags.mjs";
import { repoFiles } from "./source-tree.mjs";

/**
 * A unit test under src/app, src/components or src/features finds words by message key,
 * never by retyping the English one en-US bundle key holds.
 *
 * A string the file also writes outside a locator (a prop, a fixture, a mock) is the test's
 * own data and passes. A test whose subject is the wording itself says so with
 * `unit-words-ok: <why>`.
 *
 * @guard unit-words
 * @rule i18n
 */

export const UNIT_WORDS_RULE = "unit-words";
const FOLDERS = ["src/app", "src/components", "src/features"];
const SKIPPED_FOLDER = "src/app/(token)/";

const QUERIES = ["get", "getAll", "query", "queryAll", "find", "findAll"];
const SUBJECTS = ["Text", "LabelText", "PlaceholderText", "Title", "AltText"];

export const TESTING_LIBRARY = {
  text: new Set([
    ...QUERIES.flatMap((query) => SUBJECTS.map((subject) => `${query}By${subject}`)),
    "toHaveTextContent",
    "toHaveAccessibleName",
    "toHaveAccessibleDescription",
  ]),
  options: new Map(QUERIES.map((query) => [`${query}ByRole`, [1, ["name", "description"]]])),
};

/** Not copy a test may borrow: sample values, and keys no screen reads. */
const isNotCopy = (file, { key }) =>
  UNREACHED_OK.includes(key) ||
  /\.example[A-Z]/.test(key) ||
  (key.startsWith("fallback.") && !/Fallbacks?\.test\.tsx$/.test(file));

const TEST_TITLES = new Set(["describe", "it", "test"]);

const rootName = (node) =>
  node?.name ?? (node ? rootName(node.object ?? node.callee ?? node.tag) : undefined);

/** Every string the file writes that is neither looked for nor asserted: what it passes in. */
export function ownStrings(file, source) {
  const looked = new Set(
    findLocatorLiterals(file, source, TESTING_LIBRARY).map((literal) => literal.start),
  );
  const own = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CallExpression") {
      const matcher = node.callee?.property?.name?.startsWith("to");
      const title = TEST_TITLES.has(rootName(node.callee));
      const skipped = matcher ? node.arguments : title ? node.arguments.slice(0, 1) : [];
      for (const argument of skipped) {
        for (const { node: literal } of literalsIn(argument)) looked.add(literal.start);
      }
    }
    if (node.type === "Literal" || node.type === "TemplateLiteral") {
      for (const { node: literal, text } of literalsIn(node)) {
        if (!looked.has(literal.start)) own.add(text);
      }
    }
    if (node.type === "JSXText") own.add(node.value.trim());
    for (const value of Object.values(node)) {
      if (typeof value === "object") visit(value);
    }
  };
  visit(parseSync(file, source).program);
  return own;
}

export function findRetypedWords(file, source, keys) {
  const retyped = findLocatorLiterals(file, source, TESTING_LIBRARY).filter(({ text, method }) => {
    const held = keys.get(text);
    return held?.length === 1 && keyFits(held[0], method) && !isNotCopy(file, held[0]);
  });
  if (retyped.length === 0) return [];
  const own = ownStrings(file, source);
  return retyped
    .filter(({ text }) => !own.has(text))
    .map((literal) => ({ ...literal, ...keys.get(literal.text)[0] }));
}

export function judgeUnitWords(file, source, keys) {
  const breaches = findRetypedWords(file, source, keys).map(({ line, text, translator, key }) => ({
    line,
    message: `${JSON.stringify(text)} is ${translator}(${JSON.stringify(key)}). Read it from the bundle by that key.`,
  }));
  return judgeTags({ file, source, guard: UNIT_WORDS_RULE, breaches });
}

export async function unitTestFiles(root = process.cwd()) {
  const found = await Promise.all(
    FOLDERS.map((folder) => repoFiles(root, folder, (name) => /\.test\.tsx?$/.test(name))),
  );
  return found.flat().filter((file) => !file.startsWith(SKIPPED_FOLDER));
}

const MAY_HOLD_ONE =
  /By(?:Text|Role|LabelText|PlaceholderText|Title|AltText)\b|toHave(?:TextContent|Accessible)|unit-words-ok/;

async function main() {
  const root = process.cwd();
  const keys = await loadCopyKeys(root);
  const problems = [];
  for (const file of await unitTestFiles(root)) {
    const source = await readFile(path.join(root, file), "utf8");
    if (MAY_HOLD_ONE.test(source)) problems.push(...judgeUnitWords(file, source, keys));
  }
  if (problems.length > 0) {
    console.error(
      `check-unit-words: retyped bundle copy in unit tests:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log("unit-words: no unit test retypes copy that one bundle key holds");
}

if (import.meta.main) await main();
