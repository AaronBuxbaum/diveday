import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/components/New.tsx";
const page = (jsx) => `import Link from "next/link";\nexport const New = () => ${jsx};\n`;
const lint = (jsx) => refusals({ [FILE]: page(jsx) }, "fakeLink");

describe("fakeLink", () => {
  it.each([
    ["a hash on a plain anchor", `<a href="#">Add</a>`],
    ["a hash on a Link", `<Link href="#">Add</Link>`],
    ["a hash in braces", `<Link href={"#"}>Add</Link>`],
    ["a hash in single quotes", `<Link href={'#'}>Add</Link>`],
    ["a script url", `<Link href="javascript:void(0)">Add</Link>`],
    ["a script url on any element", `<SkipLink href={"javascript:go()"}>Add</SkipLink>`],
  ])("refuses %s", (_name, jsx) => {
    expect(lint(jsx)).toEqual([`${FILE}:2`]);
  });

  it.each([
    ["a real fragment", `<a href="#new-code">Add</a>`],
    ["a real path", `<Link href="/shop">Shop</Link>`],
    ["a computed href", `<Link href={target}>Shop</Link>`],
  ])("accepts %s", (_name, jsx) => {
    expect(lint(jsx)).toEqual([]);
  });
});
