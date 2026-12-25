import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type ArrayExpression, parseSync, Visitor } from "oxc-parser";
import { expect, it } from "vitest";
import * as schema from "./index";

/** Each database enum's list of values is typed once; every other reader imports it. */

const enums = Object.values(schema).flatMap((value) =>
  typeof value === "function" && "enumName" in value && "enumValues" in value
    ? [{ name: value.enumName, key: [...value.enumValues].sort().join("|") }]
    : [],
);

const NOT_PRODUCT = /\.test\.|test-support|^src\/test\/|^src\/db\/seed\//;

function listsIn(file: string): { key: string; at: string }[] {
  const source = readFileSync(file, "utf8");
  const found: { key: string; at: string }[] = [];
  const orderings = new Set<ArrayExpression>();
  new Visitor({
    CallExpression({ callee, arguments: [list] }) {
      const heldByType =
        callee.type === "CallExpression" &&
        callee.callee.type === "Identifier" &&
        callee.callee.name === "everyMember";
      if (heldByType && list?.type === "ArrayExpression") orderings.add(list);
    },
    ArrayExpression(node) {
      const words = node.elements.flatMap((element) =>
        element?.type === "Literal" && typeof element.value === "string" ? [element.value] : [],
      );
      if (words.length < 3 || words.length !== node.elements.length || orderings.has(node)) return;
      const line = source.slice(0, node.start).split("\n").length;
      found.push({ key: words.sort().join("|"), at: `${file}:${line}` });
    },
  }).visit(parseSync(file, source).program);
  return found;
}

it("no database enum's values are typed out a second time", () => {
  const lists = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => path.posix.join("src", file))
    .filter((file) => /\.tsx?$/.test(file) && !NOT_PRODUCT.test(file))
    .flatMap(listsIn);
  const copied = enums.flatMap(({ name, key }) => {
    const written = lists.filter((list) => list.key === key).map((list) => list.at);
    return written.length > 1 ? [{ name, written }] : [];
  });

  expect(enums.length).toBeGreaterThan(100);
  expect(lists.length).toBeGreaterThan(100);
  expect(copied).toEqual([]);
});
