import { describe, expect, it } from "vitest";

import { runGuard } from "./guard-fixture.mjs";

const run = (files) => runGuard("check-enum-copies.mjs", files);
const schema = {
  "src/db/schema/trips.ts": 'export const diveMode = pgEnum("dive_mode", DIVE_MODES);\n',
  "src/lib/modes.ts": 'export const DIVE_MODES = ["boat", "shore", "pool"] as const;\n',
};

describe("check-enum-copies", () => {
  it("passes a list typed once, and an order of its own held by everyMember", () => {
    const result = run({
      ...schema,
      "src/lib/order.ts": 'export const ORDER = everyMember<Mode>()(["pool", "boat", "shore"]);\n',
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses a second copy in any order, naming both places", () => {
    const result = run({
      ...schema,
      "src/app/actions.ts": 'const schema = z.enum(["shore", "boat", "pool"]);\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dive_mode: its values are typed 2 times");
    expect(result.stderr).toContain("src/app/actions.ts:1, src/lib/modes.ts:1");
  });

  it("refuses a second list under the enum's name, which would hide a copy", () => {
    const result = run({
      ...schema,
      "src/lib/other.ts": 'const DIVE_MODES = ["boat", "shore"] as const;\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dive_mode: two different lists are named DIVE_MODES");
  });

  it("refuses a schema with no enum in it", () => {
    const result = run({ "src/db/schema/trips.ts": "export const none = 1;\n" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no pgEnum found");
  });

  it("refuses an enum whose list it cannot read", () => {
    const result = run({
      "src/db/schema/trips.ts": 'export const diveMode = pgEnum("dive_mode", modes());\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dive_mode: its values are not a list this guard can read");
  });
});
