import { describe, expect, it } from "vitest";

declare const backTo: typeof import("./action-helpers").backTo;

describe("backTo", () => {
  it("holds a literal notice code to lower-case kebab in tsc", () => {
    const refused = () => [
      // @ts-expect-error a literal notice code is lower-case kebab
      backTo("/x", "not_ready"),
      // @ts-expect-error a literal notice code is lower-case kebab
      backTo("/x", "Saved", "notes"),
      backTo("/x", "saved", "notes"),
    ];
    expect(refused).toBeTypeOf("function");
  });
});
