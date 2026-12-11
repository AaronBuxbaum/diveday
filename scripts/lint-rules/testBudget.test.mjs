import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "e2e/manifest.spec.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `import { test } from "./fixtures";\n${body}\n` }, "testBudget");

describe("testBudget", () => {
  it("refuses test.slow() and test.setTimeout() in one test", () => {
    expect(
      lint(
        'test("boards the dawn boat", async () => {\n  test.slow();\n  test.setTimeout(90_000);\n});',
      ),
    ).toEqual([`${FILE}:2`]);
  });

  it("leaves one budget call per test alone, even when a file has both kinds", () => {
    expect(
      lint(
        'test("a", async () => {\n  test.slow();\n});\ntest("b", async () => {\n  test.setTimeout(90_000);\n});',
      ),
    ).toEqual([]);
  });

  it("leaves a helper file outside the specs alone", () => {
    expect(
      lint('test("a", async () => {\n  test.slow();\n  test.setTimeout(1);\n});', "e2e/helpers.ts"),
    ).toEqual([]);
  });
});
