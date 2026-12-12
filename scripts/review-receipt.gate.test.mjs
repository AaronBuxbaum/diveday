import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { receiptsFor, renderReceipt, saveReceipt } from "./review-receipt.mjs";

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const found = (agent, head, report) => ({
  source: `${head.slice(0, 1)}.md`,
  text: renderReceipt({ agent, head, report }),
});
const PASS = "Verdict: PASS\n## Findings\n## Dropped\n- none";
const BLOCKED = "Verdict: BLOCKED\nBlocked: no shell\n## Dropped\n- none";
const PROVEN =
  "Verdict: ISSUES\n## Findings\n- confirmed: a lapsed card boards; `pnpm test src/lib/a.review.test.ts`\n## Dropped\n- none";
const TRACED =
  "Verdict: ISSUES\n## Findings\n- confirmed: a lapsed card boards; `src/lib/a.ts:12`\n## Dropped\n- none";
const GLOBBED =
  "Verdict: ISSUES\n## Findings\n- confirmed: a lapsed card boards; `pnpm test src/**/a.review.test.ts`\n## Dropped\n- none";
const LOOSENED =
  "Verdict: ISSUES\n## Findings\n- loosened: a floor fell; `scripts/floors.json:3`\n## Dropped\n- none";
const onBranch = () => true;
const olderThan = (a, b) => a === OLD && b === NEW;

describe("which verdicts satisfy a launched line", () => {
  it("does not count a BLOCKED review as launched", () => {
    const { accepted, setAside } = receiptsFor(
      "security-reviewer",
      [found("security-reviewer", NEW, BLOCKED)],
      onBranch,
    );
    expect(accepted).toEqual([]);
    expect(setAside.join()).toMatch(/BLOCKED/);
  });

  it("counts an ISSUES review whose blocking findings each have a review test to prove", () => {
    const issues = [found("dive-domain-expert", NEW, PROVEN)];
    expect(receiptsFor("dive-domain-expert", issues, onBranch).accepted).toHaveLength(1);
  });

  it("holds an ISSUES review whose only proof is a wildcard no runner can run", () => {
    const issues = [found("dive-domain-expert", NEW, GLOBBED)];
    expect(receiptsFor("dive-domain-expert", issues, onBranch).accepted).toHaveLength(0);
  });

  it("holds an ISSUES review with an unproven blocking finding until a later PASS", () => {
    for (const [agent, report] of [
      ["dive-domain-expert", TRACED],
      ["referee-reviewer", LOOSENED],
    ]) {
      const issues = found(agent, OLD, report);
      const alone = receiptsFor(agent, [issues], onBranch, olderThan);
      expect(alone.accepted).toEqual([]);
      expect(alone.setAside.join()).toMatch(/later PASS/);
      const earlierPass = found(agent, OLD, PASS);
      expect(receiptsFor(agent, [issues, earlierPass], onBranch, olderThan).accepted).toEqual([]);
      const laterPass = found(agent, NEW, PASS);
      expect(
        receiptsFor(agent, [issues, laterPass], onBranch, olderThan).accepted.map((r) => r.head),
      ).toEqual([NEW]);
      const issuesAfterPass = found(agent, NEW, report);
      const stale = found(agent, OLD, PASS);
      expect(receiptsFor(agent, [stale, issuesAfterPass], onBranch, olderThan).accepted).toEqual(
        [],
      );
    }
  });
});

describe("saving a receipt from a report file by hand", () => {
  it("writes the receipt for a report in the rubric's shape on a commit of this branch", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "receipt-save-"));
    const saved = saveReceipt(
      { agent: "referee-reviewer", head: NEW, report: PASS },
      { dir, onBranch },
    );
    expect(saved.problems).toEqual([]);
    expect(saved.file).toBe(path.join(dir, NEW, "referee-reviewer.md"));
    expect(readFileSync(saved.file, "utf8")).toBe(
      renderReceipt({ agent: "referee-reviewer", head: NEW, report: PASS }),
    );
  });

  it("refuses a report off the rubric, a short head and a commit not on this branch", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "receipt-save-"));
    const save = (input, branch = onBranch) => saveReceipt(input, { dir, onBranch: branch });
    expect(save({ agent: "referee-reviewer", head: NEW, report: "fine" }).problems.join()).toMatch(
      /Verdict/,
    );
    expect(save({ agent: "referee-reviewer", head: "abc", report: PASS }).problems.join()).toMatch(
      /full commit sha/,
    );
    expect(
      save({ agent: "referee-reviewer", head: NEW, report: PASS }, () => false).problems.join(),
    ).toMatch(/not a commit of this branch/);
  });
});
