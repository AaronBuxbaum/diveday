import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const lint = (body, file) =>
  refusals(
    { [file]: `import { describe, expect, it, test } from "vitest";\n${body}\n` },
    "noFocusedTests",
  );

describe("noFocusedTests", () => {
  it("refuses a focused test or block in a unit test, a script test and a spec", () => {
    expect(lint('it.only("a", () => expect(1).toBe(1));', "src/lib/money/a.test.ts")).toEqual([
      "src/lib/money/a.test.ts:2",
    ]);
    expect(lint('describe.only("a", () => {});', "scripts/a.test.mjs")).toEqual([
      "scripts/a.test.mjs:2",
    ]);
    expect(lint('test.only("a", async () => {});', "e2e/a.spec.ts")).toEqual(["e2e/a.spec.ts:2"]);
  });

  it("fails the lint run, not only warns", () => {
    const file = "src/lib/money/a.test.ts";
    expect(
      lintFixtures({ [file]: 'import { it } from "vitest";\nit.only("a", () => {});\n' }).status,
    ).not.toBe(0);
  });

  it("leaves an unfocused test alone", () => {
    expect(lint('it("a", () => expect(1).toBe(1));', "src/lib/money/a.test.ts")).toEqual([]);
  });
});
