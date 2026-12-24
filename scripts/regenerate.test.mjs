import { describe, expect, it } from "vitest";

import { steps } from "./regenerate.mjs";

describe("steps", () => {
  it("ends with the export snapshot, and drops it on --no-snapshot", () => {
    expect(steps().at(-1)?.label).toBe("export-bundle snapshot");
    expect(steps({ snapshot: false }).map((step) => step.label)).toEqual([
      "human decision index",
      "glossary index",
      "rule tables",
    ]);
  });
});
