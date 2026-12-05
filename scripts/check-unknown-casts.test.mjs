import { describe, expect, it } from "vitest";

import { countUnknownCasts, isProductionSource } from "./check-unknown-casts.mjs";

describe("countUnknownCasts", () => {
  it("counts each cast through unknown, across a line break too", () => {
    expect(countUnknownCasts("const a = b as unknown as T; const c = d as\n  unknown as U;")).toBe(
      2,
    );
  });

  it("leaves alone a plain cast and a cast to unknown alone", () => {
    expect(countUnknownCasts("const a = b as T; const c = d as unknown;")).toBe(0);
  });
});

describe("isProductionSource", () => {
  it("leaves tests, fixtures, test support and the harness out", () => {
    for (const file of [
      "src/db/a.test.ts",
      "src/db/a.postgres.test.ts",
      "src/db/a.test-support.ts",
      "src/app/x/_components/roster-test-fixtures.tsx",
      "src/test/db.ts",
      "src/types/env.d.ts",
    ]) {
      expect(isProductionSource(file), file).toBe(false);
    }
  });

  it("reads everything else under src", () => {
    expect(isProductionSource("src/db/client.ts")).toBe(true);
    expect(isProductionSource("src/components/Map.tsx")).toBe(true);
  });
});
