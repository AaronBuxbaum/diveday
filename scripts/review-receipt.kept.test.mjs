import { describe, expect, it } from "vitest";

import { postedReceipts, receiptsFor, renderReceipt } from "./review-receipt.mjs";
import { createTracker } from "./tracker.mjs";

const HEAD = "a".repeat(40);
const ISSUES = "Verdict: ISSUES\n## Findings\n- confirmed: x; proof: `a.ts:1`\n## Dropped\nnone";
const PASS = "Verdict: PASS\n## Findings\n## Dropped\nnone";
const text = (report) => renderReceipt({ agent: "security-reviewer", head: HEAD, report });
const version = (body, login = "owner") => ({ name: "n", body, actor: login ? { login } : null });

function acceptedFrom(pages) {
  const run = ([endpoint]) => {
    const page = Number(endpoint.match(/[?&]page=(\d+)/)[1]);
    const answer = endpoint.includes("/artifacts/4?")
      ? { versions: pages[page - 1], has_next_page: page < pages.length }
      : [{ number: 4 }];
    return { status: 0, stdout: JSON.stringify(answer) };
  };
  const found = postedReceipts(12, createTracker({ repo: "owner/repo", run }));
  return receiptsFor("security-reviewer", found, () => true).accepted;
}

describe("receipts on the Artifacts tab", () => {
  it("reads one the repository's owner published", () => {
    expect(acceptedFrom([[version(text(PASS))]])).toHaveLength(1);
  });

  it("reads one a cloud session published for the owner", () => {
    expect(acceptedFrom([[version(text(PASS), "claude[bot]")]])).toHaveLength(1);
  });

  it("refuses one from anybody else, and passes over other artifacts", () => {
    expect(acceptedFrom([[version(text(PASS), "stranger")]])).toEqual([]);
    expect(acceptedFrom([[version(text(PASS), null)]])).toEqual([]);
    expect(acceptedFrom([[version("# A demo")]])).toEqual([]);
  });

  it("keeps a finding that a later version for the same commit wrote over", () => {
    expect(acceptedFrom([[version(text(PASS)), version(text(ISSUES))]])).toEqual([]);
    expect(acceptedFrom([[version(text(PASS))], [version(text(ISSUES))]])).toEqual([]);
  });
});
