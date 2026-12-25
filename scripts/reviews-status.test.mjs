import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { renderReceipt } from "./review-receipt.mjs";
import { coveredByTop, provenBy, verdict } from "./reviews-status.mjs";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const LAUNCHED =
  "## Reviews launched\n\n- `dive-domain-expert` (dock operator): launched, running\n";
const PASS = "Verdict: PASS\n## Findings\n## Dropped\nnone";
const ISSUES =
  "Verdict: ISSUES\n## Findings\n- confirmed: a lapsed card boards; proof: `src/x.ts:8`\n## Dropped\nnone";
const receipt = (agent, report, head = HEAD) => ({
  source: agent,
  text: renderReceipt({ agent, head, report }),
});
const judge = (over = {}) =>
  verdict({
    body: LAUNCHED,
    files: ["src/lib/boarding/manifests.ts"],
    receipts: [],
    head: HEAD,
    onBranch: (sha) => sha === OLD,
    isOlder: (older, newer) => older === OLD && newer === HEAD,
    ...over,
  });

describe("the Reviews status", () => {
  it("waits, and never fails, while a review is still running", () => {
    expect(judge()).toMatchObject({
      state: "pending",
      description: "Waiting for dive-domain-expert",
    });
    expect(judge({ body: "" }).state).toBe("pending");
  });

  it("passes once the report arrives, and with nothing owed", () => {
    expect(judge({ receipts: [receipt("dive-domain-expert", PASS)] }).state).toBe("success");
    expect(judge({ body: "", files: ["docs/x.md"] }).state).toBe("success");
  });

  it("keeps a report for an earlier commit of the branch, and no other commit's", () => {
    expect(judge({ receipts: [receipt("dive-domain-expert", PASS, OLD)] }).state).toBe("success");
    const elsewhere = receipt("dive-domain-expert", PASS, "c".repeat(40));
    expect(judge({ receipts: [elsewhere] }).state).toBe("pending");
  });

  it("fails when a review found something, until a later PASS", () => {
    const found = receipt("dive-domain-expert", ISSUES, OLD);
    expect(judge({ receipts: [found] })).toMatchObject({
      state: "failure",
      description: "Found something to fix: dive-domain-expert",
    });
    expect(judge({ receipts: [found, receipt("dive-domain-expert", PASS)] }).state).toBe("success");
  });

  it("fails on a finding from a reviewer the diff did not need", () => {
    const receipts = [receipt("dive-domain-expert", PASS), receipt("security-reviewer", ISSUES)];
    expect(judge({ receipts }).state).toBe("failure");
  });

  it("waits for a review that was blocked", () => {
    const blocked = receipt(
      "dive-domain-expert",
      "Verdict: BLOCKED\nBlocked: no diff\n## Findings\n## Dropped\nnone",
    );
    expect(judge({ receipts: [blocked] }).state).toBe("pending");
  });

  it("asks a loosened rule for its sentence and its referee", () => {
    const quiet = { files: ["docs/x.md"], loosens: 1 };
    expect(judge({ ...quiet, body: "" }).state).toBe("failure");
    const body = "## Rules changed\n\nThe floor for one file fell because the file was split.\n";
    expect(judge({ ...quiet, body })).toMatchObject({
      state: "pending",
      description: "Waiting for referee-reviewer",
    });
    const receipts = [receipt("referee-reviewer", PASS)];
    expect(judge({ ...quiet, body, receipts }).state).toBe("success");
  });

  it("fails on an unclosed issue and an unproved fix, in GitHub's 140 characters", () => {
    const receipts = [receipt("dive-domain-expert", PASS)];
    expect(judge({ receipts, unclosed: ["x".repeat(300)] })).toMatchObject({ state: "failure" });
    expect(judge({ receipts, unclosed: ["x".repeat(300)] }).description).toHaveLength(140);
    expect(judge({ receipts, proofs: [{ ok: false, line: "passes before" }] }).state).toBe(
      "failure",
    );
    expect(judge({ receipts, proofs: [{ ok: true, line: "fine" }] }).state).toBe("success");
  });
});

describe("what the top answers for", () => {
  it("covers an open layer, and leaves one labelled to run alone to its own verdict", () => {
    expect(coveredByTop({ state: "open", labels: [] })).toBe(true);
    expect(coveredByTop({ state: "open", labels: [{ name: "ci-now" }] })).toBe(false);
    expect(coveredByTop({ state: "closed", labels: [] })).toBe(false);
  });

  it("fails a finding whose proof never ran, as on a fork", () => {
    expect(provenBy("")[0].ok).toBe(false);
    expect(provenBy(undefined)[0].ok).toBe(false);
    expect(provenBy('[{"ok":true,"line":"x"}]')).toEqual([{ ok: true, line: "x" }]);
  });
});

describe("the workflow", () => {
  const workflow = readFileSync(".github/workflows/reviews.yml", "utf8");
  it("runs a pull request's own tests only where no status can be written", () => {
    const [prove, judge] = workflow.split("\n  judge:\n");
    expect(prove).toContain("--prove");
    expect(prove).not.toContain("statuses:");
    expect(judge).toContain("statuses: write");
    expect(judge).not.toMatch(/actions\/setup|--prove|vitest|pnpm/);
  });
  it("never expands a report or a description into a shell line", () => {
    const runs = workflow.match(/^\s*(?:- )?run: .*(?:\n\s{10,}.*)*/gm);
    expect(runs.join("\n")).not.toContain("${{");
  });
  it("judges again when the description changes", () => {
    expect(workflow).toMatch(/types: \[.*edited.*\]/);
  });
});
