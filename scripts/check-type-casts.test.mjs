import { describe, expect, it } from "vitest";
import { castRefusals, isHeld, typeCasts } from "./check-type-casts.mjs";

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

describe("what is refused", () => {
  it("refuses every cast, naming the line, the type and the way out", () => {
    const refusals = castRefusals("const a = 1;\nconst b = c as Trip;");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.line).toBe(2);
    expect(refusals[0]?.problem).toMatch(/a type cast \(as Trip\)/);
    expect(refusals[0]?.problem).toMatch(/src\/test\/narrow\.ts/);
  });

  it("takes no comment as an excuse", () => {
    const source = "// cast-ok: the driver types this as PGlite\nconst a = b as AppDb;";
    expect(castRefusals(source).map(({ line }) => line)).toEqual([2]);
  });
});
