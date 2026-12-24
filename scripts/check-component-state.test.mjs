import { describe, expect, it } from "vitest";
import { isProductCode, judgeState, stateCounts } from "./check-component-state.mjs";

const _calls = (count) => "useState(0);".repeat(count);

describe("what counts as a component's state", () => {
  it("counts each function's own calls, typed or through React", () => {
    const source = `
      export function Form() { const [a] = useState<string | null>(null); React.useState(1); }
      const useDraft = () => { useState(0); };
    `;
    expect(stateCounts("a.tsx", source)).toEqual([
      { name: "Form", count: 2, line: expect.any(Number) },
      { name: "useDraft", count: 1, line: expect.any(Number) },
    ]);
  });

  it("leaves an import, a reducer and another hook alone", () => {
    const source = `
      import { useReducer, useState } from "react";
      export function Form() { useReducer(reduce, null); useFormState(); }
    `;
    expect(stateCounts("a.tsx", source)).toEqual([]);
  });

  it("holds product code, not tests", () => {
    expect(isProductCode("src/components/DateRequestForm.tsx")).toBe(true);
    expect(isProductCode("src/features/boarding/use-roster.ts")).toBe(true);
    expect(isProductCode("src/components/DateRequestForm.test.tsx")).toBe(false);
    expect(isProductCode("src/test/intl.tsx")).toBe(false);
  });
});

describe("the tag", () => {
  const source = (n, tag = "") =>
    `${tag}function Form() {\n${"  useState(0);\n".repeat(n)}  return null;\n}\n`;
  const tag = "// state-ok: there when the rule was set\n";

  it("refuses an untagged sixth call and a stale tag, and passes a tagged one", () => {
    expect(judgeState("src/a.tsx", source(6))[0]).toContain("6 useState calls");
    expect(judgeState("src/a.tsx", source(5, tag))[0]).toContain("nothing to excuse");
    expect(judgeState("src/a.tsx", source(6, tag))).toEqual([]);
  });

  it("stops a tagged component at nine calls", () => {
    expect(judgeState("src/a.tsx", source(9, tag))).toEqual([]);
    expect(judgeState("src/a.tsx", source(10, tag))[0]).toContain("no tag allows more than 9");
  });
});
