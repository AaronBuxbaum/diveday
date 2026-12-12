import { describe, expect, it } from "vitest";

import { revertRate } from "./revert-rate.mjs";

const RS = "\u001e";

describe("revertRate", () => {
  it("counts git revert's subject and its body line, and nothing else", () => {
    const log = [
      'Revert "Add a manifest column"\n\nThis reverts commit 5ae3ff0e.',
      "Fix the manifest count\n\nNot a revert, though it mentions reverting.",
      "Undo the seat move\n\nThis reverts commit 0123456789abcdef.",
      "",
    ].join(RS);
    expect(revertRate(log)).toEqual({ reverts: 2, commits: 3 });
  });

  it("reads an empty month as no commits", () => {
    expect(revertRate("")).toEqual({ reverts: 0, commits: 0 });
  });
});
