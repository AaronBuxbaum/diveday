import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe("a rule's message reaches the reader whole", () => {
  it("prints a quoted word inside a message unchanged", () => {
    const { diagnostics } = lintFixtures({
      "src/components/X.tsx": 'export const X = () => <a href="#">x</a>;\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "fakeLink");
    expect(refusal?.message).toContain("<button type='button'>");
  });

  it.each(readdirSync(HERE).filter((name) => name.endsWith(".grit")))(
    "%s escapes no double quote inside a message",
    (name) => {
      const escaped = readFileSync(path.join(HERE, name), "utf8")
        .split("\n")
        .filter((line) => line.includes("register_diagnostic") && line.includes('\\"'));
      expect(escaped).toEqual([]);
    },
  );
});
