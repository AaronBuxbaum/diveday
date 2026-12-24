import { describe, expect, it } from "vitest";

import {
  distinctReceipts,
  proveReceipts,
  regressionTestsFor,
  reviewTestsIn,
} from "./review-proof.mjs";

const HEAD = "c".repeat(40);
const receipt = {
  agent: "dive-domain-expert",
  head: HEAD,
  report: [
    "Verdict: ISSUES",
    "## Findings",
    "- confirmed: lapsed card boards; proof: `pnpm test src/lib/lapsed.review.test.ts`",
    "- possible: replay; proof: `src/lib/other.review.test.ts`",
    "## Dropped",
    "none",
  ].join("\n"),
};

describe("review-proof", () => {
  it("still proves a finding when a later report covers the same commit, and drops exact copies", () => {
    const head = "e".repeat(40);
    const agent = "dive-domain-expert";
    const finding = {
      agent,
      head,
      verdict: "ISSUES",
      report:
        "Verdict: ISSUES\n## Findings\n- confirmed: x; proof: `src/lib/a.review.test.ts`\n## Dropped\nnone",
    };
    const pass = {
      agent,
      head,
      verdict: "PASS",
      report: "Verdict: PASS\n## Findings\n## Dropped\nnone",
    };
    const kept = distinctReceipts([pass, finding, { ...finding }]);
    expect(kept).toEqual([pass, finding]);
    const [proof] = proveReceipts(kept, { changedSince: () => [], run: () => 0 });
    expect(proof.ok).toBe(false);
  });

  it("reads only the confirmed findings' review tests", () => {
    expect(reviewTestsIn(receipt)).toEqual(["src/lib/lapsed.review.test.ts"]);
  });

  it("reads a glob in a finding's prose as words, not as a test to run", () => {
    const receipt = {
      agent: "security-reviewer",
      report:
        "Verdict: ISSUES\n## Findings\n- confirmed: a forged receipt naming a `*.review.test.ts` passes; proof: `pnpm test scripts/gate.review.test.mjs`\n## Dropped\n- none\n",
    };
    expect(reviewTestsIn(receipt)).toEqual(["scripts/gate.review.test.mjs"]);
  });

  it("reads a path quoted for the shell without its quote", () => {
    const receipt = {
      agent: "dive-domain-expert",
      report:
        'Verdict: ISSUES\n## Findings\n- confirmed: a stale mock; proof: `pnpm test "src/app/(token)/a.review.test.ts"`\n## Dropped\n- none\n',
    };
    expect(reviewTestsIn(receipt)).toEqual(["src/app/(token)/a.review.test.ts"]);
  });

  it("finds the renamed test beside the review test", () => {
    const changed = [
      "src/lib/lapsed.test.ts",
      "src/lib/lapsed.card.test.ts",
      "src/lib/lapsedx.test.ts",
      "src/lib/lapsed.ts",
    ];
    expect(regressionTestsFor("src/lib/lapsed.review.test.ts", changed)).toEqual([
      "src/lib/lapsed.test.ts",
      "src/lib/lapsed.card.test.ts",
    ]);
  });

  it("passes a test that failed at the reviewed commit and passes at HEAD", () => {
    const run = (sha) => (sha === HEAD ? 1 : 0);
    const [result] = proveReceipts([receipt], {
      changedSince: () => ["src/lib/lapsed.test.ts"],
      run,
    });
    expect(result.ok).toBe(true);
  });

  it("refuses a test that already passed before the fix", () => {
    const [result] = proveReceipts([receipt], {
      changedSince: () => ["src/lib/lapsed.test.ts"],
      run: () => 0,
    });
    expect(result).toMatchObject({ ok: false });
    expect(result.line).toMatch(/must fail before the fix/);
  });

  it("lets the same reviewer's later PASS clear a finding whose fix was in the test", () => {
    const later = { agent: receipt.agent, head: "d".repeat(40), verdict: "PASS", report: "" };
    const prove = (receipts, isOlder) =>
      proveReceipts(receipts, {
        changedSince: () => ["src/lib/lapsed.test.ts"],
        run: () => 0,
        isOlder,
      }).map((result) => result.ok);
    const reviewedFirst = (older, newer) => older === HEAD && newer === later.head;
    expect(prove([receipt, later], reviewedFirst)).toEqual([true]);
    expect(prove([receipt, later], () => false)).toEqual([false]);
    expect(prove([receipt, { ...later, agent: "security-reviewer" }], reviewedFirst)).toEqual([
      false,
    ]);
    expect(prove([receipt, { ...later, verdict: "ISSUES" }], reviewedFirst)).toEqual([false]);
  });

  it("keeps refusing a test that fails at HEAD, whatever a later PASS says", () => {
    const later = { agent: receipt.agent, head: "d".repeat(40), verdict: "PASS", report: "" };
    const [result] = proveReceipts([receipt, later], {
      changedSince: () => ["src/lib/lapsed.test.ts"],
      run: () => 1,
      isOlder: () => true,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a review test never renamed into a regression test", () => {
    const [result] = proveReceipts([receipt], { changedSince: () => [], run: () => 0 });
    expect(result.line).toMatch(/not checkable/);
    expect(result.ok).toBe(false);
  });
});
