import { describe, expect, it } from "vitest";
import { compareTypeCasts, isHeld, typeCasts } from "./check-type-casts.mjs";

describe("what counts as a cast", () => {
  it("finds each cast and says where", () => {
    const source = "const a = b as Trip;\nconst c = d as unknown as Trip;\nconst e = <Trip>f;";
    expect(typeCasts(source)).toEqual([
      { line: 1, type: "Trip" },
      { line: 2, type: "Trip" },
      { line: 2, type: "unknown" },
      { line: 3, type: "Trip" },
    ]);
  });

  it("reads a component file", () => {
    expect(typeCasts("const a = <p>{b as string}</p>;", "a.tsx")).toEqual([
      { line: 1, type: "string" },
    ]);
  });

  it.each([
    ["as const", 'const a = ["x"] as const;'],
    ["satisfies", "const a = { id } satisfies Seat;"],
    ["a renamed import", 'import { a as b } from "./a";\nexport { b as c };'],
    ["a namespace import", 'import * as z from "zod";'],
    ["the word in text", 'const a = "sign as guardian";'],
    ["a type argument", "const a = new Map<string, Trip>();"],
  ])("leaves %s alone", (_, source) => {
    expect(typeCasts(source)).toEqual([]);
  });

  it("holds product code, tests, e2e and scripts, not declarations or installed code", () => {
    expect(isHeld("src/app/page.tsx")).toBe(true);
    expect(isHeld("src/db/trips/trips.test.ts")).toBe(true);
    expect(isHeld("e2e/fixtures.ts")).toBe(true);
    expect(isHeld("next-env.d.ts")).toBe(false);
    expect(isHeld("infra/node_modules/a/index.ts")).toBe(false);
    expect(isHeld("scripts/check-type-casts.mjs")).toBe(false);
  });
});

describe("what a change may do", () => {
  const one = [{ line: 4, type: "Trip" }];

  it("refuses a file that gains a cast, naming the line and the way out", () => {
    const [problem] = compareTypeCasts(
      { "src/a.test.ts": [...one, ...one] },
      { "src/a.test.ts": 1 },
    );
    expect(problem).toMatch(/src\/a\.test\.ts: 2 type casts, 1 banked: line 4 \(as Trip\)/);
    expect(problem).toMatch(/src\/test\/narrow\.ts/);
  });

  it("refuses a cast in a file with none banked", () => {
    expect(compareTypeCasts({ "src/a.test.ts": one }, {})).toHaveLength(1);
  });

  it("lets a file fall or hold", () => {
    expect(compareTypeCasts({ "src/a.test.ts": one }, { "src/a.test.ts": 1 })).toEqual([]);
    expect(compareTypeCasts({ "src/a.test.ts": one }, { "src/a.test.ts": 2 })).toEqual([]);
  });
});
