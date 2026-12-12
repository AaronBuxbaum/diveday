import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const lint = (body, file) =>
  refusals(
    { [file]: `import { describe, expect, it, test } from "vitest";\n${body}\n` },
    "noSkippedTests",
  );

describe("noSkippedTests", () => {
  it("refuses a skipped test or block in a unit test, a script test and a spec", () => {
    expect(lint('it.skip("a", () => expect(1).toBe(1));', "src/lib/money/a.test.ts")).toEqual([
      "src/lib/money/a.test.ts:2",
    ]);
    expect(lint('describe.skip("a", () => {});', "scripts/a.test.mjs")).toEqual([
      "scripts/a.test.mjs:2",
    ]);
    expect(lint('test.skip("a", async () => {});', "e2e/a.spec.ts")).toEqual(["e2e/a.spec.ts:2"]);
  });

  it("refuses Playwright's conditional skip, in a test and at file level", () => {
    expect(
      lint(
        'test("a", async () => { test.skip(width < 768, "phone"); });\ntest.skip(process.env.X !== "1", "job");',
        "e2e/a.spec.ts",
      ),
    ).toEqual(["e2e/a.spec.ts:2", "e2e/a.spec.ts:3"]);
  });

  it("fails the lint run, not only warns", () => {
    const file = "src/lib/money/a.test.ts";
    expect(
      lintFixtures({ [file]: 'import { it } from "vitest";\nit.skip("a", () => {});\n' }).status,
    ).not.toBe(0);
  });

  it("leaves a running test alone", () => {
    expect(lint('it("a", () => expect(1).toBe(1));', "src/lib/money/a.test.ts")).toEqual([]);
  });
});
