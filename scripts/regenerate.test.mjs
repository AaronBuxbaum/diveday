import { describe, expect, it } from "vitest";

import { steps } from "./regenerate.mjs";

describe("steps", () => {
  it("rewrites the export snapshot and nothing else", () => {
    expect(steps().map((step) => step.label)).toEqual(["export-bundle snapshot"]);
  });
});
