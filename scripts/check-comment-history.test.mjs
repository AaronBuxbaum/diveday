import { describe, expect, it } from "vitest";
import { commentLines, compareHistory, countHistoryMarkers } from "./check-comment-history.mjs";

describe("what counts as history in a comment", () => {
  it("counts issue numbers, ISO dates and review citations", () => {
    const source = [
      "// A walk-up seated after the save has no row (#2980, decided 2026-10-24).",
      "/**",
      " * UX review 2026-10-11, item 13; see issue 1841.",
      " * Per review 20260803, the crew list stays raised.",
      " */",
      "const x = 1;",
    ].join("\n");
    // #2980, 2026-10-24, 2026-10-11, "review … item 13", issue 1841, review 20260803
    expect(countHistoryMarkers(source)).toBe(6);
  });

  it("counts task citations and the person who asked", () => {
    const source = [
      "// One address for the party (task 21), as Aaron asked.",
      "// Every slot gets an autofill token; the task is done once.",
    ].join("\n");
    expect(countHistoryMarkers(source)).toBe(2);
  });

  it("leaves ADR and H- decision ids alone", () => {
    const source = [
      "// ADR 20261119-offline-roll-call-review and H-20260815-no-legacy say why.",
      "// The checkpoint stays open until every crew member is counted.",
    ].join("\n");
    expect(countHistoryMarkers(source)).toBe(0);
  });

  it("leaves code, URLs and strings that look like history alone", () => {
    const source = [
      'const url = "https://example.com/#1234";',
      'const day = "2026-10-24";',
      "const colour = palette['#123'];",
      "const n = a // b;",
    ].join("\n");
    expect(commentLines(source)).toEqual([" b;"]);
    expect(countHistoryMarkers(source)).toBe(0);
  });

  it("reads JSX comments and a code line that closes a block", () => {
    const source = [
      "{/* Muted, not bold (polish review, item 4). */}",
      "/* opens",
      "   and closes */ const y = 2; // tail 2026-01-02",
    ].join("\n");
    expect(countHistoryMarkers(source)).toBe(2);
  });
});

describe("the ratchet", () => {
  it("refuses a new file with history, growth, a fall left unbanked and a stale entry", () => {
    const counts = new Map([
      ["src/new.ts", 1],
      ["src/grew.ts", 5],
      ["src/fell.ts", 2],
      ["src/same.ts", 3],
    ]);
    const baseline = { "src/grew.ts": 4, "src/fell.ts": 3, "src/same.ts": 3, "src/gone.ts": 1 };
    const violations = compareHistory(counts, baseline);
    expect(violations).toHaveLength(4);
    expect(violations.join("\n")).toMatch(/src\/new\.ts: 1 .* allows 0/);
    expect(violations.join("\n")).toMatch(/src\/grew\.ts: 5 .* allows 4/);
    expect(violations.join("\n")).toMatch(/src\/fell\.ts: down to 2 from 3/);
    expect(violations.join("\n")).toMatch(/src\/gone\.ts: gone/);
  });

  it("passes a tree that matches its baseline", () => {
    expect(compareHistory(new Map([["src/a.ts", 2]]), { "src/a.ts": 2 })).toEqual([]);
  });
});
