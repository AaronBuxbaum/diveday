import { describe, expect, it } from "vitest";

import { bodyProblems } from "./check-pr-body.mjs";
import { renderReceipt } from "./review-receipt.mjs";

const HEAD = "d".repeat(40);
const body =
  "## Reviews launched\n\n- `dive-domain-expert` (dock operator): launched; found nothing\n";
const files = ["src/lib/boarding/manifests.ts"];
const report = "Verdict: PASS\n## Findings\n## Dropped\n- none";
const receipt = {
  source: "r.md",
  text: renderReceipt({ agent: "dive-domain-expert", head: HEAD, report }),
};

describe("check-pr-body receipts", () => {
  it("accepts a launched line with a receipt for a commit in this history", () => {
    expect(bodyProblems({ body, files, receipts: [receipt], isAncestor: () => true })).toEqual([]);
  });

  it("refuses a launched line with no receipt", () => {
    const [problem] = bodyProblems({ body, files, receipts: [] });
    expect(problem).toMatch(/no receipt of that review/);
  });

  it("refuses a receipt for a commit outside this history", () => {
    const [problem] = bodyProblems({ body, files, receipts: [receipt], isAncestor: () => false });
    expect(problem).toMatch(/not in this branch's history/);
  });

  it("asks no receipt of a not-needed line", () => {
    const skipped = "## Reviews launched\n\n- `dive-domain-expert`: not needed because copy only\n";
    expect(bodyProblems({ body: skipped, files, receipts: [] })).toEqual([]);
  });

  it("asks a receipt of a referee line too", () => {
    const referee = "## Reviews launched\n\n- `referee-reviewer`: launched; ok to merge\n";
    expect(bodyProblems({ body: referee, files: [], receipts: [] })[0]).toMatch(/referee-reviewer/);
  });
});
