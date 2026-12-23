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
  const lines = (source) => castRefusals(source).refusals.map(({ line }) => line);

  it("refuses every cast, naming the line, the type and the way out", () => {
    const { refusals, tagged } = castRefusals("const a = 1;\nconst b = c as Trip;");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.line).toBe(2);
    expect(refusals[0]?.problem).toMatch(/a type cast \(as Trip\)/);
    expect(refusals[0]?.problem).toMatch(/src\/test\/narrow\.ts/);
    expect(refusals[0]?.problem).toMatch(/cast-ok: <why>/);
    expect(tagged).toBe(0);
  });

  it.each([
    [
      "on the line above",
      "// cast-ok: the driver types this handle as PGlite\nconst a = b as AppDb;",
    ],
    ["at the end of its line", "const a = b as AppDb; // cast-ok: the driver types this as PGlite"],
    ["in a block comment", "/* cast-ok: the driver types this as PGlite */\nconst a = b as AppDb;"],
    [
      "at the end of a cast that spans lines",
      "const a = b as\n  AppDb; // cast-ok: the driver types this as PGlite",
    ],
    [
      "above a cast through unknown",
      "// cast-ok: the driver types this as PGlite\nconst a = b as unknown as AppDb;",
    ],
  ])("lets a cast stand with its reason %s", (_, source) => {
    const { refusals, tagged } = castRefusals(source);
    expect(refusals).toEqual([]);
    expect(tagged).toBeGreaterThan(0);
  });

  it("refuses a tag that gives no reason", () => {
    const { refusals } = castRefusals("// cast-ok:\nconst a = b as AppDb;");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.problem).toMatch(/no reason/);
  });

  it("refuses a tag left behind with no cast under it", () => {
    const { refusals } = castRefusals("// cast-ok: the driver types this as PGlite\nconst a = b;");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.problem).toMatch(/no cast/);
  });

  it("holds a tag to its own line and the next, never the rest of the file", () => {
    const source = [
      "// cast-ok: the driver types this as PGlite",
      "const a = b as AppDb;",
      "const c = d as Trip;",
      "",
      "const e = f as Trip;",
    ].join("\n");
    expect(lines(source)).toEqual([3, 5]);
  });

  it("gives a trailing tag to its own line, not the one below", () => {
    const source = "const a = b as AppDb; // cast-ok: the driver types this\nconst c = d as Trip;";
    expect(lines(source)).toEqual([2]);
  });

  it("leaves the words alone in text", () => {
    expect(castRefusals('const a = "cast-ok: nothing";').refusals).toEqual([]);
  });
});
