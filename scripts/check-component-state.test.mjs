import { describe, expect, it } from "vitest";
import { compareState, isProductCode, stateCounts } from "./check-component-state.mjs";

const calls = (count) => "useState(0);".repeat(count);

describe("what counts as a component's state", () => {
  it("counts each function's own calls, typed or through React", () => {
    const source = `
      export function Form() { const [a] = useState<string | null>(null); React.useState(1); }
      const useDraft = () => { useState(0); };
    `;
    expect(stateCounts("a.tsx", source)).toEqual([
      { name: "Form", count: 2 },
      { name: "useDraft", count: 1 },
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

describe("what a change may do", () => {
  const largest = (count) => {
    const [holder] = stateCounts("src/a.tsx", `function Form() { ${calls(count)} }`);
    return { "src/a.tsx": holder };
  };

  it("lets a component hold five", () => {
    expect(compareState(largest(5), {})).toEqual([]);
  });

  it("refuses a sixth, naming the component and the way out", () => {
    const [problem] = compareState(largest(6), {});
    expect(problem).toMatch(/src\/a\.tsx: Form makes 6 useState calls, more than the 5 it may/);
    expect(problem).toMatch(/FormData.*pure reducer/);
  });

  it("lets a banked file hold or fall, never rise", () => {
    expect(compareState(largest(7), { "src/a.tsx": 7 })).toEqual([]);
    expect(compareState(largest(6), { "src/a.tsx": 7 })).toEqual([]);
    expect(compareState(largest(8), { "src/a.tsx": 7 })).toHaveLength(1);
  });
});
