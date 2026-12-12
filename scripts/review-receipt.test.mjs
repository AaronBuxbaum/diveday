import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  localReceipts,
  parseReceipt,
  parseReport,
  receiptProblems,
  receiptsFor,
  renderReceipt,
  reportProblems,
} from "./review-receipt.mjs";

const HEAD = "a".repeat(40);
const ISSUES = [
  "Verdict: ISSUES",
  "## Findings",
  "- confirmed: a lapsed card boards; proof: `pnpm test src/lib/boarding/lapsed.review.test.ts`",
  "- possible: a replayed mark; proof: `src/lib/roll-call/replay.ts:88`",
  "## Dropped",
  "- none",
].join("\n");

describe("reportProblems", () => {
  it("accepts a report in the rubric's shape", () => {
    expect(reportProblems("dive-domain-expert", ISSUES)).toEqual([]);
    expect(parseReport(ISSUES).findings.map((f) => f.label)).toEqual(["confirmed", "possible"]);
  });

  it("refuses a report with no verdict line", () => {
    expect(
      reportProblems("security-reviewer", ISSUES.replace("Verdict: ISSUES", "Looks bad")),
    ).toEqual(['the first line is "Verdict: PASS | ISSUES | BLOCKED"']);
  });

  it("refuses a finding with no proof in backticks", () => {
    const report = ISSUES.replace("; proof: `src/lib/roll-call/replay.ts:88`", "");
    expect(reportProblems("dive-domain-expert", report).join()).toMatch(
      /names its proof in backticks/,
    );
  });

  it("refuses a PASS that carries a confirmed finding, and an ISSUES with none", () => {
    expect(reportProblems("dive-domain-expert", ISSUES.replace("ISSUES", "PASS")).join()).toMatch(
      /PASS carries no confirmed/,
    );
    expect(reportProblems("dive-domain-expert", "Verdict: ISSUES\n## Dropped\n- none")).toEqual([
      "ISSUES lists at least one finding under ## Findings",
    ]);
  });

  it("refuses a report without a Dropped list, and a BLOCKED without a reason", () => {
    expect(reportProblems("security-reviewer", "Verdict: PASS")).toEqual([
      'the report ends with ## Dropped: one line per finding you could not prove, or "none"',
    ]);
    expect(reportProblems("security-reviewer", "Verdict: BLOCKED\n## Dropped\nnone")).toEqual([
      'BLOCKED says why on a "Blocked: <reason>" line',
    ]);
  });

  it("holds the referee to its own labels", () => {
    const referee =
      "Verdict: PASS\n## Findings\n- neutral: floor moved; proof: `src/x.test.ts`\n## Dropped\nnone";
    expect(reportProblems("referee-reviewer", referee)).toEqual([]);
    expect(
      reportProblems("referee-reviewer", referee.replace("neutral", "confirmed")).join(),
    ).toMatch(/labelled loosened, neutral, tightened/);
    expect(
      reportProblems("referee-reviewer", referee.replace("neutral", "loosened")).join(),
    ).toMatch(/PASS carries no loosened/);
  });

  it("refuses an agent that writes no receipt", () => {
    expect(reportProblems("design-critic", ISSUES).join()).toMatch(/not a receipt agent/);
  });
});

describe("receipts", () => {
  it("round-trips a receipt and checks its header", () => {
    const receipt = parseReceipt(
      renderReceipt({ agent: "dive-domain-expert", head: HEAD, report: ISSUES }),
    );
    expect(receipt).toMatchObject({ agent: "dive-domain-expert", head: HEAD, verdict: "ISSUES" });
    expect(receiptProblems(receipt)).toEqual([]);
    expect(receiptProblems({ ...receipt, head: "abc" })).toEqual([
      'head "abc" is a full commit sha',
    ]);
    expect(receiptProblems({ ...receipt, verdict: "PASS" })).toEqual([
      "the header's verdict is the report's verdict",
    ]);
    expect(receiptProblems(parseReceipt("just a report"))[0]).toMatch(/not a receipt/);
  });

  it("accepts only receipts for a commit in this history", () => {
    const text = renderReceipt({ agent: "security-reviewer", head: HEAD, report: ISSUES });
    const found = [{ source: "r.md", text }];
    expect(receiptsFor("security-reviewer", found, () => true).accepted).toHaveLength(1);
    const elsewhere = receiptsFor("security-reviewer", found, () => false);
    expect(elsewhere.accepted).toEqual([]);
    expect(elsewhere.setAside[0]).toMatch(/not in this branch's history/);
    expect(receiptsFor("dive-domain-expert", found, () => true).accepted).toEqual([]);
  });

  it("reads receipts saved under a head folder", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "receipts-"));
    mkdirSync(path.join(dir, HEAD));
    writeFileSync(path.join(dir, HEAD, "security-reviewer.md"), "x");
    writeFileSync(path.join(dir, "stray.txt"), "y");
    expect(localReceipts(dir).map((r) => path.basename(r.source))).toEqual([
      "security-reviewer.md",
    ]);
    expect(localReceipts(path.join(dir, "missing"))).toEqual([]);
  });
});
