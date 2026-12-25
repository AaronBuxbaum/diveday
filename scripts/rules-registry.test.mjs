import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  citedSources,
  discoverGuards,
  GUARDS,
  headerSentence,
  registryProblems,
  renderRegistry,
  rulesRegistry,
} from "./rules-registry.mjs";

function guardDir(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "guards-"));
  for (const [name, source] of Object.entries(files)) writeFileSync(path.join(dir, name), source);
  return dir;
}

describe("the rules registry", () => {
  it("passes the tree as it stands", async () => {
    expect(registryProblems(await rulesRegistry())).toEqual([]);
  });

  it("holds every guard and every rule test", async () => {
    const rows = await rulesRegistry();
    expect(rows.filter((row) => row.kind === "guard")).toHaveLength(GUARDS.length);
    expect(rows.some((row) => row.holder === "src/components/ui/form-source.test.ts")).toBe(true);
  });

  it("reads the first sentence of a header past a shebang and the imports", () => {
    const source = [
      "#!/usr/bin/env node",
      'import { a } from "./a.mjs";',
      "",
      "// **Every seat is a seat.** Said once,",
      "// here.",
      "",
      "// Not this block.",
    ].join("\n");
    expect(headerSentence(source)).toBe("**Every seat is a seat.**");
  });

  it("never reads a registration or exception tag as the sentence", () => {
    const source = [
      "// file-length-ok: one table",
      "//",
      "// @guard voice",
      "// @rule docs",
      'import { a } from "./a.mjs";',
      "",
      "/**",
      " * The copy holds.",
      " */",
    ].join("\n");
    expect(headerSentence(source)).toBe("The copy holds.");
    expect(headerSentence("/**\n * @guard a\n * @rule b\n */\nconst x = 1;")).toBe("");
    expect(headerSentence("// source-read-ok: why\n// A form is built so.\n")).toBe(
      "A form is built so.",
    );
  });

  it("finds no header under code", () => {
    expect(headerSentence("const x = 1;\n// late comment.")).toBe("");
  });

  it("cites ADRs, human decisions and issues once each", () => {
    expect(
      citedSources(
        "ADR 20260730-feature-module-contracts, H-20261014-seat-is-the-word, issue #12, issue #12",
      ),
    ).toEqual(["ADR 20260730-feature-module-contracts", "H-20261014-seat-is-the-word", "#12"]);
  });

  it("refuses a missing holder, a silent one, and a cited decision that does not exist", () => {
    const rows = [
      {
        id: "gone",
        kind: "guard",
        holder: "scripts/check-gone.mjs",
        exists: false,
        sentence: "",
        sources: [],
      },
      {
        id: "mute",
        kind: "guard",
        holder: "scripts/check-mute.mjs",
        exists: true,
        sentence: "",
        sources: [],
      },
      {
        id: "ghost",
        kind: "rule test",
        holder: "src/ghost.test.ts",
        exists: true,
        sentence: "A ghost.",
        sources: ["ADR 20990101-never", "#5"],
      },
    ];
    expect(registryProblems(rows)).toEqual([
      "rules registry: gone's holder scripts/check-gone.mjs does not exist",
      "rules registry: scripts/check-mute.mjs has no header comment; open it with the sentence it holds",
      "rules registry: src/ghost.test.ts cites ADR 20990101-never, but docs/architecture/decisions/20990101-never.md does not exist",
    ]);
  });

  it("finds a guard by its header tag and sorts by id", () => {
    const dir = guardDir({
      "check-b.mjs": "// Holds b.\n//\n// @guard zeta\n// @rule db\n",
      "check-a.mjs": "/**\n * Holds a.\n *\n * @guard alpha\n */\n",
      "check-off.mjs": "// @guard-off runs on a schedule\n",
      "check-b.test.mjs": "// untagged, and a test is no guard\n",
    });
    expect(discoverGuards(dir)).toEqual([
      ["alpha", "check-a.mjs"],
      ["zeta", "check-b.mjs"],
    ]);
  });

  it("refuses a check script that says neither, both, or a taken id", () => {
    const dir = guardDir({
      "check-a.mjs": "// Holds a.\n// @guard a\n",
      "check-both.mjs": "// @guard b\n// @guard-off and not\n",
      "check-mute.mjs": "// Holds nothing it says.\nconst x = 1; // @guard late\n",
      "check-twin.mjs": "// @guard a\n",
    });
    expect(() => discoverGuards(dir)).toThrow(
      /check-both\.mjs: its header needs one of[\s\S]*check-mute\.mjs: its header needs[\s\S]*check-twin\.mjs: check-a\.mjs is already/,
    );
  });

  it("renders a table a pipe in a sentence cannot break", () => {
    const table = renderRegistry([
      { id: "a", kind: "guard", holder: "scripts/check-a.mjs", sentence: "x | y.", sources: [] },
    ]);
    expect(table.split("\n")[2]).toBe("| a | guard | x \\| y. | none | `scripts/check-a.mjs` |");
  });
});
