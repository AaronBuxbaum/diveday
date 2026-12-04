import { describe, expect, it } from "vitest";

import { adrSummary, indexTable } from "./adr-index.mjs";
import {
  adrProblems,
  adrWords,
  DEPENDENCY_EXEMPT,
  EXACT_PINS,
  exactPinProblems,
  isCapped,
  quoteProblems,
  undocumentedDependencies,
  WORD_CAP,
} from "./check-adrs.mjs";

const adr = (id, { status = "Accepted", body = "Short." } = {}) =>
  [
    `# ${id} — Use a thing`,
    "",
    `- **Status:** ${status}`,
    "- **Date:** 2026-10-11",
    "",
    "## Context",
    "",
    body,
    "",
    "## Decision",
    "",
    "## Alternatives considered",
    "",
    "## Consequences",
  ].join("\n");

describe("the ADR word cap", () => {
  it("holds a new ADR to the cap and leaves the older corpus alone", () => {
    const long = "word ".repeat(WORD_CAP + 1);
    expect(isCapped("20261011-new-thing")).toBe(true);
    expect(isCapped("20261010-today")).toBe(false);
    expect(isCapped("0001-nextjs-fullstack")).toBe(false);
    const [problem] = adrProblems(
      "20261011-new-thing.md",
      adr("20261011-new-thing", { body: long }),
    ).failures;
    expect(problem).toMatch(/words; an ADR dated after 20261010 holds at most 500/);
    expect(adrProblems("20261009-old.md", adr("20261009-old", { body: long })).failures).toEqual(
      [],
    );
  });

  it("does not count the template's HTML guidance", () => {
    expect(adrWords("one <!-- a long\nguidance comment here --> two")).toBe(2);
  });

  it("keeps the shape checks it always had", () => {
    expect(adrProblems("20261011-x.md", "# 20261011-x — T\n").failures.join("\n")).toMatch(
      /status must begin with[\s\S]*missing ISO Date[\s\S]*missing section “Context”/,
    );
  });
});

describe("the generated index", () => {
  const known = new Set(["20260801-old", "20260901-new"]);

  it("reads title, status and the successor named in the status line", () => {
    expect(
      adrSummary(
        "20260801-old.md",
        adr("20260801-old", {
          status: "Superseded on 2026-09-20 by [20260901-new](20260901-new.md)",
        }),
        known,
      ),
    ).toEqual({
      id: "20260801-old",
      title: "Use a thing",
      status: "Superseded",
      supersededBy: "20260901-new",
    });
    expect(
      adrSummary("x.md", adr("x", { status: "Superseded by 20260901-new" }), known).supersededBy,
    ).toBe("20260901-new");
    expect(adrSummary("x.md", adr("x"), known).supersededBy).toBe("");
  });

  it("writes one row per ADR", () => {
    const table = indexTable([
      { id: "0001-a", title: "A | B", status: "Accepted", supersededBy: "" },
      { id: "0002-b", title: "B", status: "Superseded", supersededBy: "0003-c" },
      {
        id: "0003-c",
        title: "Use full-stack Next.js with no separate backend",
        status: "Accepted",
        supersededBy: "",
      },
      { id: "0004-d", title: "D", status: "Proposed", supersededBy: "" },
      { id: "0005-e", title: "E", status: "Deprecated", supersededBy: "" },
    ]);
    expect(table.split("\n")).toEqual([
      "| ADR | Decision |",
      "| --- | --- |",
      "| 0001-a | A \\| B |",
      "| 0002-b | ~~B~~ → 0003-c |",
      "| 0003-c | Use full-stack Next.js with no… |",
      "| 0004-d | D (proposed) |",
      "| 0005-e | ~~E~~ (deprecated) |",
    ]);
  });
});

describe("ADR code quotes", () => {
  const source = ["export const a = 1;", "", "export function b() {", "  return 2;", "}"];
  const read = (file) => (file === "src/x.ts" ? source : null);
  const fence = (header, ...lines) => ["```ts", header, ...lines, "```"].join("\n");

  it("accepts a faithful quote, whatever its indentation", () => {
    const doc = fence("// src/x.ts:3", "export function b() {", "return 2;");
    expect(quoteProblems("a.md", doc, read)).toEqual([]);
  });

  it("names the record, the file, the cited line and the line actually there", () => {
    const doc = fence("// src/x.ts:3", "export function c() {");
    const [problem] = quoteProblems("a.md", doc, read);
    expect(problem).toMatch(/a\.md: quotes src\/x\.ts:3, but line 3 is "export function b\(\) \{"/);
    expect(problem).toMatch(/where the record has "export function c\(\) \{"/);
  });

  it("fails a quote that runs past the end of the file", () => {
    const doc = fence("// src/x.ts:5", "}", "extra");
    expect(quoteProblems("a.md", doc, read)[0]).toMatch(/past the end of the file/);
  });

  it("fails a missing file and leaves a bare citation alone", () => {
    expect(quoteProblems("a.md", fence("// src/gone.ts:1", "x"), read)[0]).toMatch(
      /does not exist/,
    );
    expect(quoteProblems("a.md", "See `src/x.ts:99` for it.", read)).toEqual([]);
    expect(quoteProblems("a.md", fence("// just a comment", "x"), read)).toEqual([]);
  });
});

describe("runtime dependencies named in an ADR", () => {
  const adrs = [
    "We chose better-auth for sessions.",
    "Maps use `maplibre-gl` and `@sentry/nextjs`.",
  ];

  it("passes a dependency an ADR names", () => {
    expect(
      undocumentedDependencies(["better-auth", "maplibre-gl", "@sentry/nextjs"], adrs),
    ).toEqual([]);
  });

  it("fails a new dependency that no ADR names", () => {
    expect(undocumentedDependencies(["better-auth", "left-pad"], adrs)).toEqual(["left-pad"]);
  });

  it("exempts exactly two names", () => {
    expect([...DEPENDENCY_EXEMPT].toSorted()).toEqual(["@vercel/speed-insights", "react-dom"]);
    expect(undocumentedDependencies(["react-dom", "@vercel/speed-insights"], [])).toEqual([]);
    expect(undocumentedDependencies(["react-dom-extra"], [])).toEqual(["react-dom-extra"]);
  });
});

describe("exactPinProblems", () => {
  const pins = { "fast-check": "docs/x.md" };

  it("refuses a deliberate pin that drifted to a range", () => {
    const problems = exactPinProblems({ devDependencies: { "fast-check": "^4.11.0" } }, pins);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("fast-check");
  });

  it("refuses a pin that names a package no longer depended on", () => {
    expect(exactPinProblems({ dependencies: {} }, pins)).toHaveLength(1);
  });

  it("leaves an exact version, a prerelease, and every unlisted caret alone", () => {
    expect(
      exactPinProblems(
        { dependencies: { zod: "^4.0.0" }, devDependencies: { "fast-check": "4.11.0" } },
        pins,
      ),
    ).toEqual([]);
    expect(
      exactPinProblems({ dependencies: { "drizzle-orm": "1.0.0-rc.6" } }, { "drizzle-orm": "x" }),
    ).toEqual([]);
  });

  it("holds fast-check, whose recorded seeds must keep replaying", () => {
    expect(Object.keys(EXACT_PINS)).toContain("fast-check");
  });
});
