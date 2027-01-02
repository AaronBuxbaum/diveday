import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync, Visitor } from "oxc-parser";
import { appFiles } from "./source-tree.mjs";

/** A database enum's values are typed once; every other reader imports the list.
 *
 * @guard enum-copies
 * @rule db
 */

const ROOT = process.cwd();
const SCHEMA = "src/db/schema/";
const NOT_PRODUCT = /\.test\.|test-support|^src\/test\/|^src\/db\/seed\//;

/** @typedef {import("oxc-parser").Argument} Argument */
/** @typedef {{ key: string, at: string }} Place */
/** @typedef {{ name: string, list: Argument }} DatabaseEnum */
/** @typedef {{ enums: DatabaseEnum[], constants: Map<string, string[][]>, written: Place[], unions: Place[] }} Found */

/** @returns {node is import("oxc-parser").StringLiteral} */
const isWord = (node) => node?.type === "Literal" && typeof node.value === "string";
/** @returns {string[] | undefined} */
const wordsOf = (node) =>
  node?.type === "ArrayExpression" && node.elements.every(isWord)
    ? node.elements.map((element) => element.value)
    : undefined;
const keyOf = (words) => [...words].sort().join("|");

/**
 * @param {string} file
 * @param {string} source
 * @param {Found} found
 */
function read(file, source, found) {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const orderings = new Set();
  const at = ({ start }) => `${file}:${source.slice(0, start).split("\n").length}`;
  new Visitor({
    CallExpression({ callee, arguments: args }) {
      const maker = callee.type === "CallExpression" ? callee.callee : undefined;
      if (maker?.type === "Identifier" && maker.name === "everyMember") orderings.add(args[0]);
      if (callee.type !== "Identifier" || callee.name !== "pgEnum") return;
      if (!file.startsWith(SCHEMA)) return;
      const [name, list] = args;
      if (!isWord(name)) throw new Error(`${at(callee)}: a pgEnum's name is not a string`);
      found.enums.push({ name: name.value, list });
    },
    VariableDeclarator({ id, init }) {
      let value = init;
      while (value?.type === "TSAsExpression" || value?.type === "TSSatisfiesExpression") {
        value = value.expression;
      }
      const words = wordsOf(value);
      if (!words || id.type !== "Identifier") return;
      found.constants.set(id.name, [...(found.constants.get(id.name) ?? []), words]);
    },
    ArrayExpression(node) {
      const words = wordsOf(node);
      if (!words || words.length < 3 || orderings.has(node)) return;
      found.written.push({ key: keyOf(words), at: at(node) });
    },
    TSUnionType({ types, start }) {
      const words = types.flatMap((type) =>
        type.type === "TSLiteralType" && isWord(type.literal) ? [type.literal.value] : [],
      );
      if (words.length >= 3) found.unions.push({ key: keyOf(words), at: at({ start }) });
    },
  }).visit(program);
}

async function main() {
  /** @type {Found} */
  const found = { enums: [], constants: new Map(), written: [], unions: [] };
  const files = (await appFiles(ROOT, "src"))
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => /\.tsx?$/.test(file) && !NOT_PRODUCT.test(file));
  for (const file of files) {
    read(file, await readFile(path.join(ROOT, file), "utf8"), found);
  }

  const problems = [];
  const reported = new Set();
  for (const { name, list } of found.enums) {
    const typed = wordsOf(list);
    const listName = list.type === "Identifier" ? list.name : "";
    const lists = typed ? [typed] : (found.constants.get(listName) ?? []);
    const [words] = lists;
    if (!words) {
      problems.push(
        `${name}: its values are not a list this guard can read. Name an array of strings.`,
      );
      continue;
    }
    if (new Set(lists.map(keyOf)).size > 1) {
      problems.push(`${name}: two different lists are named ${listName}. Rename one.`);
      continue;
    }
    const key = keyOf(words);
    if (reported.has(key)) continue;
    reported.add(key);
    const placesOf = (entries) =>
      entries.filter((entry) => entry.key === key).map((entry) => entry.at);
    const unions = placesOf(found.unions);
    if (unions.length > 0) {
      problems.push(
        `${name}: its values are retyped as a type union (${unions.sort().join(", ")}). Write (typeof LIST)[number], or import the type that already is.`,
      );
    }
    const written = placesOf(found.written);
    if (written.length > 1) {
      problems.push(
        `${name}: its values are typed ${written.length} times (${written.sort().join(", ")}). Keep one list in src/lib, build the pgEnum from it and import it everywhere else; an order of its own is everyMember<T>()([...]).`,
      );
    }
  }
  if (found.enums.length === 0) problems.push(`no pgEnum found under ${SCHEMA}.`);

  if (problems.length > 0) {
    console.error(`enum-copies:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `enum-copies: no list of three or more values is typed twice, as an array or a type union, over ${found.enums.length} database enums`,
  );
}

await main();
